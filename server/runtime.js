// Execution runtime: runs the durable intent protocol with separate transactions around
// the external effect. Reserve (tx) → dispatch (tx) → adapter call (no tx) → record (tx).
// A crash between dispatch and record leaves the intent "dispatched"; recovery marks it
// unknown and keeps the reservation until reconciliation. Nothing is blindly retried.
// Every finished adapter result is saved to the database before it is recorded, so a crash between
// the external call and the record step recovers the real outcome instead of leaving it unknown.
import { createSimMarketAdapter } from '../adapters/execution/sim-market.js';
import { createSimWriterAdapter } from '../adapters/research/sim-writer.js';
import { createSimMailer } from '../adapters/notify/sim-mailer.js';
import { randomBytes } from 'node:crypto';

const SYSTEM = { kind: 'system', id: 'scheduler', label: 'scheduler' };

// Customer messages: one send per message id; a crash mid-send leaves it unknown, never resent automatically.
// Operational alerts: synced to a durable log; sent to the operator's webhook when one is configured (at least once).
// Checkpoints: signed heads of the hash chains, written periodically and published to the same webhook.
export function createRuntime({ store, adapter = createSimMarketAdapter(), simWriter = createSimWriterAdapter(), liveWriter = null, mailer = createSimMailer(), publicUrl = '', signer = null, alertSink = null, checkpointEveryMs = 24 * 3_600_000, alertEveryMs = 30_000, log = () => {} }) {
  const adapters = new Map([[adapter.name, adapter], [simWriter.name, simWriter]]);
  if (liveWriter) adapters.set(liveWriter.name, liveWriter);
  const adapterFor = intent => adapters.get(intent.adapter) || adapter;
  const locks = new Map();
  const stats = { cycles: 0, intentsDispatched: 0, outcomes: { succeeded: 0, rejected: 0, unknown: 0 }, reconciled: 0, adapterErrors: 0, autopilotRuns: 0 };
  let timer = null;
  const lastAutopilot = new Map();

  function withLock(orgId, fn) {
    const prev = locks.get(orgId) || Promise.resolve();
    const run = prev.then(fn);
    const tail = run.then(() => {}, () => {}).then(() => { if (locks.get(orgId) === tail) locks.delete(orgId); });
    locks.set(orgId, tail);
    return run;
  }

  /** Runs the adapter, then saves a finished (not unknown) result durably before anyone records it. */
  async function execute(orgId, intent) {
    const saved = store.providerResult?.(orgId, intent.id);
    if (saved) return saved;
    const result = await callAdapter('execute', intent);
    if (result.outcome !== 'unknown') store.saveProviderResult?.(orgId, intent.id, intent.adapter, result);
    return result;
  }

  async function callAdapter(fn, intent) {
    let timeout;
    const target = adapterFor(intent);
    try {
      return await Promise.race([
        target[fn](intent),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('adapter timeout')), target.timeoutMs || 5000); }),
      ]);
    } catch (error) {
      stats.adapterErrors++;
      log('warn', 'adapter_error', { fn, intentId: intent.id, error: error.message });
      return { outcome: 'unknown' }; // A timeout is not proof that nothing happened.
    } finally { clearTimeout(timeout); }
  }

  function runCycle(orgId, { scenario = 'normal', actor = SYSTEM } = {}) {
    return withLock(orgId, async () => {
      let state = store.dispatch(orgId, 'plan', { scenario }, actor);
      for (const intentId of state.lastPlan.intentIds) {
        state = store.dispatch(orgId, 'dispatch', { intentId }, actor);
        const intent = state.intents.find(i => i.id === intentId);
        if (intent.status !== 'dispatched') continue;
        stats.intentsDispatched++;
        const result = await execute(orgId, intent);
        stats.outcomes[result.outcome] = (stats.outcomes[result.outcome] || 0) + 1;
        state = store.dispatch(orgId, 'record', { intentId, result }, actor);
      }
      await reconcileUnlocked(orgId, actor);
      store.dispatch(orgId, 'closeCycle', {}, actor);
      stats.cycles++;
      return store.get(orgId);
    });
  }

  async function reconcileUnlocked(orgId, actor) {
    const pending = store.raw(orgId).intents.filter(i => i.status === 'unknown');
    for (const intent of pending) {
      const result = store.providerResult?.(orgId, intent.id) || await callAdapter('lookup', intent);
      if (result.outcome !== 'unknown') store.saveProviderResult?.(orgId, intent.id, intent.adapter, result);
      store.dispatch(orgId, 'reconcile', { intentId: intent.id, result }, actor);
      if (result.outcome !== 'unknown') stats.reconciled++;
    }
    return pending.length;
  }

  /** Which writer a job would use right now: live only when the server configured one AND the owner permitted it. */
  function researchWriter(orgId) {
    const allowed = store.raw(orgId).pilot?.liveProviderAllowed === true;
    return liveWriter && allowed ? liveWriter : simWriter;
  }

  /** Runs one production attempt for a funded research job through the durable intent protocol. */
  function runJob(orgId, jobId, actor) {
    return withLock(orgId, async () => {
      const writer = researchWriter(orgId);
      let state = store.dispatch(orgId, 'startJob', { jobId, adapter: writer.name, live: writer.live }, actor);
      const intentId = state.lastJobIntent;
      state = store.dispatch(orgId, 'dispatch', { intentId }, actor);
      const intent = state.intents.find(i => i.id === intentId);
      if (intent.status === 'dispatched') {
        stats.intentsDispatched++;
        const result = await execute(orgId, intent);
        stats.outcomes[result.outcome] = (stats.outcomes[result.outcome] || 0) + 1;
        stats.research = (stats.research || 0) + 1;
        store.dispatch(orgId, 'record', { intentId, result }, actor);
      }
      return store.get(orgId);
    });
  }

  /** Issues every due retainer job; the server mints a customer-link secret for each. */
  function issueRetainers(orgId, actor = SYSTEM) {
    return withLock(orgId, async () => {
      const due = dueRetainers(orgId);
      if (!due) return store.get(orgId);
      const portalTokens = Array.from({ length: due }, () => randomBytes(24).toString('base64url'));
      const state = store.dispatch(orgId, 'issueRetainers', { portalTokens }, actor);
      flushSoon(orgId);
      return state;
    });
  }
  function dueRetainers(orgId) {
    const at = Date.now();
    return (store.raw(orgId).retainers || []).filter(r => r.status === 'active' && Date.parse(r.nextAt) <= at).length;
  }

  const linkFor = (orgId, job) => job?.portal?.token ? `${publicUrl.replace(/\/+$/, '')}/portal/${orgId}.${job.portal.token}` : 'ask us for your link';
  /** Sends queued customer messages: authorize and mark sending (tx) → mailer (no tx) → save → record (tx). */
  function flushOutbox(orgId, actor = SYSTEM) {
    return withLock(orgId, async () => {
      let sent = 0;
      for (const queued of (store.raw(orgId).outbox || []).filter(m => m.status === 'pending').slice(0, 20)) {
        const state = store.dispatch(orgId, 'sendMessage', { messageId: queued.id }, actor);
        const m = state.outbox.find(x => x.id === queued.id);
        if (m.status !== 'sending') continue;
        const job = store.raw(orgId).jobs.find(j => j.id === m.jobId);
        const result = store.providerResult?.(orgId, m.id) || await sendMail({ id: m.id, to: m.to, subject: m.subject, text: m.body.replaceAll('{link}', linkFor(orgId, job)) });
        if (result.outcome !== 'unknown') store.saveProviderResult?.(orgId, m.id, mailer.name, result);
        store.dispatch(orgId, 'recordMessage', { messageId: m.id, result }, actor);
        if (result.outcome === 'sent') sent++;
      }
      stats.messagesSent = (stats.messagesSent || 0) + sent;
      return sent;
    });
  }
  async function sendMail(message) {
    let timeout;
    try {
      return await Promise.race([mailer.send(message), new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('mailer timeout')), mailer.timeoutMs || 5000); })]);
    } catch (error) {
      stats.adapterErrors++;
      log('warn', 'mailer_error', { messageId: message.id, error: error.message });
      return { outcome: 'unknown', error: 'The mail provider did not answer in time.', adapter: mailer.name };
    } finally { clearTimeout(timeout); }
  }
  const pendingMail = orgId => (store.raw(orgId).outbox || []).some(m => m.status === 'pending');
  /** Sends queued messages in the background after a request, without delaying the response. */
  function flushSoon(orgId) {
    if (!pendingMail(orgId)) return;
    setTimeout(() => { flushOutbox(orgId).catch(error => log('warn', 'outbox_flush_failed', { orgId, error: error.message })); }, 0);
  }

  function reconcile(orgId, actor = SYSTEM) {
    return withLock(orgId, async () => { await reconcileUnlocked(orgId, actor); store.dispatch(orgId, 'closeCycle', {}, actor); return store.get(orgId); });
  }

  /**
   * Startup recovery. An intent interrupted mid-dispatch is recorded from its saved provider result when
   * the call had finished; otherwise it becomes unknown and stays reserved. Nothing is released or retried.
   */
  function recover() {
    let recovered = 0, restored = 0;
    for (const orgId of store.orgIds()) {
      for (const intent of store.raw(orgId).intents) {
        if (intent.status === 'dispatched') {
          const saved = store.providerResult?.(orgId, intent.id);
          store.dispatch(orgId, 'record', { intentId: intent.id, result: saved || { outcome: 'unknown' } }, SYSTEM);
          if (saved) restored++; else recovered++;
        }
        else if (intent.status === 'reserved') { store.dispatch(orgId, 'dispatch', { intentId: intent.id }, SYSTEM); const s = store.raw(orgId).intents.find(i => i.id === intent.id); if (s.status === 'dispatched') { store.dispatch(orgId, 'record', { intentId: intent.id, result: { outcome: 'unknown' } }, SYSTEM); recovered++; } }
      }
    }
    let mail = 0;
    for (const orgId of store.orgIds()) {
      for (const m of store.raw(orgId).outbox || []) {
        if (m.status !== 'sending') continue;
        const saved = store.providerResult?.(orgId, m.id);
        store.dispatch(orgId, 'recordMessage', { messageId: m.id, result: saved || { outcome: 'unknown', error: 'The server stopped while this message was being sent.' } }, SYSTEM);
        mail++;
      }
    }
    if (recovered || restored || mail) log('warn', 'recovered_interrupted_intents', { unknown: recovered, restoredFromSavedResult: restored, messages: mail });
    return recovered + restored + mail;
  }

  // ---- operational alerts ----------------------------------------------------------
  const lastAlertSync = new Map();
  async function syncAlerts(orgId) {
    const current = store.get(orgId).alerts;
    const changed = store.syncAlerts(orgId, current);
    if (changed.opened || changed.resolved) log(changed.opened ? 'warn' : 'info', 'alerts_changed', { orgId, ...changed, open: current.length });
    if (!alertSink) return changed;
    const workspace = store.org(orgId)?.name || orgId;
    for (const row of store.alertDeliveries(orgId)) {
      const kind = row.resolved_at ? 'resolved' : 'opened';
      const alert = { key: row.key, severity: row.severity, area: row.area, title: row.title, detail: row.detail, openedAt: row.opened_at, resolvedAt: row.resolved_at };
      const result = await alertSink.send({ type: `alert.${kind}`, orgId, workspace, at: new Date().toISOString(), alert,
        text: `${kind === 'resolved' ? 'Resolved' : row.severity.toUpperCase()}: ${row.title} — ${workspace}${kind === 'opened' && row.detail ? `. ${row.detail}` : ''}` }, `${orgId}:${row.key}:${kind}:${row.opened_at}`);
      if (result.ok) store.markAlertSent(orgId, row.key, kind);
      else { store.markAlertFailed(orgId, row.key, result.error || 'failed'); log('warn', 'alert_delivery_failed', { orgId, key: row.key, error: result.error }); }
    }
    return changed;
  }

  // ---- signed checkpoints ----------------------------------------------------------
  function checkpoint(orgId, { force = false } = {}) {
    return withLock(orgId, async () => {
      const created = store.createCheckpoint(orgId, signer, { force });
      if (created) log('info', 'checkpoint_created', { orgId, seq: created.seq, signed: Boolean(created.signature) });
      await publishCheckpoints(orgId);
      return created;
    });
  }
  async function publishCheckpoints(orgId) {
    if (!alertSink) return 0;
    let sent = 0;
    for (const c of store.unpublishedCheckpoints(orgId, alertSink.host)) {
      const result = await alertSink.send({ type: 'checkpoint.created', orgId, workspace: store.org(orgId)?.name || orgId, at: new Date().toISOString(), checkpoint: c, publicKey: signer?.publicKeyPem || null,
        text: `Audit checkpoint ${c.seq} for ${store.org(orgId)?.name || orgId}: journal ${c.journal.count} entries (head ${c.journal.head.slice(0, 12)}…)${c.signature ? `, signed by key ${c.keyId}` : ', unsigned'}.` }, `${orgId}:checkpoint:${c.seq}`);
      if (!result.ok) { log('warn', 'checkpoint_publish_failed', { orgId, seq: c.seq, error: result.error }); break; }
      store.markCheckpointPublished(orgId, c.seq, alertSink.host); sent++;
    }
    return sent;
  }
  const checkpointDue = orgId => { const last = store.checkpoints(orgId, 1)[0]; return !last || Date.now() - Date.parse(last.at) >= checkpointEveryMs; };

  async function tick() {
    for (const orgId of store.orgIds()) {
      try {
        if (dueRetainers(orgId)) await issueRetainers(orgId);
        if (pendingMail(orgId)) await flushOutbox(orgId);
        if (Date.now() - (lastAlertSync.get(orgId) || 0) >= alertEveryMs) { lastAlertSync.set(orgId, Date.now()); await syncAlerts(orgId); }
        if (checkpointDue(orgId)) await checkpoint(orgId);
      } catch (error) { log('warn', 'scheduler_failed', { orgId, error: error.message }); }
    }
    for (const orgId of store.orgIds()) {
      const s = store.raw(orgId);
      if (!s.settings.autopilotEnabled || s.frozen.active) continue;
      const last = lastAutopilot.get(orgId) || 0;
      if (Date.now() - last < s.settings.autopilotIntervalSec * 1000) continue;
      lastAutopilot.set(orgId, Date.now());
      try { await runCycle(orgId, { actor: SYSTEM }); stats.autopilotRuns++; }
      catch (error) { log('warn', 'autopilot_cycle_failed', { orgId, error: error.message }); }
    }
  }

  return {
    adapter, stats, runCycle, runJob, reconcile, recover, issueRetainers, flushOutbox, flushSoon, liveResearchConfigured: Boolean(liveWriter),
    /**
     * Sends an account email (a password reset link) to a person, not a customer. This is a platform
     * function, not an agent action: it moves no money, is recorded in the audit chain by the store,
     * and is only offered when a real email service is configured. Never retried automatically.
     */
    async accountEmail(message) {
      if (!mailer.live) return { outcome: 'skipped' };
      let timeout;
      try {
        return await Promise.race([mailer.send(message), new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('mailer timeout')), mailer.timeoutMs || 5000); })]);
      } catch (error) {
        log('warn', 'account_mail_error', { error: error.message });
        return { outcome: 'unknown' };
      } finally { clearTimeout(timeout); }
    },
    mail: { adapter: mailer.name, live: Boolean(mailer.live), host: mailer.host || null, publicUrl: publicUrl || null },
    syncAlerts, checkpoint, publishCheckpoints,
    alerting: { configured: Boolean(alertSink), host: alertSink?.host || null, signed: Boolean(alertSink?.signed) },
    signing: signer ? { algorithm: signer.algorithm, keyId: signer.keyId, publicKey: signer.publicKeyPem } : null,
    research: orgId => { const w = researchWriter(orgId); return { writer: w.name, live: w.live, liveConfigured: Boolean(liveWriter), model: liveWriter?.model || null }; },
    start(intervalMs = 1000) { if (!timer) { timer = setInterval(() => { tick().catch(() => {}); }, intervalMs); timer.unref?.(); } },
    stop() { clearInterval(timer); timer = null; },
    idle: () => Promise.all([...locks.values()]),
  };
}
