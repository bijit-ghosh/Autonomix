// Autonomix workspace engine. Provider-independent domain logic.
// Clock and identifier sources are injected. Every mutation is atomic: it either
// returns a complete next state plus the journal/audit records it produced, or throws.
import { USD, applyEntry, balanceOf, sumPrefix, trialBalance, reversalLines } from './ledger.js';
import { SCENARIOS, DEFAULT_PARAMS, DEFAULT_BREAKER, profileFor, quoteTask, nextBreakerState, windowMetrics } from './market.js';
import { evaluateCandidate } from './evaluation.js';
import { evaluateAutonomy } from './autonomy.js';
import { authorizeAction } from './permissions.js';

export { SCENARIOS };
export const LOSS_STREAK_LIMIT = 3;
export const MAX_MONEY = 1_000_000_000_000;
export const SCHEMA_VERSION = 2;
export const TIER_TASK_CAP = Object.freeze({ 0: 10_000, 1: 25_000, 2: 100_000, 3: 250_000 });
export const DEFAULT_POLICY = Object.freeze({
  version: 'autonomy-policy-2026.12',
  maxEvidenceAgeMs: 86_400_000,
  tiers: {
    1: { minObservedDays: 7, minSettledTasks: 20, maxRefundRate: 0.1, minRunwayDays: 14, minNetMargin: 0.1 },
    2: { minObservedDays: 30, minSettledTasks: 200, maxRefundRate: 0.05, minRunwayDays: 30, minNetMargin: 0.15 },
    3: { minObservedDays: 90, minSettledTasks: 1000, maxRefundRate: 0.03, minRunwayDays: 60, minNetMargin: 0.2 },
  },
});

export class DomainError extends Error {
  constructor(message, status = 400, details) { super(message); this.status = status; if (details) this.details = details; }
}

export const ACCOUNTS = Object.freeze({
  treasury: 'asset:treasury',
  equity: 'equity:owner',
  adjustments: 'equity:adjustments',
  cash: id => `asset:agent:${id}:cash`,
  reserved: id => `asset:agent:${id}:reserved`,
  escrow: id => `asset:escrow:${id}`,
  revenue: id => `income:revenue:${id}`,
  refunds: id => `income:refunds:${id}`,
  compute: id => `expense:compute:${id}`,
});

const TAIL = { events: 200, journal: 300, closedIntents: 150 };
const INTENT_OPEN = new Set(['reserved', 'dispatched', 'unknown']);

export function createEngine({ now, id }) {
  if (typeof now !== 'function' || typeof id !== 'function') throw new TypeError('Clock and identifier functions are required.');

  // ---- validation helpers -------------------------------------------------
  function money(value, label, minimum = 0) {
    if (!Number.isSafeInteger(value) || value < minimum || value > MAX_MONEY) throw new DomainError(`${label} must be an integer number of cents between ${minimum} and ${MAX_MONEY}.`);
    return value;
  }
  function text(value, label, max, min = 1) {
    const v = typeof value === 'string' ? value.trim() : '';
    if (v.length < min || v.length > max) throw new DomainError(`${label} must contain ${min}–${max} characters.`);
    return v;
  }
  function intIn(value, label, lo, hi) {
    if (!Number.isInteger(value) || value < lo || value > hi) throw new DomainError(`${label} must be an integer from ${lo} to ${hi}.`);
    return value;
  }
  function agentOf(s, agentId) {
    const a = s.agents.find(x => x.id === agentId);
    if (!a) throw new DomainError('Agent not found.', 404);
    return a;
  }

  // ---- record emitters ----------------------------------------------------
  function post(s, ctx, { kind, memo, agentId = null, ref = null, lines }) {
    const entry = { id: id(), seq: s.chain.journal + 1, at: now(), kind, memo, agentId, ref, lines: lines.filter(l => l.amount !== 0).map(l => ({ asset: USD, ...l })) };
    if (entry.lines.length < 2) return null;
    applyEntry(s.balances, entry);
    s.chain.journal = entry.seq;
    ctx.journal.push(entry);
    s.journalTail.unshift(entry);
    if (s.journalTail.length > TAIL.journal) s.journalTail.length = TAIL.journal;
    return entry;
  }
  function event(s, ctx, type, message, data) {
    const record = { id: id(), seq: s.chain.audit + 1, type, message, actor: ctx.actorLabel, createdAt: now(), ...(data ? { data } : {}) };
    s.chain.audit = record.seq;
    ctx.audit.push(record);
    s.events.unshift(record);
    if (s.events.length > TAIL.events) s.events.length = TAIL.events;
  }

  // ---- derived figures ----------------------------------------------------
  const cashOf = (s, a) => balanceOf(s.balances, ACCOUNTS.cash(a.id));
  const reservedOf = (s, a) => balanceOf(s.balances, ACCOUNTS.reserved(a.id));
  function totalCapital(s) { return sumPrefix(s.balances, 'asset:'); }
  function openCommitments(s) { return sumPrefix(s.balances, 'asset:agent:') - s.agents.reduce((n, a) => n + cashOf(s, a), 0); }
  function unknownExposure(s, agentId) { return s.intents.filter(i => i.status === 'unknown' && (!agentId || i.agentId === agentId)).reduce((n, i) => n + i.maxCost, 0); }
  function contributed(s) { return -(balanceOf(s.balances, ACCOUNTS.equity) + balanceOf(s.balances, ACCOUNTS.adjustments)); }

  function newAgent({ agentId, name, strategy, dailyLimit, at }) {
    return {
      id: agentId, name, strategy, status: 'active', tier: 0, version: 1,
      params: { ...DEFAULT_PARAMS }, versions: [{ version: 1, params: { ...DEFAULT_PARAMS }, at, source: 'initial' }],
      dailyLimit, spentToday: 0, revenue: 0, costs: 0, refunds: 0, tasksCompleted: 0, failedTasks: 0,
      lossStreak: 0, breaker: 'normal', window: [], canary: null,
      evidence: { since: at, observedDays: 0, lastDay: null, settled: 0, refunded: 0, revenue: 0, refunds: 0, cost: 0 },
      createdAt: at,
    };
  }

  // ---- initialization -----------------------------------------------------
  function initialize({ workspaceName = 'Autonomix workspace', seed = true } = {}) {
    const at = now();
    const s = {
      schemaVersion: SCHEMA_VERSION, mode: 'simulation', workspace: { name: workspaceName, createdAt: at },
      sim: { tick: 0, day: 1, cyclesPerDay: 4 },
      settings: { reserveFloor: 5_000_000, dailySpendLimit: 120_000, autopilotEnabled: false, autopilotIntervalSec: 30, maxUnknownExposure: DEFAULT_BREAKER.maxUnknownExposure },
      policy: structuredClone(DEFAULT_POLICY), tierTaskCap: { ...TIER_TASK_CAP },
      frozen: { active: false },
      balances: {}, agents: [], intents: [], grants: [], proposals: [], contracts: [], events: [], journalTail: [], reversed: [],
      chain: { journal: 0, audit: 0 },
    };
    const ctx = { journal: [], audit: [], actorLabel: 'system' };
    post(s, ctx, { kind: 'fund', memo: 'Initial simulated owner capital', lines: [{ account: ACCOUNTS.treasury, amount: 19_900_000 }, { account: ACCOUNTS.equity, amount: -19_900_000 }] });
    if (seed) {
      const seeds = [
        ['agent-atlas', 'Atlas', 'Market research', 3_200_000, 684_000, 148_000, 184, 4],
        ['agent-nova', 'Nova', 'Content studio', 2_400_000, 428_000, 172_000, 126, 5],
        ['agent-sentinel', 'Sentinel', 'Code intelligence', 1_800_000, 196_000, 225_000, 92, 1],
      ];
      for (const [agentId, name, strategy, budget, revenue, costs, done, failed] of seeds) {
        const a = newAgent({ agentId, name, strategy, dailyLimit: 40_000, at });
        Object.assign(a, { revenue, costs, tasksCompleted: done, failedTasks: failed });
        s.agents.push(a);
        post(s, ctx, { kind: 'allocate', agentId, memo: 'Initial simulated treasury allocation', lines: [{ account: ACCOUNTS.cash(agentId), amount: budget }, { account: ACCOUNTS.treasury, amount: -budget }] });
        post(s, ctx, { kind: 'seed', agentId, memo: 'Seed history: compute and operating costs', lines: [{ account: ACCOUNTS.compute(agentId), amount: costs }, { account: ACCOUNTS.cash(agentId), amount: -costs }] });
        post(s, ctx, { kind: 'seed', agentId, memo: 'Seed history: delivered services', lines: [{ account: ACCOUNTS.cash(agentId), amount: revenue }, { account: ACCOUNTS.revenue(agentId), amount: -revenue }] });
      }
      s.proposals.push(
        proposalRecord({ agent: s.agents[0], title: 'Batch research requests', description: 'Batch similar research jobs so shared retrieval is paid once, and add a cross-check step. Lowers compute per task while keeping refund risk flat.', change: { costFactor: 0.9, qualityDelta: 0.03 }, risk: 'low', source: 'seed', at }),
        proposalRecord({ agent: s.agents[1], title: 'Raise content pricing 25%', description: 'Charge a premium list price. Demand is price-elastic in this market, so evaluation may reject it.', change: { priceFactor: 1.25 }, risk: 'medium', source: 'seed', at }),
      );
    }
    event(s, ctx, 'system', 'Workspace initialized. All funds, workloads, and performance are simulated.');
    return { state: s, journal: ctx.journal, audit: ctx.audit };
  }

  function proposalRecord({ agent, title, description, change, risk, source, at }) {
    const merged = { ...agent.params, ...change };
    const parts = [];
    if (change.priceFactor) parts.push(`price ×${change.priceFactor}`);
    if (change.costFactor) parts.push(`compute ×${change.costFactor}`);
    if (change.qualityDelta) parts.push(`quality ${change.qualityDelta > 0 ? '+' : ''}${change.qualityDelta}`);
    return { id: id(), agentId: agent.id, agentName: agent.name, baseVersion: agent.version, title, description, change, candidateParams: merged, expectedImpact: parts.join(', '), risk, source, status: 'pending', evaluation: null, createdAt: at };
  }

  // ---- intent settlement ---------------------------------------------------
  function validResult(intent, result, allowUnknown) {
    if (!result || typeof result !== 'object') throw new DomainError('Execution result is required.');
    const allowed = allowUnknown ? ['succeeded', 'rejected', 'unknown'] : ['succeeded', 'rejected', 'unknown'];
    if (!allowed.includes(result.outcome)) throw new DomainError('Outcome must be succeeded, rejected or unknown.');
    if (result.outcome === 'unknown') return result;
    const { actualCost, revenue = 0, refund = 0 } = result;
    if (!Number.isSafeInteger(actualCost) || actualCost < 0 || actualCost > intent.maxCost) throw new DomainError('Actual cost must be an integer within the reserved maximum.');
    if (!Number.isSafeInteger(revenue) || revenue < 0 || revenue > MAX_MONEY) throw new DomainError('Revenue must be a nonnegative integer.');
    if (!Number.isSafeInteger(refund) || refund < 0 || refund > revenue) throw new DomainError('Refund must be a nonnegative integer not exceeding revenue.');
    return result;
  }

  function settleIntent(s, ctx, intent, result) {
    const a = agentOf(s, intent.agentId);
    const { actualCost, revenue = 0, refund = 0 } = result;
    const unused = intent.maxCost - actualCost;
    post(s, ctx, { kind: 'usage', agentId: a.id, ref: intent.id, memo: `Cycle ${intent.tick}: metered compute and tools (reserved ${intent.maxCost}, used ${actualCost})`, lines: [
      { account: ACCOUNTS.compute(a.id), amount: actualCost },
      { account: ACCOUNTS.cash(a.id), amount: unused },
      { account: ACCOUNTS.reserved(a.id), amount: -intent.maxCost },
    ] });
    if (revenue) post(s, ctx, { kind: 'revenue', agentId: a.id, ref: intent.id, memo: `Cycle ${intent.tick}: settled simulated service revenue`, lines: [{ account: ACCOUNTS.cash(a.id), amount: revenue }, { account: ACCOUNTS.revenue(a.id), amount: -revenue }] });
    if (refund) post(s, ctx, { kind: 'refund', agentId: a.id, ref: intent.id, memo: `Cycle ${intent.tick}: customer refund issued`, lines: [{ account: ACCOUNTS.refunds(a.id), amount: refund }, { account: ACCOUNTS.cash(a.id), amount: -refund }] });
    a.spentToday = Math.max(0, a.spentToday - unused);
    a.costs += actualCost; a.revenue += revenue; a.refunds += refund;
    if (result.outcome === 'succeeded') a.tasksCompleted++; else a.failedTasks++;
    const ev = a.evidence;
    ev.settled++; ev.revenue += revenue; ev.refunds += refund; ev.cost += actualCost; if (refund) ev.refunded++;
    if (ev.lastDay !== s.sim.day) { ev.observedDays++; ev.lastDay = s.sim.day; }
    a.window.push({ revenue, refund, cost: actualCost });
    if (a.window.length > DEFAULT_BREAKER.window) a.window.shift();
    if (a.canary) { a.canary.revenue += revenue - refund; a.canary.cost += actualCost; a.canary.samples++; }
    intent.status = 'closed'; intent.outcome = result.outcome; intent.actualCost = actualCost; intent.revenue = revenue; intent.refund = refund; intent.updatedAt = now();
    const net = revenue - refund - actualCost;
    event(s, ctx, 'execution', `${a.name} ${result.outcome === 'succeeded' ? 'completed' : 'had a rejected'} task in cycle ${intent.tick}${intent.scenario === 'normal' ? '' : ` (${intent.scenario})`}: net ${net >= 0 ? '+' : ''}${(net / 100).toFixed(2)} USD.`, { intentId: intent.id });
    a.lossStreak = net < 0 ? (a.lossStreak || 0) + 1 : 0;
    if (a.lossStreak >= LOSS_STREAK_LIMIT) {
      a.status = 'paused'; a.lossStreak = 0;
      const prior = a.tier; a.tier = Math.max(0, a.tier - 1);
      if (prior !== a.tier) revokeActiveGrants(s, ctx, a, 'Automatic demotion after consecutive losses');
      event(s, ctx, 'policy', `${a.name}: paused automatically after ${LOSS_STREAK_LIMIT} consecutive loss-making cycles; tier ${prior > a.tier ? `lowered to T${a.tier}` : `remains T${a.tier}`}. Operator review required to resume.`);
    }
  }

  function releaseIntent(s, ctx, intent, reason) {
    const a = agentOf(s, intent.agentId);
    post(s, ctx, { kind: 'release', agentId: a.id, ref: intent.id, memo: `Reservation released: ${reason}`, lines: [{ account: ACCOUNTS.cash(a.id), amount: intent.maxCost }, { account: ACCOUNTS.reserved(a.id), amount: -intent.maxCost }] });
    a.spentToday = Math.max(0, a.spentToday - intent.maxCost);
    intent.status = 'cancelled'; intent.outcome = 'cancelled'; intent.updatedAt = now();
    event(s, ctx, 'policy', `${a.name}: intent cancelled before dispatch (${reason}); reservation released.`, { intentId: intent.id });
  }

  function revokeActiveGrants(s, ctx, a, reason) {
    for (const g of s.grants) if (g.agentId === a.id && !g.revokedAt) { g.revokedAt = now(); g.revokeReason = reason; }
    event(s, ctx, 'governance', `${a.name}: active grants revoked (${reason}).`);
  }

  function expireGrants(s, ctx) {
    const nowMs = Date.parse(now());
    for (const g of s.grants) {
      if (g.revokedAt || Date.parse(g.expiresAt) > nowMs) continue;
      g.revokedAt = now(); g.revokeReason = 'expired';
      const a = s.agents.find(x => x.id === g.agentId);
      if (a && a.tier === g.toTier) { a.tier = g.fromTier; event(s, ctx, 'governance', `${a.name}: T${g.toTier} grant expired; tier returned to T${g.fromTier}.`); }
    }
  }

  function evidenceFor(s, a) {
    const ev = a.evidence, nowMs = Date.parse(now());
    const dailyCost = ev.observedDays ? ev.cost / ev.observedDays : 0;
    const unknown = unknownExposure(s, a.id) > 0;
    return {
      mode: s.mode, asOfMs: nowMs, agentVersion: a.version, policyVersion: s.policy.version,
      observedDays: ev.observedDays, settledTasks: ev.settled,
      refundRate: ev.revenue ? ev.refunds / ev.revenue : 0,
      runwayDays: dailyCost ? Math.floor(cashOf(s, a) / dailyCost) : (cashOf(s, a) > 0 ? 9999 : 0),
      netMargin: ev.revenue ? Math.min(1, (ev.revenue - ev.refunds - ev.cost) / ev.revenue) : 0,
      reconciled: !unknown, unknownSettlement: unknown, criticalViolation: false, operatorFreeze: s.frozen.active,
    };
  }

  function autonomyReport(s, a, authorization) {
    const evidence = evidenceFor(s, a);
    const decision = evaluateAutonomy({ currentTier: a.tier, nowMs: evidence.asOfMs, policy: s.policy, evidence, authorization });
    return { agentId: a.id, agentName: a.name, currentTier: a.tier, version: a.version, policyVersion: s.policy.version, evidence, ...decision };
  }

  function bumpVersion(s, ctx, a, params, source) {
    const prevTier = a.tier;
    a.version++; a.params = { ...params };
    a.versions.push({ version: a.version, params: { ...params }, at: now(), source });
    if (a.versions.length > 20) a.versions.shift();
    // Evidence and grants are version-bound: a behavior change does not inherit earned permissions.
    a.evidence = { since: now(), observedDays: 0, lastDay: null, settled: 0, refunded: 0, revenue: 0, refunds: 0, cost: 0 };
    if (prevTier > 0) { a.tier = 0; revokeActiveGrants(s, ctx, a, `behavior changed to v${a.version}; re-earn evidence`); }
  }

  // ---- actions --------------------------------------------------------------
  const actions = {
    create(s, ctx, p) {
      const name = text(p.name, 'Agent name', 60);
      const strategy = text(p.strategy, 'Strategy', 160);
      if (s.agents.some(a => a.name.toLowerCase() === name.toLowerCase())) throw new DomainError('An agent with that name already exists.', 409);
      const budget = money(p.budget, 'Budget', 1), dailyLimit = money(p.dailyLimit, 'Daily limit', 1);
      if (dailyLimit > budget) throw new DomainError('Daily limit cannot exceed the agent budget.');
      const treasury = balanceOf(s.balances, ACCOUNTS.treasury);
      if (budget > treasury) throw new DomainError('Insufficient unallocated treasury balance.');
      if (treasury - budget < s.settings.reserveFloor) throw new DomainError('Allocation would breach the treasury reserve floor.');
      const a = newAgent({ agentId: id(), name, strategy, dailyLimit, at: now() });
      s.agents.push(a);
      post(s, ctx, { kind: 'allocate', agentId: a.id, memo: 'Simulated treasury allocation', lines: [{ account: ACCOUNTS.cash(a.id), amount: budget }, { account: ACCOUNTS.treasury, amount: -budget }] });
      event(s, ctx, 'agent', `${name} created at T0 with a capped sandbox budget.`);
    },
    pause(s, ctx, p) { const a = agentOf(s, p.id); if (a.status === 'paused') throw new DomainError('Agent is already paused.', 409); a.status = 'paused'; event(s, ctx, 'agent', `${a.name} paused by operator.`); },
    resume(s, ctx, p) {
      const a = agentOf(s, p.id); if (a.status === 'active') throw new DomainError('Agent is already active.', 409);
      a.status = 'active'; a.lossStreak = 0; event(s, ctx, 'agent', `${a.name} resumed by operator.`);
    },
    plan(s, ctx, p) {
      if (s.frozen.active) throw new DomainError('Workspace is frozen. New work is blocked; reconciliation remains available.', 423);
      const scenarioName = p.scenario === undefined ? 'normal' : p.scenario;
      if (!Object.hasOwn(SCENARIOS, scenarioName)) throw new DomainError(`Scenario must be one of: ${Object.keys(SCENARIOS).join(', ')}.`);
      const scenario = SCENARIOS[scenarioName];
      expireGrants(s, ctx);
      s.sim.tick++;
      const day = Math.floor((s.sim.tick - 1) / s.sim.cyclesPerDay) + 1;
      if (day !== s.sim.day) { s.sim.day = day; for (const a of s.agents) a.spentToday = s.intents.filter(i => i.agentId === a.id && INTENT_OPEN.has(i.status)).reduce((n, i) => n + i.maxCost, 0); event(s, ctx, 'system', `Simulated day ${day} started; daily spending counters reset.`); }
      const planned = [];
      for (const a of s.agents) {
        if (a.status !== 'active') continue;
        if (a.breaker === 'restricted' || a.breaker === 'frozen') { if (a.breaker === 'restricted') a.window.shift(); event(s, ctx, 'policy', `${a.name}: cycle blocked by ${a.breaker} circuit breaker${a.breaker === 'restricted' ? '; cooling down' : '; reconcile unknown outcomes to recover'}.`); continue; }
        const task = quoteTask({ profile: profileFor(a.strategy), params: a.params, scenario, breaker: a.breaker });
        const spent = s.agents.reduce((n, x) => n + x.spentToday, 0);
        const cap = s.tierTaskCap[a.tier];
        let reason = '';
        if (task.maxCost > cap) reason = `T${a.tier} per-task cap`;
        else if (cashOf(s, a) < task.maxCost) reason = 'insufficient agent balance';
        else if (a.spentToday + task.maxCost > a.dailyLimit) reason = 'agent daily spending limit';
        else if (spent + task.maxCost > s.settings.dailySpendLimit) reason = 'workspace daily spending limit';
        else if (totalCapital(s) - openCommitments(s) - task.maxCost < s.settings.reserveFloor) reason = 'reserve floor';
        if (reason) { event(s, ctx, 'policy', `${a.name}: cycle blocked by ${reason}.`); continue; }
        const intent = { id: id(), idemKey: `${a.id}:${s.sim.tick}`, agentId: a.id, agentName: a.name, agentVersion: a.version, tier: a.tier, tick: s.sim.tick, scenario: scenarioName, adapter: 'sim-market', task, maxCost: task.maxCost, status: 'reserved', attempts: 0, createdAt: now(), updatedAt: now() };
        post(s, ctx, { kind: 'reserve', agentId: a.id, ref: intent.id, memo: `Cycle ${s.sim.tick}: reserve worst-case cost before dispatch`, lines: [{ account: ACCOUNTS.reserved(a.id), amount: task.maxCost }, { account: ACCOUNTS.cash(a.id), amount: -task.maxCost }] });
        a.spentToday += task.maxCost;
        s.intents.push(intent); planned.push(intent.id);
      }
      s.lastPlan = { tick: s.sim.tick, scenario: scenarioName, intentIds: planned };
    },
    dispatch(s, ctx, p) {
      const intent = s.intents.find(i => i.id === p.intentId);
      if (!intent) throw new DomainError('Intent not found.', 404);
      if (intent.status !== 'reserved') throw new DomainError(`Intent is ${intent.status}; only reserved intents can be dispatched.`, 409);
      const a = agentOf(s, intent.agentId);
      // Re-check authority immediately before the effect: freeze, pause, breaker, version and grant state.
      const reason = s.frozen.active ? 'workspace frozen' : a.status !== 'active' ? 'agent paused' : (a.breaker === 'frozen' || a.breaker === 'restricted') ? `${a.breaker} breaker` : a.version !== intent.agentVersion ? 'behavior version changed' : a.tier < intent.tier ? 'grant revoked' : '';
      if (reason) return releaseIntent(s, ctx, intent, reason);
      intent.status = 'dispatched'; intent.attempts++; intent.providerRef = `sim:${intent.id}`; intent.updatedAt = now();
    },
    record(s, ctx, p) {
      const intent = s.intents.find(i => i.id === p.intentId);
      if (!intent) throw new DomainError('Intent not found.', 404);
      if (intent.status !== 'dispatched') throw new DomainError(`Intent is ${intent.status}; outcome already recorded.`, 409);
      const result = validResult(intent, p.result, true);
      if (result.outcome === 'unknown') {
        intent.status = 'unknown'; intent.updatedAt = now();
        event(s, ctx, 'reconciliation', `${intent.agentName}: outcome unknown for cycle ${intent.tick}; ${(intent.maxCost / 100).toFixed(2)} USD stays reserved until reconciled.`, { intentId: intent.id });
        return;
      }
      settleIntent(s, ctx, intent, result);
    },
    reconcile(s, ctx, p) {
      const intent = s.intents.find(i => i.id === p.intentId);
      if (!intent) throw new DomainError('Intent not found.', 404);
      if (intent.status !== 'unknown') throw new DomainError(`Intent is ${intent.status}; only unknown outcomes are reconciled.`, 409);
      const result = validResult(intent, p.result, true);
      intent.attempts++;
      if (result.outcome === 'unknown') { intent.updatedAt = now(); event(s, ctx, 'reconciliation', `${intent.agentName}: reconciliation attempt ${intent.attempts} still unresolved; exposure held.`); return; }
      event(s, ctx, 'reconciliation', `${intent.agentName}: unknown outcome reconciled as ${result.outcome} from provider record.`, { intentId: intent.id });
      settleIntent(s, ctx, intent, result);
    },
    closeCycle(s, ctx) {
      for (const a of s.agents) {
        const exposure = unknownExposure(s, a.id);
        const metrics = windowMetrics(a.window, cashOf(s, a), exposure);
        const next = nextBreakerState(a.breaker, metrics, { ...DEFAULT_BREAKER, maxUnknownExposure: s.settings.maxUnknownExposure });
        if (next !== a.breaker) { event(s, ctx, 'policy', `${a.name}: circuit breaker ${a.breaker} → ${next} (margin ${(metrics.margin * 100).toFixed(0)}%, runway ${Number.isFinite(metrics.runwayCycles) ? Math.floor(metrics.runwayCycles) : '∞'} cycles, unknown exposure ${(exposure / 100).toFixed(2)} USD).`); a.breaker = next; }
        if (a.canary && s.sim.tick >= a.canary.untilTick) {
          const margin = a.canary.samples ? (a.canary.revenue - a.canary.cost) / Math.max(a.canary.revenue, 1) : 0;
          const proposal = s.proposals.find(x => x.id === a.canary.proposalId);
          if (a.canary.samples >= 2 && margin < a.canary.baselineMargin - 0.15) {
            const back = a.versions.find(v => v.version === a.canary.baselineVersion)?.params || DEFAULT_PARAMS;
            bumpVersion(s, ctx, a, back, `auto-rollback of v${a.version}`);
            if (proposal) proposal.status = 'rolled_back';
            event(s, ctx, 'governance', `${a.name}: canary regressed (margin ${(margin * 100).toFixed(0)}% vs baseline ${(a.canary.baselineMargin * 100).toFixed(0)}%); rolled back to v${a.canary.baselineVersion} behavior as v${a.version}.`);
          } else {
            if (proposal) proposal.status = 'approved';
            event(s, ctx, 'governance', `${a.name}: canary for v${a.version} completed (${a.canary.samples} settled tasks); version promoted.`);
          }
          a.canary = null;
        }
        if (a.tier > 0) {
          const report = autonomyReport(s, a);
          if (report.decision === 'demote') { const prior = a.tier; a.tier = report.authorizedTier; revokeActiveGrants(s, ctx, a, `evidence gates failed: ${report.reasons.join(' ')}`); event(s, ctx, 'governance', `${a.name}: demoted T${prior} → T${a.tier}.`); }
        }
        if (s.sim.tick % 12 === 0 && a.status === 'active' && !s.proposals.some(x => x.agentId === a.id && (x.status === 'pending' || x.status === 'canary'))) {
          const m = windowMetrics(a.window, cashOf(s, a));
          const change = m.margin < 0.35 ? { costFactor: Number((a.params.costFactor * 0.85).toFixed(3)) } : { priceFactor: Number((a.params.priceFactor * 1.08).toFixed(3)) };
          const title = change.costFactor ? 'Route routine steps to a smaller approved model' : 'Raise list price 8%';
          s.proposals.unshift(proposalRecord({ agent: a, title, description: `Generated from trailing metrics (margin ${(m.margin * 100).toFixed(0)}%). Must pass held-out evaluation before deployment.`, change, risk: change.costFactor ? 'medium' : 'low', source: 'analytics', at: now() }));
          event(s, ctx, 'governance', `${a.name}: improvement candidate "${title}" proposed for evaluation.`);
        }
      }
      for (const c of s.contracts) if (c.status === 'open' && s.sim.tick > c.deadlineTick) settleContract(s, ctx, c, 'expired');
      const closed = s.intents.filter(i => !INTENT_OPEN.has(i.status));
      if (closed.length > TAIL.closedIntents) { const drop = new Set(closed.slice(0, closed.length - TAIL.closedIntents).map(i => i.id)); s.intents = s.intents.filter(i => !drop.has(i.id)); }
    },
    propose(s, ctx, p) {
      const a = agentOf(s, p.agentId);
      const change = {};
      if (p.priceFactor !== undefined) { if (typeof p.priceFactor !== 'number' || p.priceFactor < 0.5 || p.priceFactor > 2) throw new DomainError('Price factor must be between 0.5 and 2.'); change.priceFactor = p.priceFactor; }
      if (p.costFactor !== undefined) { if (typeof p.costFactor !== 'number' || p.costFactor < 0.5 || p.costFactor > 2) throw new DomainError('Cost factor must be between 0.5 and 2.'); change.costFactor = p.costFactor; }
      if (p.qualityDelta !== undefined) { if (typeof p.qualityDelta !== 'number' || Math.abs(p.qualityDelta) > 0.1) throw new DomainError('Quality delta must be between -0.1 and 0.1.'); change.qualityDelta = p.qualityDelta; }
      if (!Object.keys(change).length) throw new DomainError('A proposal must change price, cost or quality.');
      const title = text(p.title, 'Title', 80);
      s.proposals.unshift(proposalRecord({ agent: a, title, description: typeof p.description === 'string' ? p.description.slice(0, 300) : '', change, risk: 'medium', source: 'operator', at: now() }));
      event(s, ctx, 'governance', `${a.name}: operator proposed "${title}".`);
    },
    evaluateProposal(s, ctx, p) {
      const prop = s.proposals.find(x => x.id === p.id); if (!prop) throw new DomainError('Proposal not found.', 404);
      if (prop.status !== 'pending') throw new DomainError('Only pending proposals can be evaluated.', 409);
      const a = agentOf(s, prop.agentId);
      const candidate = { ...a.params, ...prop.change };
      prop.candidateParams = candidate; prop.baseVersion = a.version;
      prop.evaluation = { ...evaluateCandidate({ strategy: a.strategy, baseline: a.params, candidate }), evaluatedAt: now() };
      event(s, ctx, 'governance', `${a.name}: "${prop.title}" ${prop.evaluation.passed ? 'passed' : 'failed'} held-out evaluation (${prop.evaluation.seeds} seeds × ${prop.evaluation.conditions.length} market conditions).`);
    },
    approve(s, ctx, p) {
      const prop = s.proposals.find(x => x.id === p.id); if (!prop) throw new DomainError('Proposal not found.', 404);
      if (prop.status !== 'pending') throw new DomainError('Proposal has already been reviewed.', 409);
      if (!prop.evaluation) throw new DomainError('Evaluate the candidate on held-out benchmarks before approval.', 409);
      if (!prop.evaluation.passed) throw new DomainError('The candidate failed evaluation and cannot be deployed.', 409);
      const a = agentOf(s, prop.agentId);
      if (a.version !== prop.baseVersion) throw new DomainError('The agent changed since evaluation. Re-evaluate the candidate.', 409);
      if (a.canary) throw new DomainError('Another canary is already running for this agent.', 409);
      const baselineMetrics = windowMetrics(a.window, cashOf(s, a));
      const baselineVersion = a.version;
      bumpVersion(s, ctx, a, prop.candidateParams, `proposal:${prop.id}`);
      a.canary = { proposalId: prop.id, baselineVersion, baselineMargin: a.window.length ? baselineMetrics.margin : 0, startTick: s.sim.tick, untilTick: s.sim.tick + 6, revenue: 0, cost: 0, samples: 0 };
      prop.status = 'canary'; prop.reviewedAt = now(); prop.reviewedBy = ctx.actorLabel;
      event(s, ctx, 'governance', `${a.name}: "${prop.title}" approved; v${a.version} deployed as a 6-cycle canary with automatic rollback.`);
    },
    reject(s, ctx, p) {
      const prop = s.proposals.find(x => x.id === p.id); if (!prop) throw new DomainError('Proposal not found.', 404);
      if (prop.status !== 'pending') throw new DomainError('Proposal has already been reviewed.', 409);
      prop.status = 'rejected'; prop.reviewedAt = now(); prop.reviewedBy = ctx.actorLabel;
      event(s, ctx, 'governance', `${prop.agentName}: "${prop.title}" rejected by operator.`);
    },
    rollback(s, ctx, p) {
      const a = agentOf(s, p.agentId);
      if (a.versions.length < 2) throw new DomainError('No earlier version to roll back to.', 409);
      const target = a.versions.at(-2);
      const prop = a.canary && s.proposals.find(x => x.id === a.canary.proposalId);
      if (prop) prop.status = 'rolled_back';
      a.canary = null;
      bumpVersion(s, ctx, a, target.params, `rollback to v${target.version}`);
      event(s, ctx, 'governance', `${a.name}: rolled back to v${target.version} behavior (now v${a.version}).`);
    },
    settings(s, ctx, p) {
      const next = { ...s.settings };
      if (p.reserveFloor !== undefined) next.reserveFloor = money(p.reserveFloor, 'Reserve floor');
      if (p.dailySpendLimit !== undefined) next.dailySpendLimit = money(p.dailySpendLimit, 'Workspace daily limit', 1);
      if (p.autopilotEnabled !== undefined) { if (typeof p.autopilotEnabled !== 'boolean') throw new DomainError('Autopilot flag must be boolean.'); next.autopilotEnabled = p.autopilotEnabled; }
      if (p.autopilotIntervalSec !== undefined) next.autopilotIntervalSec = intIn(p.autopilotIntervalSec, 'Autopilot interval', 5, 3600);
      if (p.maxUnknownExposure !== undefined) next.maxUnknownExposure = money(p.maxUnknownExposure, 'Maximum unknown exposure', 0);
      if (p.cyclesPerDay !== undefined) s.sim.cyclesPerDay = intIn(p.cyclesPerDay, 'Cycles per day', 1, 48);
      if (next.reserveFloor > balanceOf(s.balances, ACCOUNTS.treasury)) throw new DomainError('Reserve floor cannot exceed unallocated treasury balance.');
      s.settings = next;
      event(s, ctx, 'policy', 'Workspace policy updated by owner.', { settings: next });
    },
    freeze(s, ctx, p) {
      if (s.frozen.active) throw new DomainError('Workspace is already frozen.', 409);
      s.frozen = { active: true, reason: typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim().slice(0, 200) : 'Emergency stop', by: ctx.actorLabel, at: now() };
      event(s, ctx, 'policy', `EMERGENCY STOP: workspace frozen by ${ctx.actorLabel} (${s.frozen.reason}). New work blocked; reconciliation continues.`);
    },
    unfreeze(s, ctx, p) {
      if (!s.frozen.active) throw new DomainError('Workspace is not frozen.', 409);
      const reason = text(p.reason, 'Recovery reason', 200);
      s.frozen = { active: false, lastReleasedAt: now(), lastReleasedBy: ctx.actorLabel };
      event(s, ctx, 'policy', `Workspace freeze released by owner ${ctx.actorLabel}: ${reason}.`);
    },
    fund(s, ctx, p) {
      const amount = money(p.amount, 'Amount', 1);
      post(s, ctx, { kind: 'fund', memo: typeof p.memo === 'string' && p.memo.trim() ? p.memo.trim().slice(0, 120) : 'Owner capital injection (financing, not revenue)', lines: [{ account: ACCOUNTS.treasury, amount }, { account: ACCOUNTS.equity, amount: -amount }] });
      event(s, ctx, 'treasury', `Owner injected ${(amount / 100).toFixed(2)} USD of simulated capital. Financing does not count as revenue or autonomy evidence.`);
    },
    allocate(s, ctx, p) {
      const a = agentOf(s, p.agentId); const amount = money(p.amount, 'Amount', 1);
      const treasury = balanceOf(s.balances, ACCOUNTS.treasury);
      if (amount > treasury) throw new DomainError('Insufficient unallocated treasury balance.');
      if (treasury - amount < s.settings.reserveFloor) throw new DomainError('Allocation would breach the treasury reserve floor.');
      post(s, ctx, { kind: 'allocate', agentId: a.id, memo: 'Treasury top-up allocation', lines: [{ account: ACCOUNTS.cash(a.id), amount }, { account: ACCOUNTS.treasury, amount: -amount }] });
      event(s, ctx, 'treasury', `${a.name}: allocated ${(amount / 100).toFixed(2)} USD from treasury.`);
    },
    withdraw(s, ctx, p) {
      const a = agentOf(s, p.agentId); const amount = money(p.amount, 'Amount', 1);
      if (amount > cashOf(s, a)) throw new DomainError('Withdrawal exceeds the agent’s unreserved cash.');
      post(s, ctx, { kind: 'withdraw', agentId: a.id, memo: 'Return of agent capital to treasury', lines: [{ account: ACCOUNTS.treasury, amount }, { account: ACCOUNTS.cash(a.id), amount: -amount }] });
      event(s, ctx, 'treasury', `${a.name}: returned ${(amount / 100).toFixed(2)} USD to treasury.`);
    },
    adjust(s, ctx, p) {
      const a = agentOf(s, p.agentId); const amount = p.amount;
      if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > MAX_MONEY) throw new DomainError('Adjustment must be a nonzero integer number of cents.');
      const memo = text(p.memo, 'Adjustment memo', 160);
      if (cashOf(s, a) + amount < 0) throw new DomainError('Adjustment would make agent cash negative.');
      post(s, ctx, { kind: 'adjustment', agentId: a.id, memo: `Manual adjustment: ${memo}`, lines: [{ account: ACCOUNTS.cash(a.id), amount }, { account: ACCOUNTS.adjustments, amount: -amount }] });
      event(s, ctx, 'treasury', `${a.name}: manual adjustment ${(amount / 100).toFixed(2)} USD (${memo}).`);
    },
    reverse(s, ctx, p) {
      const entry = p.entry;
      if (!entry || typeof entry.id !== 'string') throw new DomainError('Journal entry not found.', 404);
      if (!['adjustment', 'fund'].includes(entry.kind)) throw new DomainError('Only manual adjustments and capital injections can be reversed by an operator; execution postings are corrected through reconciliation.', 409);
      if (s.reversed.includes(entry.id)) throw new DomainError('Entry has already been reversed.', 409);
      const lines = reversalLines(entry);
      const probe = structuredClone(s.balances); applyEntry(probe, { id: 'probe', lines });
      for (const line of lines) if (line.account.startsWith('asset:') && balanceOf(probe, line.account, line.asset) < 0) throw new DomainError('Reversal would make an asset account negative.', 409);
      if (lines.some(l => l.account === ACCOUNTS.treasury) && balanceOf(probe, ACCOUNTS.treasury) < s.settings.reserveFloor) throw new DomainError('Reversal would breach the treasury reserve floor.', 409);
      post(s, ctx, { kind: 'reversal', agentId: entry.agentId, ref: entry.id, memo: `Reversal of #${entry.seq}: ${entry.memo}`, lines });
      s.reversed.push(entry.id);
      event(s, ctx, 'treasury', `Journal entry #${entry.seq} reversed by owner (original retained).`);
    },
    issueGrant(s, ctx, p) {
      const a = agentOf(s, p.agentId);
      const toTier = p.toTier;
      if (toTier !== a.tier + 1) throw new DomainError('Grants promote exactly one tier at a time.', 409);
      const days = p.expiresInDays === undefined ? 30 : intIn(p.expiresInDays, 'Grant duration (days)', 1, 90);
      const expiresAtMs = Date.parse(now()) + days * 86_400_000;
      const report = autonomyReport(s, a, { verified: true, fromTier: a.tier, toTier, agentVersion: a.version, policyVersion: s.policy.version, expiresAtMs });
      if (report.decision !== 'promote') throw new DomainError(`Grant refused: ${report.reasons.join(' ')}`, 409, { report });
      const grant = { id: id(), agentId: a.id, agentName: a.name, fromTier: a.tier, toTier, agentVersion: a.version, policyVersion: s.policy.version, taskCostCap: s.tierTaskCap[toTier], issuedBy: ctx.actorLabel, issuedAt: now(), expiresAt: new Date(expiresAtMs).toISOString(), evidence: report.evidence };
      s.grants.unshift(grant);
      a.tier = toTier;
      event(s, ctx, 'governance', `${a.name}: T${grant.fromTier} → T${toTier} grant issued by ${ctx.actorLabel}, bound to v${a.version}, expires ${grant.expiresAt.slice(0, 10)}.`);
    },
    revokeGrant(s, ctx, p) {
      const g = s.grants.find(x => x.id === p.grantId); if (!g) throw new DomainError('Grant not found.', 404);
      if (g.revokedAt) throw new DomainError('Grant is already inactive.', 409);
      g.revokedAt = now(); g.revokeReason = typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim().slice(0, 160) : 'revoked by owner';
      const a = s.agents.find(x => x.id === g.agentId);
      if (a && a.tier >= g.toTier) a.tier = g.fromTier;
      event(s, ctx, 'governance', `${g.agentName}: T${g.toTier} grant revoked by ${ctx.actorLabel}; tier now T${a ? a.tier : g.fromTier}.`);
    },
    createContract(s, ctx, p) {
      const parent = agentOf(s, p.parentId), child = agentOf(s, p.childId);
      if (parent.id === child.id) throw new DomainError('An agent cannot contract with itself.');
      const amount = money(p.amount, 'Escrow amount', 1);
      const deliverable = text(p.deliverable, 'Deliverable', 160);
      const deadline = p.deadlineCycles === undefined ? 8 : intIn(p.deadlineCycles, 'Deadline (cycles)', 1, 200);
      if (cashOf(s, parent) < amount) throw new DomainError('Parent agent cash cannot cover the escrow.');
      const c = { id: id(), parentId: parent.id, parentName: parent.name, childId: child.id, childName: child.name, amount, deliverable, status: 'open', createdAt: now(), deadlineTick: s.sim.tick + deadline };
      post(s, ctx, { kind: 'escrow', agentId: parent.id, ref: c.id, memo: `Escrow locked for subcontract: ${deliverable}`, lines: [{ account: ACCOUNTS.escrow(c.id), amount }, { account: ACCOUNTS.cash(parent.id), amount: -amount }] });
      s.contracts.unshift(c);
      event(s, ctx, 'contract', `${parent.name} → ${child.name}: subcontract opened with ${(amount / 100).toFixed(2)} USD escrow (operator-initiated simulation of T3 delegation).`);
    },
    acceptContract(s, ctx, p) { const c = contractOf(s, p.id); settleContract(s, ctx, c, 'accepted'); },
    disputeContract(s, ctx, p) { const c = contractOf(s, p.id); settleContract(s, ctx, c, 'disputed'); },
  };

  function contractOf(s, contractId) {
    const c = s.contracts.find(x => x.id === contractId); if (!c) throw new DomainError('Contract not found.', 404);
    if (c.status !== 'open') throw new DomainError(`Contract is already ${c.status}.`, 409);
    return c;
  }
  function settleContract(s, ctx, c, status) {
    const to = status === 'accepted' ? c.childId : c.parentId;
    post(s, ctx, { kind: 'escrow-release', agentId: to, ref: c.id, memo: status === 'accepted' ? `Escrow released to ${c.childName} on accepted delivery (internal transfer, not revenue)` : `Escrow returned to ${c.parentName} (${status})`, lines: [{ account: ACCOUNTS.cash(to), amount: c.amount }, { account: ACCOUNTS.escrow(c.id), amount: -c.amount }] });
    c.status = status; c.closedAt = now();
    event(s, ctx, 'contract', `${c.parentName} → ${c.childName}: contract ${status}; escrow ${status === 'accepted' ? 'released to subcontractor' : 'returned to parent'}.`);
  }

  // ---- public API -----------------------------------------------------------
  function mutate(original, action, payload = {}, actor = { kind: 'user', role: 'owner', id: 'local', label: 'operator' }) {
    const auth = authorizeAction(actor, action);
    if (!auth.ok) throw new DomainError(auth.reason, auth.status);
    if (!actions[action]) throw new DomainError('Unknown action.', 404);
    const s = structuredClone(original);
    const ctx = { journal: [], audit: [], actorLabel: actor.label || actor.id || actor.kind };
    actions[action](s, ctx, payload && typeof payload === 'object' ? payload : {});
    const tb = trialBalance(s.balances);
    if (!tb.balanced) throw new DomainError('Internal invariant failed: ledger out of balance.', 500);
    for (const [account, row] of Object.entries(s.balances)) if (account.startsWith('asset:') && (row.USD || 0) < 0) throw new DomainError(`Internal invariant failed: ${account} negative.`, 500);
    return { state: s, journal: ctx.journal, audit: ctx.audit };
  }

  function present(state) {
    const s = structuredClone(state);
    const agents = s.agents.map(a => {
      const balance = cashOf(s, a), reserved = reservedOf(s, a);
      const total = a.tasksCompleted + a.failedTasks;
      const { window, ...rest } = a;
      return { ...rest, balance, reserved, net: a.revenue - a.refunds - a.costs, successRate: total ? Math.round(a.tasksCompleted / total * 100) : 100, trailing: windowMetrics(window, balance, unknownExposure(s, a.id)), unknownExposure: unknownExposure(s, a.id), autonomy: autonomyReport(s, a) };
    });
    const totalRevenue = agents.reduce((n, a) => n + a.revenue, 0), totalCosts = agents.reduce((n, a) => n + a.costs, 0), totalRefunds = agents.reduce((n, a) => n + a.refunds, 0);
    const totalBalance = totalCapital(s);
    const tb = trialBalance(s.balances);
    const byId = Object.fromEntries(s.agents.map(a => [a.id, a.name]));
    const ledger = s.journalTail.map(e => {
      const agentLine = e.agentId ? e.lines.find(l => l.account === ACCOUNTS.cash(e.agentId)) : null;
      return { id: e.id, seq: e.seq, agentId: e.agentId, agentName: byId[e.agentId] || (e.agentId ? 'Retired agent' : 'Treasury'), type: e.kind, amount: agentLine ? agentLine.amount : (e.lines.find(l => l.account === ACCOUNTS.treasury)?.amount || 0), description: e.memo, createdAt: e.at, lines: e.lines, reversible: ['adjustment', 'fund'].includes(e.kind) && !s.reversed.includes(e.id) };
    });
    const treasuryBalance = balanceOf(s.balances, ACCOUNTS.treasury);
    const escrow = sumPrefix(s.balances, 'asset:escrow:');
    const reserved = agents.reduce((n, a) => n + a.reserved, 0);
    return {
      schemaVersion: s.schemaVersion, mode: s.mode, workspace: s.workspace, tick: s.sim.tick, sim: s.sim, day: s.sim.day,
      treasury: { balance: treasuryBalance, initialBalance: contributed(s), contributedCapital: contributed(s) },
      settings: s.settings, policy: s.policy, tierTaskCap: s.tierTaskCap, frozen: s.frozen,
      agents, intents: s.intents.slice().reverse(), grants: s.grants, proposals: s.proposals, contracts: s.contracts, events: s.events, ledger,
      accounts: Object.entries(s.balances).map(([account, row]) => ({ account, ...row })).sort((x, y) => x.account.localeCompare(y.account)),
      chain: s.chain,
      summary: {
        totalBalance, totalRevenue, totalCosts, totalRefunds, netProfit: totalRevenue - totalRefunds - totalCosts,
        activeAgents: agents.filter(a => a.status === 'active').length, totalAgents: agents.length,
        runwayDays: Math.floor(Math.max(0, totalBalance - reserved - s.settings.reserveFloor) / s.settings.dailySpendLimit),
        reserved, escrow, unknownExposure: unknownExposure(s), openIntents: s.intents.filter(i => INTENT_OPEN.has(i.status)).length,
        spentToday: agents.reduce((n, a) => n + a.spentToday, 0), ledgerBalanced: tb.balanced,
        reconciled: totalBalance === contributed(s) + totalRevenue - totalRefunds - totalCosts,
      },
    };
  }

  function autonomy(state, agentId) { return autonomyReport(state, agentOf(state, agentId)); }

  return { initialize, mutate, present, autonomy, actions: Object.keys(actions) };
}
