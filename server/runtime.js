// Execution runtime: runs the durable intent protocol with separate transactions around
// the external effect. Reserve (tx) → dispatch (tx) → adapter call (no tx) → record (tx).
// A crash between dispatch and record leaves the intent "dispatched"; recovery marks it
// unknown and keeps the reservation until reconciliation. Nothing is blindly retried.
import { createSimMarketAdapter } from '../adapters/execution/sim-market.js';

const SYSTEM = { kind: 'system', id: 'scheduler', label: 'scheduler' };

export function createRuntime({ store, adapter = createSimMarketAdapter(), log = () => {} }) {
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

  async function callAdapter(fn, intent) {
    let timeout;
    try {
      return await Promise.race([
        adapter[fn](intent),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('adapter timeout')), adapter.timeoutMs || 5000); }),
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
        const result = await callAdapter('execute', intent);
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
      const result = await callAdapter('lookup', intent);
      store.dispatch(orgId, 'reconcile', { intentId: intent.id, result }, actor);
      if (result.outcome !== 'unknown') stats.reconciled++;
    }
    return pending.length;
  }

  function reconcile(orgId, actor = SYSTEM) {
    return withLock(orgId, async () => { await reconcileUnlocked(orgId, actor); store.dispatch(orgId, 'closeCycle', {}, actor); return store.get(orgId); });
  }

  /** Startup recovery: intents interrupted mid-dispatch become unknown, never released. */
  function recover() {
    let recovered = 0;
    for (const orgId of store.orgIds()) {
      for (const intent of store.raw(orgId).intents) {
        if (intent.status === 'dispatched') { store.dispatch(orgId, 'record', { intentId: intent.id, result: { outcome: 'unknown' } }, SYSTEM); recovered++; }
        else if (intent.status === 'reserved') { store.dispatch(orgId, 'dispatch', { intentId: intent.id }, SYSTEM); const s = store.raw(orgId).intents.find(i => i.id === intent.id); if (s.status === 'dispatched') { store.dispatch(orgId, 'record', { intentId: intent.id, result: { outcome: 'unknown' } }, SYSTEM); recovered++; } }
      }
    }
    if (recovered) log('warn', 'recovered_interrupted_intents', { recovered });
    return recovered;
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
    adapter, stats, runCycle, reconcile, recover,
    start(intervalMs = 1000) { if (!timer) { timer = setInterval(() => { tick().catch(() => {}); }, intervalMs); timer.unref?.(); } },
    stop() { clearInterval(timer); timer = null; },
    idle: () => Promise.all([...locks.values()]),
  };
}
