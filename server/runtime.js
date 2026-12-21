// Execution runtime: runs the durable intent protocol with separate transactions around
// the external effect. Reserve (tx) → dispatch (tx) → adapter call (no tx) → record (tx).
// A crash between dispatch and record leaves the intent "dispatched"; recovery marks it
// unknown and keeps the reservation until reconciliation. Nothing is blindly retried.
// Every finished adapter result is saved to the database before it is recorded, so a crash between
// the external call and the record step recovers the real outcome instead of leaving it unknown.
import { createSimMarketAdapter } from '../adapters/execution/sim-market.js';
import { createSimWriterAdapter } from '../adapters/research/sim-writer.js';

const SYSTEM = { kind: 'system', id: 'scheduler', label: 'scheduler' };

export function createRuntime({ store, adapter = createSimMarketAdapter(), simWriter = createSimWriterAdapter(), liveWriter = null, log = () => {} }) {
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
    if (recovered || restored) log('warn', 'recovered_interrupted_intents', { unknown: recovered, restoredFromSavedResult: restored });
    return recovered + restored;
  }

  async function tick() {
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
    adapter, stats, runCycle, runJob, reconcile, recover, liveResearchConfigured: Boolean(liveWriter),
    research: orgId => { const w = researchWriter(orgId); return { writer: w.name, live: w.live, liveConfigured: Boolean(liveWriter), model: liveWriter?.model || null }; },
    start(intervalMs = 1000) { if (!timer) { timer = setInterval(() => { tick().catch(() => {}); }, intervalMs); timer.unref?.(); } },
    stop() { clearInterval(timer); timer = null; },
    idle: () => Promise.all([...locks.values()]),
  };
}
