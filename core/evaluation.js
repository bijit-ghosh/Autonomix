// Candidate evaluation and cohort benchmark. Pure and deterministic for given seeds.
import { DEFAULT_PARAMS, SCENARIOS, profileFor, simulateAgent } from './market.js';

export const HELD_OUT_SEEDS = Object.freeze(['ho-1', 'ho-2', 'ho-3', 'ho-4', 'ho-5', 'ho-6']);
export const SHOCKS = Object.freeze(Object.keys(SCENARIOS).filter(name => name !== 'normal'));

/** Shock schedule: normal market with a shock window in the middle of the run. */
export function shockSchedule(shock, cycles) {
  if (!shock || shock === 'normal') return () => 'normal';
  const start = Math.floor(cycles * 0.4), end = Math.floor(cycles * 0.6);
  return c => (c >= start && c < end ? shock : 'normal');
}

function aggregate(runs) {
  const n = runs.length;
  const mean = key => runs.reduce((s, r) => s + r[key], 0) / n;
  return {
    runs: n,
    survivalRate: runs.filter(r => r.survived).length / n,
    meanNet: Math.round(mean('net')),
    worstNet: Math.min(...runs.map(r => r.net)),
    meanRefundRate: Number(mean('refundRate').toFixed(4)),
    meanMaxDrawdown: Math.round(mean('maxDrawdown')),
    breakerTrips: runs.reduce((s, r) => s + r.breakerTrips, 0),
  };
}

/**
 * Compares a candidate behavior against the current baseline on held-out seeds and shocks.
 * The candidate never sees these seeds while it is generated, and the evaluator is not agent-modifiable.
 */
export function evaluateCandidate({ strategy, baseline = DEFAULT_PARAMS, candidate, cycles = 40, startCash = 200_000, seeds = HELD_OUT_SEEDS }) {
  const profile = profileFor(strategy);
  const conditions = ['normal', 'cost-spike', 'price-war', 'refund-wave'];
  const run = params => aggregate(seeds.flatMap(seed => conditions.map(shock => simulateAgent({ profile, params, cycles, seed: `${seed}:${shock}`, schedule: shockSchedule(shock, cycles), startCash }))));
  const base = run(baseline), cand = run(candidate);
  const reasons = [];
  if (cand.meanNet <= base.meanNet * 1.02 + 100) reasons.push('Mean net contribution does not beat baseline by at least 2%.');
  if (cand.survivalRate < base.survivalRate) reasons.push('Survival rate regressed under shocks.');
  if (cand.meanRefundRate > base.meanRefundRate + 0.02) reasons.push('Refund rate regressed by more than 2 points.');
  if (cand.worstNet < base.worstNet - Math.abs(base.worstNet) * 0.25 - 500) reasons.push('Worst-case outcome regressed by more than 25%.');
  return { passed: reasons.length === 0, reasons: reasons.length ? reasons : ['Candidate beats baseline on held-out seeds without survival, refund or tail regression.'], baseline: base, candidate: cand, cycles, seeds: seeds.length, conditions };
}

/** Fleet cohort benchmark: each agent's current behavior under a shock, across seeds. */
export function runBenchmark({ agents, shock = 'normal', cycles = 120, seeds = 5, startCash }) {
  if (!Number.isInteger(cycles) || cycles < 10 || cycles > 2000) throw Object.assign(new Error('Cycles must be an integer from 10 to 2000.'), { status: 400 });
  if (!Number.isInteger(seeds) || seeds < 1 || seeds > 50) throw Object.assign(new Error('Seeds must be an integer from 1 to 50.'), { status: 400 });
  if (shock !== 'normal' && !SHOCKS.includes(shock)) throw Object.assign(new Error(`Shock must be one of: normal, ${SHOCKS.join(', ')}.`), { status: 400 });
  const results = agents.map(agent => {
    const runs = Array.from({ length: seeds }, (_, i) => simulateAgent({ profile: profileFor(agent.strategy), params: agent.params || DEFAULT_PARAMS, cycles, seed: `bench:${agent.id}:${shock}:${i}`, schedule: shockSchedule(shock, cycles), startCash: startCash ?? Math.max(agent.balance, 1) }));
    const ruin = runs.filter(r => !r.survived).map(r => r.ruinedAt);
    return { agentId: agent.id, agentName: agent.name, version: agent.version, ...aggregate(runs), medianCyclesToRuin: ruin.length ? ruin.sort((a, b) => a - b)[Math.floor(ruin.length / 2)] : null };
  });
  const cohort = { survivalRate: results.length ? results.reduce((s, r) => s + r.survivalRate, 0) / results.length : 0, meanNet: Math.round(results.reduce((s, r) => s + r.meanNet, 0)) };
  return { shock, cycles, seeds, results, cohort, disclosure: 'Deterministic simulated market. Results describe sandbox behavior only and do not establish live commercial competence.' };
}
