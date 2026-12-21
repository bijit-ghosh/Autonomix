// Synchronous orchestration of one plan → dispatch → execute → record → close cycle.
// Used by tests, benchmarks and the compatibility facade. The server runtime performs the
// same steps with asynchronous adapters and a separate transaction around each step.
import { executeTask } from './market.js';

export function runCycleSync(engine, state, { scenario = 'normal', actor, execute = (intent) => executeTask(intent.task, intent.id) } = {}) {
  const journal = [], audit = [];
  const step = (s, action, payload) => {
    const r = engine.mutate(s, action, payload, actor);
    journal.push(...r.journal); audit.push(...r.audit);
    return r.state;
  };
  let s = step(state, 'plan', { scenario });
  for (const intentId of s.lastPlan.intentIds) {
    s = step(s, 'dispatch', { intentId });
    const intent = s.intents.find(i => i.id === intentId);
    if (intent.status !== 'dispatched') continue;
    s = step(s, 'record', { intentId, result: execute(intent) });
  }
  s = step(s, 'closeCycle', {});
  return { state: s, journal, audit };
}
