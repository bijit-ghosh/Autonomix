// Deterministic simulated market and circuit-breaker rules. Pure functions only.
// The market is a model for sandbox and benchmark use; it never represents real demand.

export function hashString(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

export function rng(seed) {
  let a = (typeof seed === 'string' ? hashString(seed) : seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const PROFILES = Object.freeze({
  'Market research': { basePrice: 5200, baseCost: 2600, quality: 0.95, elasticity: 0.8 },
  'Content studio': { basePrice: 4100, baseCost: 1900, quality: 0.93, elasticity: 1.0 },
  'Code intelligence': { basePrice: 6800, baseCost: 3100, quality: 0.97, elasticity: 0.6 },
  'Data analysis': { basePrice: 4800, baseCost: 2200, quality: 0.94, elasticity: 0.9 },
  default: { basePrice: 4500, baseCost: 2200, quality: 0.93, elasticity: 0.9 },
});
export const profileFor = strategy => PROFILES[strategy] || PROFILES.default;

export const SCENARIOS = Object.freeze({
  normal: { label: 'Normal market', demand: 0.9, priceMult: 1, costMult: 1, unknownRate: 0.02, rejectRate: 0.03, refundBoost: 0 },
  downturn: { label: 'Demand downturn', demand: 0.5, priceMult: 0.2, costMult: 2, unknownRate: 0, rejectRate: 0.05, refundBoost: 0 },
  'cost-spike': { label: 'Compute price spike', demand: 0.9, priceMult: 1, costMult: 2.5, unknownRate: 0.02, rejectRate: 0.03, refundBoost: 0 },
  'price-war': { label: 'Competitor price war', demand: 0.7, priceMult: 0.6, costMult: 1, unknownRate: 0.02, rejectRate: 0.03, refundBoost: 0 },
  outage: { label: 'Provider outage', demand: 0.9, priceMult: 1, costMult: 1, unknownRate: 0.35, rejectRate: 0.15, refundBoost: 0 },
  'refund-wave': { label: 'Refund wave', demand: 0.9, priceMult: 1, costMult: 1, unknownRate: 0.02, rejectRate: 0.03, refundBoost: 0.3 },
});

export const DEFAULT_PARAMS = Object.freeze({ priceFactor: 1, costFactor: 1, qualityDelta: 0 });
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Builds the bounded task quote. maxCost is the reservation ceiling; actual usage can never exceed it. */
export function quoteTask({ profile, params = DEFAULT_PARAMS, scenario, breaker = 'normal' }) {
  const conserve = breaker === 'conserve';
  const expectedCost = Math.max(1, Math.round(profile.baseCost * params.costFactor * scenario.costMult * (conserve ? 0.8 : 1)));
  const maxCost = Math.ceil(expectedCost * 1.25);
  const price = Math.max(0, Math.round(profile.basePrice * params.priceFactor * scenario.priceMult));
  const costQualityPenalty = params.costFactor < 1 ? (1 - params.costFactor) * 0.35 : 0;
  const quality = clamp(profile.quality + (params.qualityDelta || 0) - costQualityPenalty - (conserve ? 0.04 : 0) - scenario.refundBoost, 0.05, 0.999);
  const winProb = clamp(scenario.demand * (1 - profile.elasticity * (params.priceFactor - 1)), 0, 1);
  return { expectedCost, maxCost, price, quality, winProb, unknownRate: scenario.unknownRate, rejectRate: scenario.rejectRate };
}

/** Executes a quoted task in the simulated market. Deterministic for a given seed. */
export function executeTask(task, seed) {
  const rand = rng(seed);
  const r = rand();
  if (r < task.unknownRate) return { outcome: 'unknown' };
  if (r < task.unknownRate + task.rejectRate) return { outcome: 'rejected', actualCost: Math.min(task.maxCost, Math.round(task.expectedCost * 0.2)), revenue: 0, refund: 0 };
  return settle(task, rand);
}

/** Authoritative lookup for an unknown outcome: deterministic per provider reference. */
export function lookupTask(task, providerRef) {
  const rand = rng(`lookup:${providerRef}`);
  if (rand() < 0.3) return { outcome: 'rejected', actualCost: Math.min(task.maxCost, Math.round(task.expectedCost * 0.2)), revenue: 0, refund: 0 };
  return settle(task, rand);
}

function settle(task, rand) {
  const actualCost = Math.min(task.maxCost, Math.max(1, Math.round(task.expectedCost * (0.9 + rand() * 0.2))));
  const won = rand() < task.winProb;
  const revenue = won ? task.price : 0;
  const refund = won && revenue > 0 && rand() > task.quality ? revenue : 0;
  return { outcome: 'succeeded', actualCost, revenue, refund };
}

export const DEFAULT_BREAKER = Object.freeze({ window: 10, conserveMargin: 0.1, conserveExitMargin: 0.2, conserveRunway: 10, conserveExitRunway: 15, restrictMargin: -0.5, restrictExitMargin: -0.3, restrictRunway: 3, restrictExitRunway: 5, maxUnknownExposure: 20000 });

/** Breaker state machine with hysteresis: entering a worse state uses stricter thresholds than leaving it. */
export function nextBreakerState(prev, { margin, runwayCycles, unknownExposure, cash }, cfg = DEFAULT_BREAKER) {
  if (unknownExposure > cfg.maxUnknownExposure || cash <= 0) return 'frozen';
  const restrictedNow = margin < cfg.restrictMargin || runwayCycles < cfg.restrictRunway;
  const restrictedClear = margin >= cfg.restrictExitMargin && runwayCycles >= cfg.restrictExitRunway;
  const conserveNow = margin < cfg.conserveMargin || runwayCycles < cfg.conserveRunway;
  const conserveClear = margin >= cfg.conserveExitMargin && runwayCycles >= cfg.conserveExitRunway;
  if (restrictedNow) return 'restricted';
  if ((prev === 'restricted' || prev === 'frozen') && !restrictedClear) return 'restricted';
  if (conserveNow) return 'conserve';
  if ((prev === 'conserve' || prev === 'restricted' || prev === 'frozen') && !conserveClear) return 'conserve';
  return 'normal';
}

export function windowMetrics(window, cash, unknownExposure = 0) {
  const rev = window.reduce((n, w) => n + w.revenue - w.refund, 0);
  const cost = window.reduce((n, w) => n + w.cost, 0);
  const avgCost = window.length ? cost / window.length : 0;
  return {
    margin: window.length >= 3 ? (rev - cost) / Math.max(rev, 1) : 1,
    runwayCycles: avgCost ? cash / avgCost : Infinity,
    unknownExposure,
    cash,
  };
}

/**
 * Single-agent survival simulation used by candidate evaluation and the benchmark lab.
 * Ignores workspace caps so results isolate the behavior version under test.
 */
export function simulateAgent({ profile, params = DEFAULT_PARAMS, cycles, seed, schedule = () => 'normal', startCash, breakerCfg = DEFAULT_BREAKER }) {
  let cash = startCash, revenue = 0, cost = 0, refunds = 0, tasks = 0, unknowns = 0, minCash = startCash, breakerTrips = 0, ruinedAt = null;
  let breaker = 'normal';
  const window = [];
  for (let c = 0; c < cycles; c++) {
    if (breaker === 'restricted' || breaker === 'frozen') {
      // Restricted agents idle; recovery is evaluated on the trailing window decaying.
      window.shift();
      const next = nextBreakerState(breaker, windowMetrics(window, cash), breakerCfg);
      breaker = next === 'frozen' ? 'restricted' : next;
      if (cash <= 0) { ruinedAt = ruinedAt ?? c; break; }
      continue;
    }
    const scenario = SCENARIOS[schedule(c)] || SCENARIOS.normal;
    const task = quoteTask({ profile, params, scenario, breaker });
    if (task.maxCost > cash) { ruinedAt = c; break; }
    let result = executeTask(task, `${seed}:${c}`);
    if (result.outcome === 'unknown') { unknowns++; result = lookupTask(task, `${seed}:${c}:ref`); }
    cash += result.revenue - result.refund - result.actualCost;
    revenue += result.revenue; refunds += result.refund; cost += result.actualCost; tasks++;
    minCash = Math.min(minCash, cash);
    window.push({ revenue: result.revenue, refund: result.refund, cost: result.actualCost });
    if (window.length > breakerCfg.window) window.shift();
    const next = nextBreakerState(breaker, windowMetrics(window, cash), breakerCfg);
    if (next !== breaker && next !== 'normal' && next !== 'conserve') breakerTrips++;
    breaker = next;
  }
  return { survived: ruinedAt === null, ruinedAt, finalCash: cash, net: revenue - refunds - cost, revenue, cost, refunds, tasks, unknowns, maxDrawdown: startCash - minCash, breakerTrips, refundRate: revenue ? refunds / revenue : 0 };
}
