// Simulated execution adapter implementing the execution port.
// It never contacts an external system. Latency and failures are deterministic per intent.
import { executeTask, lookupTask } from '../../core/market.js';

export function createSimMarketAdapter({ latencyMs = 0, timeoutMs = 2000 } = {}) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  return {
    name: 'sim-market',
    live: false,
    /** Executes once per idempotency key. Duplicate calls return the same deterministic outcome. */
    async execute(intent) {
      if (latencyMs) await wait(latencyMs);
      return { ...executeTask(intent.task, intent.id), providerRef: `sim:${intent.id}` };
    },
    /** Authoritative status lookup for an unknown outcome. */
    async lookup(intent) {
      if (latencyMs) await wait(latencyMs);
      return { ...lookupTask(intent.task, intent.providerRef || `sim:${intent.id}`), providerRef: intent.providerRef };
    },
    timeoutMs,
  };
}
