// Autonomix workspace engine. Provider-independent domain logic.
// Clock and identifier sources are injected. Every mutation is atomic: it either
// returns a complete next state plus the journal/audit records it produced, or throws.
import { USD, applyEntry, balanceOf, sumPrefix, trialBalance, reversalLines } from './ledger.js';
import { SCENARIOS, DEFAULT_PARAMS, DEFAULT_BREAKER, profileFor, quoteTask, nextBreakerState, windowMetrics } from './market.js';
import { evaluateCandidate } from './evaluation.js';
import { evaluateAutonomy } from './autonomy.js';
import { authorizeAction } from './permissions.js';
import { validateBrief, validateRates, quoteResearch, verifyReport, fingerprint, DEFAULT_RATES, DEFAULT_REVIEW_COSTS, REPORT_TIERS, TEMPLATES, FACT_CHECK, VERDICTS } from './research.js';
import { alertsFor } from './alerts.js';
import { buildMessage, checkMessage, validEmail, MAX_MESSAGES_PER_JOB } from './notify.js';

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
  review: id => `expense:human-review:${id}`,
  customerFunds: jobId => `asset:customer-funds:${jobId}`,
  deposits: jobId => `liability:customer-deposits:${jobId}`,
});

export const DEFAULT_PILOT = Object.freeze({
  enabled: true, agentId: 'agent-atlas', minTier: 1, maxJobCost: 5_000, totalBudget: 50_000, maxOpenJobs: 5,
  maxAttempts: 2, requireReview: true, reviewCosts: DEFAULT_REVIEW_COSTS, minMargin: 25, liveProviderAllowed: false, notifyCustomers: false, rates: DEFAULT_RATES, ratesReviewedAt: null,
});
const TOKEN = /^[A-Za-z0-9_-]{32,128}$/;
const JOB_OPEN = new Set(['quoted', 'funded', 'producing', 'needs_revision', 'in_review', 'delivered']);

const TAIL = { events: 200, journal: 300, closedIntents: 150, jobs: 100, jobReports: 30, outbox: 200, retainers: 50, inquiries: 100 };
const MAX_NEW_INQUIRIES = 25;
const CADENCES = Object.freeze({ weekly: { label: 'Weekly', perMonth: 52 / 12 }, monthly: { label: 'Monthly', perMonth: 1 } });
const MESSAGE_OPEN = new Set(['pending', 'sending', 'unknown']);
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
  // Customer prepayments are held as assets matched by liabilities; they are never the owner's capital.
  function totalCapital(s) { return sumPrefix(s.balances, 'asset:') + sumPrefix(s.balances, 'liability:'); }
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
    ensurePilot(s);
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
    intent.status = 'closed'; intent.outcome = result.outcome; intent.actualCost = actualCost; intent.revenue = revenue; intent.refund = refund; intent.updatedAt = now();
    const net = revenue - refund - actualCost;
    event(s, ctx, 'execution', `${a.name} ${result.outcome === 'succeeded' ? 'completed' : 'had a rejected'} task in cycle ${intent.tick}${intent.scenario === 'normal' ? '' : ` (${intent.scenario})`}: net ${net >= 0 ? '+' : ''}${(net / 100).toFixed(2)} USD.`, { intentId: intent.id });
    recordEvidence(s, ctx, a, { revenue, refund, cost: actualCost, succeeded: result.outcome === 'succeeded' });
  }

  /** Books one settled unit of work into the agent's totals, autonomy evidence, breaker window and loss streak. */
  function recordEvidence(s, ctx, a, { revenue, refund, cost, succeeded, costBooked = false }) {
    if (!costBooked) a.costs += cost;
    a.revenue += revenue; a.refunds += refund;
    if (succeeded) a.tasksCompleted++; else a.failedTasks++;
    const ev = a.evidence;
    ev.settled++; ev.revenue += revenue; ev.refunds += refund; ev.cost += cost; if (refund) ev.refunded++;
    if (ev.lastDay !== s.sim.day) { ev.observedDays++; ev.lastDay = s.sim.day; }
    a.window.push({ revenue, refund, cost });
    if (a.window.length > DEFAULT_BREAKER.window) a.window.shift();
    if (a.canary) { a.canary.revenue += revenue - refund; a.canary.cost += cost; a.canary.samples++; }
    const net = revenue - refund - cost;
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
    if (intent.kind === 'research') { const job = s.jobs.find(j => j.id === intent.jobId); if (job) jobStatus(s, ctx, job, job.attempts > 1 ? 'needs_revision' : 'funded', `Production cancelled before dispatch: ${reason}`); }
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
  // Sign-in and membership changes, written to the audit chain by the identity store. Details are
  // fixed per event type so no secret (password, code, key) can be recorded by mistake.
  const ACCESS_EVENTS = {
    'member-added': d => `${d.target} added as ${d.role}.`,
    'role-changed': d => `${d.target}: role changed from ${d.from} to ${d.to}.`,
    'member-disabled': d => `${d.target} disabled; their sessions were signed out.`,
    'member-enabled': d => `${d.target} enabled.`,
    'password-changed': d => `${d.target} changed their password; all their sessions were signed out.`,
    'password-reset-requested': d => `${d.target}: a password reset link was requested by email.`,
    'password-reset-by-email': d => `${d.target} reset their password from an emailed link; all their sessions were signed out.`,
    'password-reset': d => `${d.target}: password reset by an owner; a temporary password was issued and their sessions were signed out.`,
    'two-factor-on': d => `${d.target} turned on two-factor sign-in.`,
    'two-factor-off': d => `${d.target} turned off two-factor sign-in.`,
    'two-factor-reset': d => `${d.target}: two-factor sign-in removed by an owner (lost authenticator); their sessions were signed out.`,
    'recovery-codes-created': d => `${d.target} created a new set of ${d.count} recovery codes; earlier codes stopped working.`,
    'recovery-code-used': d => `${d.target} signed in with a recovery code; ${d.remaining} left.`,
    'sessions-revoked': d => `${d.target} signed out ${d.count} other session${d.count === 1 ? '' : 's'}.`,
    'api-key-created': d => `API key "${d.name}" (${d.role}) created.`,
    'api-key-revoked': d => `API key "${d.name}" revoked.`,
  };
  const ACCESS_FIELDS = ['target', 'role', 'from', 'to', 'count', 'remaining', 'name'];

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
      intent.status = 'dispatched'; intent.attempts++; intent.providerRef = intent.kind === 'research' ? `${intent.adapter}:${intent.id}` : `sim:${intent.id}`; intent.updatedAt = now();
    },
    record(s, ctx, p) {
      const intent = s.intents.find(i => i.id === p.intentId);
      if (!intent) throw new DomainError('Intent not found.', 404);
      if (intent.status !== 'dispatched') throw new DomainError(`Intent is ${intent.status}; outcome already recorded.`, 409);
      if (intent.kind === 'research') return recordResearch(s, ctx, intent, p.result, 'record');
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
      if (intent.kind === 'research') { intent.attempts++; return recordResearch(s, ctx, intent, p.result, 'reconcile'); }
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

    // ---- research-report pilot ------------------------------------------------
    pilotSettings(s, ctx, p) {
      const next = { ...s.pilot };
      const bool = (k, label) => { if (p[k] !== undefined) { if (typeof p[k] !== 'boolean') throw new DomainError(`${label} must be true or false.`); next[k] = p[k]; } };
      bool('enabled', 'Pilot enabled'); bool('requireReview', 'Human review'); bool('liveProviderAllowed', 'Live provider permission'); bool('notifyCustomers', 'Customer emails'); bool('publicOrders', 'Public order page');
      if (p.agentId !== undefined) next.agentId = agentOf(s, p.agentId).id;
      if (p.minTier !== undefined) next.minTier = intIn(p.minTier, 'Minimum tier', 0, 3);
      if (p.maxJobCost !== undefined) next.maxJobCost = money(p.maxJobCost, 'Per-job cost cap', 1);
      if (p.totalBudget !== undefined) next.totalBudget = money(p.totalBudget, 'Pilot budget', 1);
      if (p.maxOpenJobs !== undefined) next.maxOpenJobs = intIn(p.maxOpenJobs, 'Open job limit', 1, 50);
      if (p.maxAttempts !== undefined) next.maxAttempts = intIn(p.maxAttempts, 'Production attempts', 1, 3);
      // A single reviewCost (the 1.1 setting) applies to every tier; reviewCosts sets tiers individually.
      if (p.reviewCost !== undefined) { const v = money(p.reviewCost, 'Human review cost', 0); next.reviewCosts = Object.fromEntries(Object.keys(REPORT_TIERS).map(k => [k, v])); }
      if (p.reviewCosts !== undefined) {
        if (!p.reviewCosts || typeof p.reviewCosts !== 'object') throw new DomainError('Review costs must be an object keyed by tier.');
        next.reviewCosts = { ...next.reviewCosts };
        for (const [k, v] of Object.entries(p.reviewCosts)) { if (!Object.hasOwn(REPORT_TIERS, k)) throw new DomainError(`Unknown tier ${k}.`); next.reviewCosts[k] = money(v, `${REPORT_TIERS[k].label} review cost`, 0); }
      }
      if (p.minMargin !== undefined) next.minMargin = intIn(p.minMargin, 'Minimum worst-case margin (%)', 0, 90);
      if (p.rates !== undefined) { try { next.rates = validateRates({ ...next.rates, ...p.rates }); } catch (e) { throw new DomainError(e.message); } next.ratesReviewedAt = now(); }
      if (next.totalBudget < pilotCommitted(s)) throw new DomainError('Pilot budget cannot be set below what is already committed.', 409);
      if (p.enabled === true) { delete next.pausedReason; delete next.pausedAt; }
      s.pilot = next;
      event(s, ctx, 'policy', `Research pilot policy updated by owner${p.liveProviderAllowed === true ? ' (live provider permitted)' : p.liveProviderAllowed === false ? ' (live provider disabled)' : ''}.`, { pilot: { ...next, rates: undefined } });
    },
    createJob(s, ctx, p) { makeJob(s, ctx, p); },
    fundJob(s, ctx, p) {
      const job = jobOf(s, p.jobId, ['quoted']);
      const paymentRef = text(p.paymentRef, 'Payment reference', 80);
      const amount = p.amount === undefined ? job.quote.price : money(p.amount, 'Payment amount', 1);
      holdPayment(s, ctx, job, { paymentRef, amount, source: 'recorded by operator' });
    },
    /** A payment provider confirmed a payment (signed webhook). Idempotent per provider payment id. */
    paymentReceived(s, ctx, p) {
      const job = jobOf(s, p.jobId);
      const paymentRef = text(p.paymentRef, 'Provider payment id', 120);
      const provider = text(p.provider, 'Payment provider', 40);
      if (job.paymentRef === paymentRef) return; // provider retried a delivery we already booked
      if (job.status !== 'quoted') throw new DomainError(`Job #${job.number} is ${job.status.replace('_', ' ')}; payment ${paymentRef} needs a manual refund.`, 409);
      holdPayment(s, ctx, job, { paymentRef, amount: money(p.amount, 'Payment amount', 1), source: `confirmed by ${provider}` });
    },
    startJob(s, ctx, p) {
      const job = jobOf(s, p.jobId, ['funded', 'needs_revision']);
      const adapter = p.adapter === undefined ? 'sim-writer' : text(p.adapter, 'Adapter', 40);
      const live = p.live === true;
      if (live && !s.pilot.liveProviderAllowed) throw new DomainError('The owner has not permitted the live provider for this workspace.', 403);
      const a = agentOf(s, job.agentId);
      const committed = pilotCommitted(s);
      let reason = '';
      if (!s.pilot.enabled) reason = 'the research pilot is paused';
      else if (s.frozen.active) reason = 'the workspace is frozen';
      else if (a.status !== 'active') reason = `${a.name} is paused`;
      else if (a.breaker === 'restricted' || a.breaker === 'frozen') reason = `${a.name}'s ${a.breaker} circuit breaker`;
      else if (a.tier < s.pilot.minTier) reason = `${a.name} is T${a.tier}; the pilot requires T${s.pilot.minTier} or higher`;
      else if (job.attempts >= s.pilot.maxAttempts) reason = 'the job has used all production attempts';
      else if (job.quote.maxCost > s.tierTaskCap[a.tier]) reason = `the T${a.tier} per-task cap`;
      else if (job.quote.maxCost > s.pilot.maxJobCost) reason = 'the pilot per-job cost cap';
      else if (committed + job.quote.maxCost > s.pilot.totalBudget) reason = 'the remaining pilot budget';
      else if (cashOf(s, a) < job.quote.maxCost) reason = `${a.name}'s available cash`;
      else if (a.spentToday + job.quote.maxCost > a.dailyLimit) reason = `${a.name}'s daily spending limit`;
      else if (s.agents.reduce((n, x) => n + x.spentToday, 0) + job.quote.maxCost > s.settings.dailySpendLimit) reason = 'the workspace daily spending limit';
      else if (totalCapital(s) - openCommitments(s) - job.quote.maxCost < s.settings.reserveFloor) reason = 'the reserve floor';
      if (reason) throw new DomainError(`Production blocked by ${reason}.`, 409);
      job.attempts++;
      const intent = { id: id(), kind: 'research', jobId: job.id, idemKey: `${job.id}:${job.attempts}`, agentId: a.id, agentName: a.name, agentVersion: a.version, tier: a.tier, tick: s.sim.tick, scenario: 'research', adapter, live,
        task: { brief: job.brief, expectedCost: job.quote.expectedCost, maxCost: job.quote.maxCost, rates: s.pilot.rates, attempt: job.attempts, revisionNote: job.revisionNote || '' },
        maxCost: job.quote.maxCost, status: 'reserved', attempts: 0, createdAt: now(), updatedAt: now() };
      post(s, ctx, { kind: 'reserve', agentId: a.id, ref: intent.id, memo: `Job #${job.number}: reserve worst-case research cost before production (attempt ${job.attempts})`, lines: [{ account: ACCOUNTS.reserved(a.id), amount: intent.maxCost }, { account: ACCOUNTS.cash(a.id), amount: -intent.maxCost }] });
      a.spentToday += intent.maxCost;
      s.intents.push(intent); job.intentIds.push(intent.id);
      s.lastJobIntent = intent.id;
      jobStatus(s, ctx, job, 'producing', `Attempt ${job.attempts} reserved ${(intent.maxCost / 100).toFixed(2)} USD via ${adapter}${live ? ' (live provider)' : ''}`);
    },
    approveDelivery(s, ctx, p) {
      const job = jobOf(s, p.jobId, ['in_review']);
      chargeReview(s, ctx, job);
      job.reviewedBy = ctx.actorLabel; job.reviewedAt = now();
      job.delivery = { at: now(), via: job.portal ? 'customer link' : 'operator' };
      jobStatus(s, ctx, job, 'delivered', job.portal ? `Human review approved by ${ctx.actorLabel}; report published on ${job.customer}'s customer link` : `Human review approved by ${ctx.actorLabel}; report sent to ${job.customer}`);
      notify(s, ctx, job, 'delivered');
    },
    returnForRevision(s, ctx, p) {
      const job = jobOf(s, p.jobId, ['in_review']);
      const note = text(p.note, 'Revision note', 300);
      chargeReview(s, ctx, job);
      job.revisionNote = note;
      if (job.attempts >= s.pilot.maxAttempts) return failJob(s, ctx, job, `Reviewer rejected the final attempt: ${note}`);
      jobStatus(s, ctx, job, 'needs_revision', `Returned for revision by ${ctx.actorLabel}: ${note}`);
    },
    customerAccept(s, ctx, p) {
      const job = jobOf(s, p.jobId, ['delivered']);
      recognizeRevenue(s, ctx, job);
      const a = agentOf(s, job.agentId);
      recordEvidence(s, ctx, a, { revenue: job.revenue, refund: 0, cost: job.cost, succeeded: true, costBooked: true });
      jobStatus(s, ctx, job, 'completed', `Customer accepted; ${(job.revenue / 100).toFixed(2)} USD recognised as revenue, job margin ${(((job.revenue - job.cost) / job.revenue) * 100).toFixed(0)}%`);
      notify(s, ctx, job, 'completed');
    },
    customerDispute(s, ctx, p) {
      const job = jobOf(s, p.jobId, ['delivered']);
      const reason = text(p.reason, 'Dispute reason', 300);
      recognizeRevenue(s, ctx, job);
      const a = agentOf(s, job.agentId);
      post(s, ctx, { kind: 'refund', agentId: a.id, ref: job.id, memo: `Job #${job.number}: full refund after customer dispute`, lines: [{ account: ACCOUNTS.refunds(a.id), amount: job.revenue }, { account: ACCOUNTS.cash(a.id), amount: -job.revenue }] });
      job.refund = job.revenue; job.disputeReason = reason;
      recordEvidence(s, ctx, a, { revenue: job.revenue, refund: job.refund, cost: job.cost, succeeded: false, costBooked: true });
      jobStatus(s, ctx, job, 'refunded', `Customer disputed (${reason}); refunded in full; ${(job.cost / 100).toFixed(2)} USD research cost absorbed`);
      notify(s, ctx, job, 'refunded');
    },
    cancelJob(s, ctx, p) {
      const job = jobOf(s, p.jobId, ['quoted', 'funded', 'needs_revision']);
      const reason = text(p.reason, 'Cancellation reason', 200);
      if (job.status !== 'quoted') returnDeposit(s, ctx, job, 'cancelled');
      if (job.cost) recordEvidence(s, ctx, agentOf(s, job.agentId), { revenue: 0, refund: 0, cost: job.cost, succeeded: false, costBooked: true });
      jobStatus(s, ctx, job, 'cancelled', reason);
      notify(s, ctx, job, 'cancelled');
    },
    // ---- retainers: recurring jobs for one customer ------------------------------
    createRetainer(s, ctx, p) {
      if (!s.pilot.enabled) throw new DomainError('The research pilot is paused.', 423);
      const customer = text(p.customer, 'Customer', 80);
      const customerEmail = emailOf(p.customerEmail);
      let brief;
      try { brief = validateBrief(p.brief || {}); } catch (e) { throw new DomainError(e.message); }
      if (!Object.hasOwn(CADENCES, p.cadence)) throw new DomainError('Cadence must be weekly or monthly.');
      const issues = intIn(p.issues, 'Number of issues', 1, 24);
      const discount = p.discount === undefined ? 0 : intIn(p.discount, 'Retainer discount (%)', 0, 20);
      const quote = guardedQuote(s, brief, discount);
      const firstAt = p.firstAt === undefined ? now() : p.firstAt;
      if (typeof firstAt !== 'string' || Number.isNaN(Date.parse(firstAt))) throw new DomainError('First issue date is not a valid date.');
      if (s.retainers.filter(r => r.status === 'active' || r.status === 'paused').length >= TAIL.retainers) throw new DomainError(`At most ${TAIL.retainers} retainers can be open at once.`, 409);
      s.retainerSeq = (s.retainerSeq || 0) + 1;
      const r = { id: id(), number: s.retainerSeq, customer, customerEmail, brief, cadence: p.cadence, issues, issued: 0, discount, pricePerIssue: quote.price, status: 'active', nextAt: new Date(Date.parse(firstAt)).toISOString(), jobIds: [], lastError: null, createdAt: now(), updatedAt: now() };
      s.retainers.unshift(r);
      event(s, ctx, 'pilot', `Retainer R${r.number} (${customer}): ${CADENCES[r.cadence].label.toLowerCase()} ${TEMPLATES[brief.template].label.toLowerCase()}, ${issues} issue${issues > 1 ? 's' : ''} at ${(quote.price / 100).toFixed(2)} USD each${discount ? ` (${discount}% retainer discount)` : ''}. Each issue is quoted and paid separately.`, { retainerId: r.id });
    },
    pauseRetainer(s, ctx, p) { const r = retainerOf(s, p.retainerId, ['active']); r.status = 'paused'; r.updatedAt = now(); event(s, ctx, 'pilot', `Retainer R${r.number} (${r.customer}) paused by ${ctx.actorLabel}.`, { retainerId: r.id }); },
    resumeRetainer(s, ctx, p) {
      const r = retainerOf(s, p.retainerId, ['paused']);
      r.status = 'active'; r.updatedAt = now();
      if (Date.parse(r.nextAt) < Date.parse(now())) r.nextAt = now(); // issue on the next run, never back-fill missed issues
      event(s, ctx, 'pilot', `Retainer R${r.number} (${r.customer}) resumed by ${ctx.actorLabel}; next issue ${r.nextAt.slice(0, 10)}.`, { retainerId: r.id });
    },
    cancelRetainer(s, ctx, p) {
      const r = retainerOf(s, p.retainerId, ['active', 'paused']);
      r.status = 'cancelled'; r.updatedAt = now();
      event(s, ctx, 'pilot', `Retainer R${r.number} (${r.customer}) cancelled by ${ctx.actorLabel} after ${r.issued} of ${r.issues} issues; open jobs continue.`, { retainerId: r.id });
    },
    /** Issues every due retainer job. Tokens for customer links come from the server. Never back-fills missed periods. */
    issueRetainers(s, ctx, p) {
      const tokens = Array.isArray(p.portalTokens) ? p.portalTokens.filter(t => typeof t === 'string' && TOKEN.test(t)) : [];
      const at = Date.parse(now());
      for (const r of s.retainers) {
        if (r.status !== 'active' || Date.parse(r.nextAt) > at) continue;
        try {
          const job = makeJob(s, ctx, { customer: r.customer, customerEmail: r.customerEmail ?? undefined, brief: r.brief, portalToken: tokens.shift() }, { discount: r.discount, retainer: { id: r.id, number: r.number, issue: r.issued + 1, of: r.issues } });
          r.issued++; r.jobIds.push(job.id); r.lastError = null; r.lastIssuedAt = now(); r.updatedAt = now();
          let next = Date.parse(r.nextAt);
          do { next = advance(next, r.cadence); } while (next <= at);
          r.nextAt = new Date(next).toISOString();
          if (r.issued >= r.issues) { r.status = 'completed'; event(s, ctx, 'pilot', `Retainer R${r.number} (${r.customer}) issued its last job.`, { retainerId: r.id }); }
        } catch (error) {
          if (!(error instanceof DomainError)) throw error;
          if (r.lastError !== error.message) { r.lastError = error.message; r.updatedAt = now(); event(s, ctx, 'pilot', `Retainer R${r.number} (${r.customer}): issue ${r.issued + 1} is due but was not created: ${error.message}`, { retainerId: r.id }); }
        }
      }
    },

    // ---- customer messages: queued by job events, sent by a mail adapter ------------
    /** Marks a queued message as being sent. Authorization is re-checked here, immediately before the external effect. */
    sendMessage(s, ctx, p) {
      const m = messageOf(s, p.messageId, ['pending']);
      const job = s.jobs.find(j => j.id === m.jobId);
      const block = !s.pilot.notifyCustomers ? 'customer emails are turned off' : !job ? 'the job no longer exists' : m.to !== job.customerEmail ? 'the recipient no longer matches the job' : null;
      if (block) { m.status = 'blocked'; m.lastError = `Not sent: ${block}`; m.updatedAt = now(); return event(s, ctx, 'policy', `Message to ${m.to} for job #${m.jobNumber} blocked: ${block}.`, { messageId: m.id }); }
      m.status = 'sending'; m.attempts++; m.updatedAt = now();
    },
    recordMessage(s, ctx, p) {
      const m = messageOf(s, p.messageId, ['sending']);
      const r = p.result || {};
      if (!['sent', 'failed', 'unknown'].includes(r.outcome)) throw new DomainError('Message outcome must be sent, failed or unknown.');
      m.updatedAt = now(); m.adapter = typeof r.adapter === 'string' ? r.adapter.slice(0, 40) : m.adapter; m.simulated = r.simulated === true;
      if (r.outcome === 'sent') { m.status = 'sent'; m.sentAt = now(); m.providerId = typeof r.providerId === 'string' ? r.providerId.slice(0, 120) : null; return; }
      m.lastError = typeof r.error === 'string' ? r.error.slice(0, 200) : r.outcome === 'unknown' ? 'The mail provider did not confirm the outcome.' : 'The mail provider refused the message.';
      if (r.outcome === 'unknown') { m.status = 'unknown'; return event(s, ctx, 'reconciliation', `Message to ${m.to} for job #${m.jobNumber}: outcome unknown; not resent automatically. Check the mail provider, then confirm or resend.`, { messageId: m.id }); }
      m.status = m.attempts < 3 ? 'pending' : 'failed';
      if (m.status === 'failed') event(s, ctx, 'pilot', `Message to ${m.to} for job #${m.jobNumber} failed after ${m.attempts} attempts: ${m.lastError}`, { messageId: m.id });
    },
    resolveMessage(s, ctx, p) {
      const m = messageOf(s, p.messageId, ['unknown', 'failed', 'blocked']);
      const choices = m.status === 'unknown' ? ['sent', 'resend', 'drop'] : ['resend', 'drop'];
      if (!choices.includes(p.outcome)) throw new DomainError(`For a ${m.status} message choose: ${choices.join(', ')}.`);
      m.status = p.outcome === 'sent' ? 'sent' : p.outcome === 'resend' ? 'pending' : 'dropped';
      if (p.outcome === 'resend') m.attempts = 0;
      if (p.outcome === 'sent') m.sentAt = now();
      m.resolvedBy = ctx.actorLabel; m.updatedAt = now();
      event(s, ctx, 'reconciliation', `Message to ${m.to} for job #${m.jobNumber}: ${p.outcome === 'sent' ? 'confirmed as sent' : p.outcome === 'resend' ? 'queued to send again' : 'dropped'} by ${ctx.actorLabel}.`, { messageId: m.id });
    },

    // ---- public order page: requests from prospective customers --------------------
    /** Owner sets (or removes, with token null) the secret that forms the public order link. */
    setOrderLink(s, ctx, p) {
      if (p.token === null) { s.orderLink = null; event(s, ctx, 'policy', `Public order link removed by ${ctx.actorLabel}.`); return; }
      if (typeof p.token !== 'string' || !TOKEN.test(p.token)) throw new DomainError('Order link token is malformed.');
      const rotated = Boolean(s.orderLink);
      s.orderLink = { token: p.token, createdAt: now() };
      event(s, ctx, 'policy', `Public order link ${rotated ? 'replaced; the old link no longer works' : 'created'} by ${ctx.actorLabel}.`);
    },
    /** A prospective customer asks for a quote. Nothing is priced, charged or emailed until an operator quotes it. */
    submitInquiry(s, ctx, p) {
      if (!s.pilot.publicOrders || !s.orderLink || !s.pilot.enabled) throw new DomainError('This order page is not taking requests right now.', 423);
      const customer = text(p.customer, 'Name or company', 80);
      const email = emailOf(p.email);
      if (!email) throw new DomainError('An email address is required so we can send your quote.');
      let brief;
      try { brief = validateBrief({ question: p.question, tier: p.tier, template: p.template, factCheck: p.factCheck, scope: p.scope === '' ? undefined : p.scope }); } catch (e) { throw new DomainError(e.message); }
      const waiting = s.inquiries.filter(q => q.status === 'new');
      if (waiting.length >= MAX_NEW_INQUIRIES) throw new DomainError('We are not taking more requests right now. Please try again later.', 429);
      if (waiting.some(q => q.email.toLowerCase() === email.toLowerCase() && q.brief.question === brief.question)) throw new DomainError('We already have this request and will reply by email.', 409);
      s.inquirySeq = (s.inquirySeq || 0) + 1;
      const inquiry = { id: id(), number: s.inquirySeq, customer, email, brief, status: 'new', jobId: null, declineReason: null, createdAt: now(), updatedAt: now() };
      s.inquiries.unshift(inquiry);
      if (s.inquiries.length > TAIL.inquiries) { const keep = s.inquiries.filter(q => q.status === 'new'); const rest = s.inquiries.filter(q => q.status !== 'new').slice(0, Math.max(0, TAIL.inquiries - keep.length)); const ids = new Set([...keep, ...rest].map(q => q.id)); s.inquiries = s.inquiries.filter(q => ids.has(q.id)); }
      event(s, ctx, 'pilot', `Order request Q${inquiry.number} from ${customer}: ${REPORT_TIERS[brief.tier].label}${brief.factCheck ? ' (verified)' : ''}, ${TEMPLATES[brief.template].label}.`, { inquiryId: inquiry.id });
      s.lastInquiry = inquiry.id;
    },
    quoteInquiry(s, ctx, p) {
      const q = inquiryOf(s, p.inquiryId);
      const job = makeJob(s, ctx, { customer: q.customer, customerEmail: q.email, brief: q.brief, portalToken: p.portalToken }, { inquiry: q.number });
      q.status = 'quoted'; q.jobId = job.id; q.updatedAt = now();
      s.lastJob = job.id;
    },
    declineInquiry(s, ctx, p) {
      const q = inquiryOf(s, p.inquiryId);
      q.status = 'declined'; q.declineReason = text(p.reason, 'Reason', 200); q.updatedAt = now();
      event(s, ctx, 'pilot', `Order request Q${q.number} (${q.customer}) declined by ${ctx.actorLabel}: ${q.declineReason}.`, { inquiryId: q.id });
    },
    recordAccess(s, ctx, p) {
      const describe = ACCESS_EVENTS[p.event];
      if (!describe) throw new DomainError('Unknown access event.');
      const data = { event: p.event };
      for (const f of ACCESS_FIELDS) if (p[f] !== undefined) {
        if (typeof p[f] === 'number') data[f] = intIn(p[f], f, 0, 1000);
        else data[f] = text(p[f], f, 200);
      }
      event(s, ctx, 'security', describe(data), data);
    },
    resolveUnknown(s, ctx, p) {
      const intent = s.intents.find(i => i.id === p.intentId);
      if (!intent) throw new DomainError('Intent not found.', 404);
      if (intent.status !== 'unknown') throw new DomainError(`Intent is ${intent.status}; only unknown outcomes can be resolved.`, 409);
      const evidence = text(p.evidence, 'Provider evidence reference', 200);
      if (!['succeeded', 'rejected'].includes(p.outcome)) throw new DomainError('Outcome must be succeeded or rejected.');
      if (!Number.isSafeInteger(p.actualCost) || p.actualCost < 0) throw new DomainError('Actual cost must be a nonnegative integer number of cents.');
      intent.attempts++; intent.resolvedBy = ctx.actorLabel; intent.resolutionEvidence = evidence;
      event(s, ctx, 'reconciliation', `${intent.agentName}: unknown outcome resolved manually by ${ctx.actorLabel} from provider evidence "${evidence}".`, { intentId: intent.id });
      if (intent.kind === 'research') return recordResearch(s, ctx, intent, { outcome: 'rejected', actualCost: p.actualCost, note: `Resolved manually as ${p.outcome}; no deliverable was recovered` }, 'manual');
      if (p.actualCost > intent.maxCost) throw new DomainError('Actual cost must be within the reserved maximum.');
      settleIntent(s, ctx, intent, { outcome: p.outcome, actualCost: p.actualCost, revenue: 0, refund: 0 });
    },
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


  // ---- research job helpers ---------------------------------------------------
  function emailOf(value) {
    if (value === undefined || value === null || value === '') return null;
    const v = text(value, 'Customer email', 190);
    if (!validEmail(v)) throw new DomainError('Customer email is not a valid address.');
    return v;
  }
  /** Quotes a brief for the pilot agent and applies the per-job cap and the margin floor. */
  function guardedQuote(s, brief, discount = 0) {
    const a = agentOf(s, s.pilot.agentId);
    const quote = quoteResearch(brief, s.pilot.rates, { priceFactor: (a.params.priceFactor || 1) * (1 - discount / 100), reviewCost: reviewCostFor(s, brief.tier) });
    if (quote.maxCost > s.pilot.maxJobCost) throw new DomainError(`Worst-case cost ${(quote.maxCost / 100).toFixed(2)} USD exceeds the pilot per-job cap of ${(s.pilot.maxJobCost / 100).toFixed(2)} USD.`, 409);
    // Margin guard: a quote is refused when one production attempt at its worst case plus one review would leave too little.
    if (Math.floor(quote.worstCaseMargin * 100) < s.pilot.minMargin) throw new DomainError(`Worst-case margin ${Math.floor(quote.worstCaseMargin * 100)}% is below the pilot minimum of ${s.pilot.minMargin}%. Raise the price, lower the review cost or tighten the rate sheet.`, 409);
    return quote;
  }
  /** Creates a quoted job. Every check runs before anything changes, so a refusal leaves no trace. */
  function makeJob(s, ctx, p, { discount = 0, retainer = null, inquiry = null } = {}) {
    if (!s.pilot.enabled) throw new DomainError('The research pilot is paused.', 423);
    const customer = text(p.customer, 'Customer', 80);
    let brief;
    try { brief = validateBrief(p.brief || {}); } catch (e) { throw new DomainError(e.message); }
    const open = s.jobs.filter(j => JOB_OPEN.has(j.status)).length;
    if (open >= s.pilot.maxOpenJobs) throw new DomainError(`The pilot allows at most ${s.pilot.maxOpenJobs} open jobs.`, 409);
    const a = agentOf(s, s.pilot.agentId);
    const quote = guardedQuote(s, brief, discount);
    const customerEmail = emailOf(p.customerEmail);
    // The customer link token is generated by the server (a secret) and only stored here.
    if (p.portalToken !== undefined && (typeof p.portalToken !== 'string' || !TOKEN.test(p.portalToken))) throw new DomainError('Customer link token is malformed.');
    s.jobSeq = (s.jobSeq || 0) + 1;
    const job = { id: id(), number: s.jobSeq, customer, customerEmail, brief, quote, status: 'quoted', agentId: a.id, agentName: a.name, attempts: 0, cost: 0, revenue: 0, refund: 0, intentIds: [], report: null, history: [], createdAt: now(), updatedAt: now(),
      portal: p.portalToken ? { token: p.portalToken, createdAt: now() } : null, payment: { status: 'awaiting' }, ...(retainer ? { retainer } : {}), ...(inquiry ? { inquiry } : {}) };
    s.jobs.unshift(job);
    const closedJobs = s.jobs.filter(j => !JOB_OPEN.has(j.status));
    for (const old of closedJobs.slice(TAIL.jobReports)) if (old.report?.markdown) old.report = { ...old.report, markdown: null, archived: true };
    const excess = s.jobs.length - TAIL.jobs;
    if (excess > 0) { const drop = new Set(closedJobs.slice(-excess).map(j => j.id)); s.jobs = s.jobs.filter(j => !drop.has(j.id)); }
    jobStatus(s, ctx, job, 'quoted', `Quoted ${(quote.price / 100).toFixed(2)} USD${brief.factCheck ? ' (verified: claim-level fact check)' : ''}${inquiry ? ` from order request Q${inquiry}` : ''}${discount ? ` after a ${discount}% retainer discount` : ''}; worst-case cost ${(quote.maxCost / 100).toFixed(2)} USD${retainer ? `; retainer R${retainer.number} issue ${retainer.issue} of ${retainer.of}` : ''}`);
    notify(s, ctx, job, 'quote');
    return job;
  }
  /** Calendar step for a retainer, in UTC. A monthly step keeps the day of month where the month allows it. */
  function advance(ms, cadence) {
    const d = new Date(ms);
    if (cadence === 'weekly') return ms + 7 * 86_400_000;
    const day = d.getUTCDate();
    const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
    const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(day, lastDay));
    return target.getTime();
  }
  function retainerOf(s, retainerId, allowed) {
    const r = s.retainers.find(x => x.id === retainerId);
    if (!r) throw new DomainError('Retainer not found.', 404);
    if (!allowed.includes(r.status)) throw new DomainError(`Retainer R${r.number} is ${r.status}; this step needs it to be ${allowed.join(' or ')}.`, 409);
    return r;
  }
  function inquiryOf(s, inquiryId) {
    const q = s.inquiries.find(x => x.id === inquiryId);
    if (!q) throw new DomainError('Order request not found.', 404);
    if (q.status !== 'new') throw new DomainError(`Order request Q${q.number} is already ${q.status}.`, 409);
    return q;
  }
  function messageOf(s, messageId, allowed) {
    const m = s.outbox.find(x => x.id === messageId);
    if (!m) throw new DomainError('Message not found.', 404);
    if (!allowed.includes(m.status)) throw new DomainError(`Message is ${m.status}; this step needs it to be ${allowed.join(' or ')}.`, 409);
    return m;
  }
  /** Queues a customer message built from the job's own facts, after the truthfulness check. */
  function notify(s, ctx, job, kind) {
    if (!s.pilot.notifyCustomers || !job.customerEmail) return;
    if (s.outbox.filter(m => m.jobId === job.id).length >= MAX_MESSAGES_PER_JOB) return event(s, ctx, 'policy', `Job #${job.number}: message limit reached; "${kind}" not queued.`, { jobId: job.id });
    const msg = buildMessage(kind, job, { workspace: s.workspace.name, simulated: s.mode === 'simulation' });
    const problems = checkMessage(msg, job);
    const record = { id: id(), jobId: job.id, jobNumber: job.number, to: job.customerEmail, kind, subject: msg.subject, body: msg.body.join('\n'), withLink: Boolean(job.portal), status: problems.length ? 'blocked' : 'pending', attempts: 0, lastError: problems.length ? `Truthfulness check: ${problems.join('; ')}` : null, createdAt: now(), updatedAt: now() };
    s.outbox.unshift(record);
    if (problems.length) event(s, ctx, 'policy', `Job #${job.number}: "${kind}" message blocked by the truthfulness check (${problems.join('; ')}).`, { jobId: job.id });
    if (s.outbox.length > TAIL.outbox) { const keep = s.outbox.filter(m => MESSAGE_OPEN.has(m.status)); const closed = s.outbox.filter(m => !MESSAGE_OPEN.has(m.status)).slice(0, Math.max(0, TAIL.outbox - keep.length)); const ids = new Set([...keep, ...closed].map(m => m.id)); s.outbox = s.outbox.filter(m => ids.has(m.id)); }
  }
  /** Unit economics of closed jobs, grouped by a key. Computed from the ledger-backed job figures only. */
  function economics(jobs, keyOf, labelOf) {
    const groups = new Map();
    for (const j of jobs) {
      if (!['completed', 'refunded', 'failed', 'cancelled'].includes(j.status)) continue;
      const k = keyOf(j);
      const g = groups.get(k) || { key: k, label: labelOf(k), closed: 0, completed: 0, refunded: 0, failed: 0, revenue: 0, cost: 0, attempts: 0, turnaroundMs: 0, delivered: 0 };
      g.closed++; g[j.status === 'cancelled' ? 'failed' : j.status]++;
      g.revenue += j.revenue - j.refund; g.cost += j.cost; g.attempts += j.attempts;
      if (j.delivery?.at) { g.turnaroundMs += Date.parse(j.delivery.at) - Date.parse(j.createdAt); g.delivered++; }
      groups.set(k, g);
    }
    return [...groups.values()].map(({ turnaroundMs, delivered, attempts, ...g }) => ({ ...g, net: g.revenue - g.cost, margin: g.revenue ? (g.revenue - g.cost) / g.revenue : null,
      refundRate: g.completed + g.refunded ? g.refunded / (g.completed + g.refunded) : null, avgAttempts: g.closed ? attempts / g.closed : 0, avgHoursToDeliver: delivered ? turnaroundMs / delivered / 3_600_000 : null }));
  }
  function ensurePilot(s) {
    if (!s.pilot) s.pilot = { ...DEFAULT_PILOT, agentId: s.agents.some(a => a.id === DEFAULT_PILOT.agentId) ? DEFAULT_PILOT.agentId : (s.agents[0]?.id || null) };
    // 1.1 workspaces had one review cost for every tier; keep a deliberate owner setting, otherwise adopt the tier defaults.
    if (!s.pilot.reviewCosts) {
      const legacy = s.pilot.reviewCost;
      s.pilot = { ...s.pilot, reviewCosts: legacy !== undefined && legacy !== 2_500 ? Object.fromEntries(Object.keys(REPORT_TIERS).map(k => [k, legacy])) : { ...DEFAULT_REVIEW_COSTS } };
      delete s.pilot.reviewCost;
    }
    if (s.pilot.minMargin === undefined) s.pilot = { ...s.pilot, minMargin: DEFAULT_PILOT.minMargin, ratesReviewedAt: s.pilot.ratesReviewedAt ?? null };
    if (!s.jobs) s.jobs = [];
    if (!s.retainers) s.retainers = [];
    if (!s.outbox) s.outbox = [];
    if (!s.inquiries) s.inquiries = [];
    if (s.orderLink === undefined) s.orderLink = null;
    if (s.pilot.publicOrders === undefined) s.pilot = { ...s.pilot, publicOrders: false };
    if (s.pilot.notifyCustomers === undefined) s.pilot = { ...s.pilot, notifyCustomers: false };
    if (s.pilotSpent === undefined) s.pilotSpent = 0;
  }
  function pilotCommitted(s) {
    return s.pilotSpent + s.intents.filter(i => i.kind === 'research' && INTENT_OPEN.has(i.status)).reduce((n, i) => n + i.maxCost, 0);
  }
  function jobOf(s, jobId, allowed) {
    const job = s.jobs.find(j => j.id === jobId);
    if (!job) throw new DomainError('Job not found.', 404);
    if (allowed && !allowed.includes(job.status)) throw new DomainError(`Job #${job.number} is ${job.status.replace('_', ' ')}; this step needs it to be ${allowed.map(x => x.replace('_', ' ')).join(' or ')}.`, 409);
    return job;
  }
  function jobStatus(s, ctx, job, status, note) {
    job.status = status; job.updatedAt = now();
    job.history.push({ at: now(), status, by: ctx.actorLabel, note });
    if (job.history.length > 40) job.history.shift();
    event(s, ctx, 'pilot', `Job #${job.number} (${job.customer}): ${status.replace('_', ' ')}. ${note}.`, { jobId: job.id });
  }
  function returnDeposit(s, ctx, job, why) {
    const held = balanceOf(s.balances, ACCOUNTS.customerFunds(job.id));
    if (!held) return;
    post(s, ctx, { kind: 'customer-refund', agentId: job.agentId, ref: job.id, memo: `Job #${job.number}: prepayment returned to customer (${why}); never recognised as revenue`, lines: [{ account: ACCOUNTS.deposits(job.id), amount: held }, { account: ACCOUNTS.customerFunds(job.id), amount: -held }] });
  }
  function recognizeRevenue(s, ctx, job) {
    const amount = balanceOf(s.balances, ACCOUNTS.customerFunds(job.id));
    if (amount !== job.quote.price) throw new DomainError('Held customer funds do not match the quoted price; reconcile before settlement.', 409);
    post(s, ctx, { kind: 'revenue', agentId: job.agentId, ref: job.id, memo: `Job #${job.number}: accepted delivery; customer prepayment released and recognised as revenue`, lines: [
      { account: ACCOUNTS.deposits(job.id), amount }, { account: ACCOUNTS.revenue(job.agentId), amount: -amount },
      { account: ACCOUNTS.cash(job.agentId), amount }, { account: ACCOUNTS.customerFunds(job.id), amount: -amount },
    ] });
    job.revenue = amount;
  }
  function reviewCostFor(s, tier) { return s.pilot.requireReview ? (s.pilot.reviewCosts?.[tier] ?? DEFAULT_REVIEW_COSTS[tier]) : 0; }
  function holdPayment(s, ctx, job, { paymentRef, amount, source }) {
    if (amount !== job.quote.price) throw new DomainError('Payment must equal the quoted price.', 409);
    post(s, ctx, { kind: 'customer-deposit', agentId: job.agentId, ref: job.id, memo: `Job #${job.number}: customer prepayment held until acceptance (${s.mode === 'simulation' ? 'simulated' : 'recorded'} payment ${paymentRef}, ${source})`, lines: [{ account: ACCOUNTS.customerFunds(job.id), amount }, { account: ACCOUNTS.deposits(job.id), amount: -amount }] });
    job.paymentRef = paymentRef;
    job.payment = { status: 'held', ref: paymentRef, source, at: now() };
    jobStatus(s, ctx, job, 'funded', `Customer payment ${paymentRef} ${source}; held in escrow, not revenue until accepted`);
  }
  /** Human review time is part of the full cost of service: it is charged to the agent like any other expense. */
  function chargeReview(s, ctx, job) {
    const amount = s.pilot.reviewCosts?.[job.brief.tier] ?? DEFAULT_REVIEW_COSTS[job.brief.tier];
    if (!amount) return;
    const a = agentOf(s, job.agentId);
    const fromAgent = Math.min(amount, cashOf(s, a)), fromTreasury = amount - fromAgent;
    if (fromTreasury > balanceOf(s.balances, ACCOUNTS.treasury)) throw new DomainError('Not enough funds to cover the human review cost.', 409);
    post(s, ctx, { kind: 'review', agentId: a.id, ref: job.id, memo: `Job #${job.number}: human review time charged to ${a.name}`, lines: [{ account: ACCOUNTS.review(a.id), amount }, { account: ACCOUNTS.cash(a.id), amount: -fromAgent }, { account: ACCOUNTS.treasury, amount: -fromTreasury }] });
    a.costs += amount; job.cost += amount; job.reviewCost = (job.reviewCost || 0) + amount;
  }

  function failJob(s, ctx, job, note) {
    returnDeposit(s, ctx, job, 'delivery failed');
    recordEvidence(s, ctx, agentOf(s, job.agentId), { revenue: 0, refund: 0, cost: job.cost, succeeded: false, costBooked: true });
    jobStatus(s, ctx, job, 'failed', `${note}; prepayment returned, ${(job.cost / 100).toFixed(2)} USD research cost absorbed`);
    notify(s, ctx, job, 'failed');
  }

  /** Settles a research production attempt: metered cost (with overrun handling), then automatic checks. */
  function recordResearch(s, ctx, intent, result, via) {
    if (!result || typeof result !== 'object' || !['succeeded', 'rejected', 'unknown'].includes(result.outcome)) throw new DomainError('Outcome must be succeeded, rejected or unknown.');
    const job = s.jobs.find(j => j.id === intent.jobId);
    if (!job) throw new DomainError('Job for this intent no longer exists.', 409);
    if (result.outcome === 'unknown') {
      intent.status = 'unknown'; intent.updatedAt = now();
      event(s, ctx, 'reconciliation', `Job #${job.number}: production outcome unknown; ${(intent.maxCost / 100).toFixed(2)} USD stays reserved until the provider record is reconciled.`, { intentId: intent.id, jobId: job.id });
      return;
    }
    const actualCost = result.actualCost;
    if (!Number.isSafeInteger(actualCost) || actualCost < 0 || actualCost > MAX_MONEY) throw new DomainError('Actual cost must be a nonnegative integer number of cents.');
    const a = agentOf(s, intent.agentId);
    const booked = Math.min(actualCost, intent.maxCost);
    post(s, ctx, { kind: 'usage', agentId: a.id, ref: intent.id, memo: `Job #${job.number}: metered research usage (reserved ${intent.maxCost}, used ${actualCost})${intent.live ? ' — live provider' : ' — simulated provider'}`, lines: [
      { account: ACCOUNTS.compute(a.id), amount: booked }, { account: ACCOUNTS.cash(a.id), amount: intent.maxCost - booked }, { account: ACCOUNTS.reserved(a.id), amount: -intent.maxCost },
    ] });
    a.spentToday = Math.max(0, a.spentToday - (intent.maxCost - booked));
    const overrun = actualCost - booked;
    if (overrun > 0) {
      const fromAgent = Math.min(overrun, cashOf(s, a));
      const fromTreasury = overrun - fromAgent;
      if (fromTreasury > balanceOf(s.balances, ACCOUNTS.treasury)) throw new DomainError('Cost overrun exceeds all available funds; freeze and reconcile manually.', 409);
      post(s, ctx, { kind: 'overrun', agentId: a.id, ref: intent.id, memo: `Job #${job.number}: usage exceeded the reservation by ${overrun}; paid from ${fromTreasury ? 'agent cash and treasury' : 'agent cash'}`, lines: [
        { account: ACCOUNTS.compute(a.id), amount: overrun }, { account: ACCOUNTS.cash(a.id), amount: -fromAgent }, { account: ACCOUNTS.treasury, amount: -fromTreasury },
      ] });
      s.pilot = { ...s.pilot, enabled: false, pausedReason: 'overrun', pausedAt: now() };
      event(s, ctx, 'policy', `RESEARCH PILOT PAUSED: job #${job.number} used ${(actualCost / 100).toFixed(2)} USD against a ${(intent.maxCost / 100).toFixed(2)} USD reservation. Review the rate sheet before re-enabling.`, { jobId: job.id });
    }
    job.cost += actualCost; s.pilotSpent += actualCost; a.costs += actualCost;
    intent.status = 'closed'; intent.outcome = result.outcome; intent.actualCost = actualCost; intent.revenue = 0; intent.refund = 0; intent.updatedAt = now();
    if (result.usage) intent.usage = result.usage;
    if (via === 'reconcile') event(s, ctx, 'reconciliation', `Job #${job.number}: unknown production outcome reconciled as ${result.outcome} from provider record.`, { intentId: intent.id });
    const markdown = typeof result.report === 'string' ? result.report.slice(0, 120_000) : '';
    if (result.outcome !== 'succeeded' || !markdown) {
      job.lastError = typeof result.note === 'string' ? result.note.slice(0, 300) : 'The provider returned no report.';
      if (job.attempts >= s.pilot.maxAttempts) return failJob(s, ctx, job, `Production attempt ${job.attempts} produced no deliverable`);
      return jobStatus(s, ctx, job, 'needs_revision', `Attempt ${job.attempts} produced no deliverable (${job.lastError})`);
    }
    const retrievedUrls = Array.isArray(result.retrievedUrls) ? result.retrievedUrls.filter(u => typeof u === 'string').slice(0, 500) : [];
    const evidence = Array.isArray(result.evidence) ? result.evidence.filter(e => e && typeof e.url === 'string' && typeof e.quote === 'string').slice(0, 500).map(e => ({ url: e.url.slice(0, 500), quote: e.quote.slice(0, 600) })) : [];
    // A checker's verdicts are data from an adapter: only well-formed entries are kept.
    const factCheck = result.factCheck && typeof result.factCheck === 'object' ? {
      checker: typeof result.factCheck.checker === 'string' ? result.factCheck.checker.slice(0, 60) : null,
      error: typeof result.factCheck.error === 'string' ? result.factCheck.error.slice(0, 200) : undefined,
      verdicts: (Array.isArray(result.factCheck.verdicts) ? result.factCheck.verdicts : []).filter(v => v && typeof v.id === 'string' && VERDICTS.includes(v.verdict)).slice(0, FACT_CHECK.maxClaims + 50).map(v => ({ id: v.id.slice(0, 10), verdict: v.verdict, note: typeof v.note === 'string' ? v.note.slice(0, 200) : '' })),
    } : undefined;
    const verification = verifyReport(job.brief, markdown, { retrievedUrls, simulated: !intent.live, evidence, factCheck });
    job.report = { markdown, fingerprint: fingerprint(markdown), attempt: job.attempts, adapter: intent.adapter, live: intent.live, model: typeof result.model === 'string' ? result.model.slice(0, 60) : null, retrieved: retrievedUrls.length, evidence: evidence.slice(0, 60), producedAt: now(), verification };
    if (!verification.passed) {
      const failed = verification.checks.filter(c => !c.passed).map(c => (c.id === 'factcheck' ? `${c.label}: ${c.detail}` : c.label)).join('; ');
      if (job.attempts >= s.pilot.maxAttempts) return failJob(s, ctx, job, `Automatic checks failed on the final attempt (${failed})`);
      job.revisionNote = `Fix: ${failed}`;
      return jobStatus(s, ctx, job, 'needs_revision', `Automatic checks failed (${failed})`);
    }
    if (s.pilot.requireReview) return jobStatus(s, ctx, job, 'in_review', `All ${verification.checks.length} automatic checks passed; waiting for human review`);
    jobStatus(s, ctx, job, 'delivered', `All ${verification.checks.length} automatic checks passed; delivered without review (owner policy)`);
    notify(s, ctx, job, 'delivered');
  }

  // ---- public API -----------------------------------------------------------
  function mutate(original, action, payload = {}, actor = { kind: 'user', role: 'owner', id: 'local', label: 'operator' }) {
    const auth = authorizeAction(actor, action);
    if (!auth.ok) throw new DomainError(auth.reason, auth.status);
    if (!actions[action]) throw new DomainError('Unknown action.', 404);
    // A customer acts only on the one job their link was issued for.
    if (actor.kind === 'customer' && (!actor.jobId || payload?.jobId !== actor.jobId)) throw new DomainError('This link does not grant access to that job.', 403);
    const s = structuredClone(original);
    ensurePilot(s);
    const ctx = { journal: [], audit: [], actorLabel: actor.label || actor.id || actor.kind };
    actions[action](s, ctx, payload && typeof payload === 'object' ? payload : {});
    const tb = trialBalance(s.balances);
    if (!tb.balanced) throw new DomainError('Internal invariant failed: ledger out of balance.', 500);
    for (const [account, row] of Object.entries(s.balances)) if (account.startsWith('asset:') && (row.USD || 0) < 0) throw new DomainError(`Internal invariant failed: ${account} negative.`, 500);
    return { state: s, journal: ctx.journal, audit: ctx.audit };
  }

  function present(state) {
    const s = structuredClone(state);
    ensurePilot(s);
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
      jobs: s.jobs, tiers: REPORT_TIERS, templates: TEMPLATES, cadences: CADENCES,
      retainers: s.retainers.map(r => ({ ...r, monthlyValue: r.status === 'active' ? Math.round(r.pricePerIssue * CADENCES[r.cadence].perMonth) : 0 })),
      outbox: s.outbox, inquiries: s.inquiries, orderLink: s.orderLink, factCheck: FACT_CHECK,
      alerts: alertsFor(s, now(), { ledgerBalanced: tb.balanced, committed: pilotCommitted(s) }),
      pilot: (() => {
        const committed = pilotCommitted(s);
        const done = s.jobs.filter(j => ['completed', 'refunded'].includes(j.status));
        const revenue = done.reduce((n, j) => n + j.revenue - j.refund, 0);
        const cost = s.jobs.reduce((n, j) => n + j.cost, 0);
        const reviewCost = s.jobs.reduce((n, j) => n + (j.reviewCost || 0), 0);
        return { ...s.pilot, spent: s.pilotSpent, committed, remaining: Math.max(0, s.pilot.totalBudget - committed), openJobs: s.jobs.filter(j => JOB_OPEN.has(j.status)).length,
          completed: s.jobs.filter(j => j.status === 'completed').length, refunded: s.jobs.filter(j => j.status === 'refunded').length, failed: s.jobs.filter(j => j.status === 'failed').length,
          netRevenue: revenue, cost, reviewCost, net: revenue - cost, customerFundsHeld: sumPrefix(s.balances, 'asset:customer-funds:'),
          activeRetainers: s.retainers.filter(r => r.status === 'active').length, newInquiries: s.inquiries.filter(q => q.status === 'new').length,
          verifiedJobs: s.jobs.filter(j => j.brief.factCheck).length,
          monthlyRecurring: s.retainers.filter(r => r.status === 'active').reduce((n, r) => n + Math.round(r.pricePerIssue * CADENCES[r.cadence].perMonth), 0),
          messages: { pending: s.outbox.filter(m => m.status === 'pending' || m.status === 'sending').length, unknown: s.outbox.filter(m => m.status === 'unknown').length, sent: s.outbox.filter(m => m.status === 'sent').length },
          economics: {
            byTier: economics(s.jobs, j => j.brief.tier, k => REPORT_TIERS[k]?.label || k),
            byTemplate: economics(s.jobs, j => j.brief.template || 'report', k => TEMPLATES[k]?.label || k),
            byChannel: economics(s.jobs, j => (j.retainer ? 'retainer' : 'one-off'), k => (k === 'retainer' ? 'Retainer issues' : 'One-off jobs')),
          } };
      })(),
      accounts: Object.entries(s.balances).map(([account, row]) => ({ account, ...row })).sort((x, y) => x.account.localeCompare(y.account)),
      chain: s.chain,
      summary: {
        totalBalance, totalRevenue, totalCosts, totalRefunds, netProfit: totalRevenue - totalRefunds - totalCosts,
        activeAgents: agents.filter(a => a.status === 'active').length, totalAgents: agents.length,
        runwayDays: Math.floor(Math.max(0, totalBalance - reserved - s.settings.reserveFloor) / s.settings.dailySpendLimit),
        reserved, escrow, customerFunds: sumPrefix(s.balances, 'asset:customer-funds:'), unknownExposure: unknownExposure(s), openIntents: s.intents.filter(i => INTENT_OPEN.has(i.status)).length,
        spentToday: agents.reduce((n, a) => n + a.spentToday, 0), ledgerBalanced: tb.balanced,
        reconciled: totalBalance === contributed(s) + totalRevenue - totalRefunds - totalCosts,
      },
    };
  }

  function autonomy(state, agentId) { return autonomyReport(state, agentOf(state, agentId)); }

  return { initialize, mutate, present, autonomy, actions: Object.keys(actions) };
}
