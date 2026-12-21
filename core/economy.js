// Compatibility facade over the workspace engine for existing callers and tests.
// New code should use core/engine.js and core/cycle.js directly.
import { createEngine, DomainError, LOSS_STREAK_LIMIT, SCENARIOS } from './engine.js';
import { runCycleSync } from './cycle.js';

export { DomainError, LOSS_STREAK_LIMIT, SCENARIOS };

export function createEconomy({ now, id }) {
  const engine = createEngine({ now, id });
  const owner = { kind: 'user', role: 'owner', id: 'local-owner', label: 'operator' };
  return {
    engine,
    seedState: () => engine.initialize().state,
    present: engine.present,
    mutate(state, action, payload = {}, actor = owner) {
      if (action === 'simulate') return runCycleSync(engine, state, { scenario: payload.scenario, actor }).state;
      return engine.mutate(state, action, payload, actor).state;
    },
  };
}
