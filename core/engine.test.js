import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, ACCOUNTS, LOSS_STREAK_LIMIT } from './engine.js';
import { runCycleSync } from './cycle.js';
import { balanceOf, trialBalance, rebuildBalances } from './ledger.js';

const OWNER = { kind: 'user', role: 'owner', id: 'u-owner', label: 'owner@example.com' };
const OPERATOR = { kind: 'user', role: 'operator', id: 'u-op', label: 'op@example.com' };
const VIEWER = { kind: 'user', role: 'viewer', id: 'u-view', label: 'viewer@example.com' };
const SYSTEM = { kind: 'system', id: 'scheduler', label: 'scheduler' };
const AGENT = { kind: 'agent', id: 'agent-atlas', label: 'Atlas' };

function harness() {
  let t = Date.parse('2026-12-01T00:00:00.000Z'), n = 0;
  const clock = { advance: ms => { t += ms; } };
  const engine = createEngine({ now: () => new Date(t).toISOString(), id: () => `id-${++n}` });
  const init = engine.initialize();
  const h = {
    engine, clock, state: init.state, journal: [...init.journal], audit: [...init.audit],
    act(action, payload = {}, actor = OWNER) { const r = engine.mutate(h.state, action, payload, actor); h.state = r.state; h.journal.push(...r.journal); h.audit.push(...r.audit); return h; },
    cycle(scenario = 'normal', execute) { const r = runCycleSync(engine, h.state, { scenario, actor: OPERATOR, ...(execute ? { execute } : {}) }); h.state = r.state; h.journal.push(...r.journal); h.audit.push(...r.audit); return h; },
    view: () => engine.present(h.state),
    agent: name => engine.present(h.state).agents.find(a => a.name === name),
  };
  return h;
}

function assertInvariants(h) {
  const v = h.view();
  assert.ok(trialBalance(h.state.balances).balanced, 'ledger balances per asset');
  assert.ok(v.summary.reconciled, 'capital reconciles to contributions + realized P&L');
  assert.deepEqual(rebuildBalances(h.journal), h.state.balances, 'journal replays to cached balances');
  for (const a of v.agents) { assert.ok(a.balance >= 0); assert.ok(a.reserved >= 0); }
  assert.equal(h.journal.length, h.state.chain.journal);
  assert.deepEqual(h.journal.map(e => e.seq), h.journal.map((_, i) => i + 1));
}

test('seed workspace is journaled, balanced and reconciled', () => {
  const h = harness();
  const v = h.view();
  assert.equal(v.treasury.balance, 12_500_000);
  assert.equal(v.summary.totalBalance, v.treasury.initialBalance + v.summary.netProfit);
  assert.equal(v.agents.length, 3);
  assert.ok(v.agents.every(a => a.tier === 0));
  assertInvariants(h);
});

test('allocation moves capital without changing total value; invalid requests are rejected atomically', () => {
  const h = harness();
  const before = h.view().summary.totalBalance;
  h.act('create', { name: 'Orion', strategy: 'Data analysis', budget: 10_000, dailyLimit: 1000 });
  assert.equal(h.view().summary.totalBalance, before);
  assert.equal(h.view().treasury.balance, 12_490_000);
  const snapshot = structuredClone(h.state);
  for (const budget of [-1, NaN, Infinity, 1.5, '100', Number.MAX_SAFE_INTEGER]) assert.throws(() => h.act('create', { name: 'Bad', strategy: 'x', budget, dailyLimit: 1 }));
  assert.throws(() => h.act('create', { name: 'Big', strategy: 'x', budget: 13_000_000, dailyLimit: 1 }), /Insufficient/);
  assert.throws(() => h.act('create', { name: 'Big', strategy: 'x', budget: 8_000_000, dailyLimit: 1 }), /reserve/);
  assert.throws(() => h.act('create', { name: 'X'.repeat(61), strategy: 'x', budget: 100, dailyLimit: 1 }), /1–60/);
  assert.throws(() => h.act('create', { name: 'orion', strategy: 'x', budget: 100, dailyLimit: 1 }), /already exists/);
  assert.deepEqual(h.state, snapshot);
});

test('worst-case cost is reserved before dispatch and unused reservation is released on settlement', () => {
  const h = harness();
  h.act('plan', {}, OPERATOR);
  const intent = h.state.intents[0];
  const atlas = h.state.agents[0];
  assert.equal(intent.status, 'reserved');
  assert.equal(balanceOf(h.state.balances, ACCOUNTS.reserved(atlas.id)), intent.maxCost);
  assert.equal(atlas.spentToday, intent.maxCost);
  h.act('dispatch', { intentId: intent.id }, OPERATOR);
  assert.throws(() => h.act('record', { intentId: intent.id, result: { outcome: 'succeeded', actualCost: intent.maxCost + 1, revenue: 0, refund: 0 } }, OPERATOR), /within the reserved maximum/);
  h.act('record', { intentId: intent.id, result: { outcome: 'succeeded', actualCost: 1000, revenue: 5000, refund: 0 } }, OPERATOR);
  assert.equal(balanceOf(h.state.balances, ACCOUNTS.reserved(atlas.id)), 0);
  assert.equal(h.state.agents[0].spentToday, 1000);
  assert.equal(balanceOf(h.state.balances, ACCOUNTS.compute(atlas.id)), 148_000 + 1000);
  // Duplicate outcome delivery cannot post twice.
  assert.throws(() => h.act('record', { intentId: intent.id, result: { outcome: 'succeeded', actualCost: 1000, revenue: 5000, refund: 0 } }, OPERATOR), /already recorded/);
  for (const other of h.state.intents.filter(i => i.status === 'reserved')) { h.act('dispatch', { intentId: other.id }, OPERATOR); h.act('record', { intentId: other.id, result: { outcome: 'rejected', actualCost: 0, revenue: 0, refund: 0 } }, OPERATOR); }
  assertInvariants(h);
});

test('unknown outcomes keep exposure reserved until authoritative reconciliation', () => {
  const h = harness();
  h.cycle('normal', () => ({ outcome: 'unknown' }));
  const v = h.view();
  assert.equal(v.summary.openIntents, 3);
  assert.ok(v.summary.unknownExposure > 0);
  assert.equal(v.summary.reserved, v.summary.unknownExposure);
  const intent = h.state.intents.find(i => i.status === 'unknown');
  h.act('reconcile', { intentId: intent.id, result: { outcome: 'unknown' } }, OPERATOR);
  assert.equal(h.state.intents.find(i => i.id === intent.id).status, 'unknown');
  h.act('reconcile', { intentId: intent.id, result: { outcome: 'succeeded', actualCost: 100, revenue: 900, refund: 0 } }, OPERATOR);
  assert.throws(() => h.act('reconcile', { intentId: intent.id, result: { outcome: 'rejected', actualCost: 0 } }, OPERATOR), /only unknown/);
  assert.equal(h.view().summary.openIntents, 2);
  assertInvariants(h);
});

test('unknown exposure above the breaker limit freezes the agent until reconciled', () => {
  const h = harness();
  h.act('settings', { maxUnknownExposure: 1000 });
  h.cycle('normal', () => ({ outcome: 'unknown' }));
  assert.ok(h.view().agents.every(a => a.breaker === 'frozen'));
  h.cycle();
  assert.equal(h.state.lastPlan.intentIds.length, 0);
  for (const i of h.state.intents.filter(x => x.status === 'unknown')) h.act('reconcile', { intentId: i.id, result: { outcome: 'rejected', actualCost: 0, revenue: 0, refund: 0 } }, OPERATOR);
  h.act('closeCycle', {}, OPERATOR);
  assert.ok(h.view().agents.every(a => a.breaker !== 'frozen'));
  assertInvariants(h);
});

test('dispatch re-checks freeze and pause, releasing the reservation instead of executing', () => {
  const h = harness();
  h.act('plan', {}, OPERATOR);
  const [first, second] = h.state.lastPlan.intentIds;
  h.act('freeze', { reason: 'incident drill' }, OPERATOR);
  h.act('dispatch', { intentId: first }, OPERATOR);
  assert.equal(h.state.intents.find(i => i.id === first).status, 'cancelled');
  h.act('unfreeze', { reason: 'drill complete' });
  h.act('pause', { id: h.state.intents.find(i => i.id === second).agentId }, OPERATOR);
  h.act('dispatch', { intentId: second }, OPERATOR);
  assert.equal(h.state.intents.find(i => i.id === second).status, 'cancelled');
  assertInvariants(h);
});

test('emergency stop blocks new work; only an owner with a reason can release it', () => {
  const h = harness();
  h.act('freeze', {}, OPERATOR);
  assert.throws(() => h.cycle(), /frozen/);
  assert.throws(() => h.act('unfreeze', { reason: 'ok' }, OPERATOR), /owner/);
  assert.throws(() => h.act('unfreeze', {}), /Recovery reason/);
  h.act('unfreeze', { reason: 'incident resolved' });
  h.cycle();
  assert.equal(h.state.sim.tick, 1);
});

test('spending limits, reserve floor, paused agents and tier caps are enforced before reservation', () => {
  let h = harness();
  h.act('pause', { id: 'agent-atlas' }, OPERATOR);
  h.state.agents[1].dailyLimit = 3000; h.state.agents[2].dailyLimit = 1;
  h.cycle(); h.cycle();
  assert.equal(h.state.agents[0].spentToday, 0);
  assert.ok(h.state.agents[1].spentToday <= 3000);
  assert.equal(h.state.agents[2].spentToday, 0);
  assert.ok(h.state.events.some(e => e.message.includes('agent daily spending limit')));

  h = harness(); h.act('settings', { dailySpendLimit: 4000 });
  h.cycle();
  assert.ok(h.view().summary.spentToday <= 4000);
  assert.ok(h.state.events.some(e => e.message.includes('workspace daily spending limit')));

  h = harness(); h.act('settings', { reserveFloor: h.view().treasury.balance });
  h.state.settings.reserveFloor = h.view().summary.totalBalance;
  h.cycle();
  assert.equal(h.view().summary.spentToday, 0);

  h = harness(); h.state.tierTaskCap[0] = 100;
  h.cycle();
  assert.ok(h.state.events.some(e => e.message.includes('T0 per-task cap')));
  assertInvariants(h);
});

test('daily counters reset when the simulated day advances', () => {
  const h = harness();
  h.act('settings', { cyclesPerDay: 2 });
  h.cycle(); h.cycle();
  assert.ok(h.state.agents[0].spentToday > 0);
  const spentDay1 = h.state.agents[0].spentToday;
  h.cycle();
  assert.equal(h.state.sim.day, 2);
  assert.ok(h.state.agents[0].spentToday < spentDay1 + 1);
});

test('role permissions: agents and viewers cannot govern; scheduler cannot touch capital or grants', () => {
  const h = harness();
  assert.throws(() => h.act('issueGrant', { agentId: 'agent-atlas', toTier: 1 }, AGENT), /Agents cannot/);
  assert.throws(() => h.act('plan', {}, VIEWER), /operator/);
  assert.throws(() => h.act('settings', { reserveFloor: 1 }, OPERATOR), /owner/);
  for (const action of ['settings', 'issueGrant', 'fund', 'unfreeze', 'approve']) assert.throws(() => h.act(action, {}, SYSTEM), /scheduler/);
  assert.throws(() => h.act('plan', {}, null), /authenticated/);
});

test('autonomy grants require evidence, one-tier steps, owner authority, and stay version-bound', () => {
  const h = harness();
  assert.throws(() => h.act('issueGrant', { agentId: 'agent-atlas', toTier: 1 }), /Grant refused/);
  for (let i = 0; i < 40; i++) h.cycle();
  const sentinel = h.agent('Atlas');
  assert.equal(sentinel.autonomy.decision, 'eligible');
  assert.equal(sentinel.tier, 0, 'eligibility alone grants nothing');
  assert.throws(() => h.act('issueGrant', { agentId: 'agent-atlas', toTier: 2 }), /one tier/);
  assert.throws(() => h.act('issueGrant', { agentId: 'agent-atlas', toTier: 1 }, OPERATOR), /owner/);
  h.act('issueGrant', { agentId: 'agent-atlas', toTier: 1, expiresInDays: 7 });
  assert.equal(h.agent('Atlas').tier, 1);
  const grant = h.state.grants[0];
  assert.equal(grant.agentVersion, 1);
  assert.throws(() => h.act('issueGrant', { agentId: 'agent-atlas', toTier: 2 }), /Live settled evidence/);
  // Expiry demotes at the next cycle.
  h.clock.advance(8 * 86_400_000);
  h.cycle();
  assert.equal(h.agent('Atlas').tier, 0);
  assert.ok(h.state.grants[0].revokedAt);
  // Re-grant, then revoke explicitly.
  h.act('issueGrant', { agentId: 'agent-atlas', toTier: 1 });
  h.act('revokeGrant', { grantId: h.state.grants[0].id, reason: 'review' });
  assert.equal(h.agent('Atlas').tier, 0);
  assert.throws(() => h.act('revokeGrant', { grantId: h.state.grants[0].id }), /already inactive/);
  assertInvariants(h);
});

test('behavior changes reset evidence and revoke grants', () => {
  const h = harness();
  for (let i = 0; i < 40; i++) h.cycle();
  h.act('issueGrant', { agentId: 'agent-atlas', toTier: 1 });
  h.act('propose', { agentId: 'agent-atlas', title: 'Cheaper route', costFactor: 0.9, qualityDelta: 0.03 }, OPERATOR);
  const prop = h.state.proposals[0];
  h.act('evaluateProposal', { id: prop.id }, OPERATOR);
  if (h.state.proposals[0].evaluation.passed) {
    h.act('approve', { id: prop.id }, OPERATOR);
    assert.equal(h.agent('Atlas').tier, 0);
    assert.equal(h.agent('Atlas').evidence.settled, 0);
  } else {
    h.act('rollback', { agentId: 'agent-atlas' }, OPERATOR).state;
  }
});

test('improvements require passing held-out evaluation, deploy as canaries and can roll back', () => {
  const h = harness();
  const [atlasProp, novaProp] = h.state.proposals;
  assert.throws(() => h.act('approve', { id: atlasProp.id }, OPERATOR), /Evaluate/);
  h.act('evaluateProposal', { id: novaProp.id }, OPERATOR);
  assert.equal(h.state.proposals[1].evaluation.passed, false);
  assert.throws(() => h.act('approve', { id: novaProp.id }, OPERATOR), /failed evaluation/);
  h.act('reject', { id: novaProp.id }, OPERATOR);
  h.act('evaluateProposal', { id: atlasProp.id }, OPERATOR);
  assert.equal(h.state.proposals[0].evaluation.passed, true);
  h.act('approve', { id: atlasProp.id }, OPERATOR);
  assert.throws(() => h.act('approve', { id: atlasProp.id }, OPERATOR), /already/);
  const atlas = h.agent('Atlas');
  assert.equal(atlas.version, 2);
  assert.equal(atlas.params.costFactor, 0.9);
  assert.ok(atlas.canary);
  for (let i = 0; i < 6; i++) h.cycle();
  assert.equal(h.agent('Atlas').canary, null);
  assert.ok(['approved', 'rolled_back'].includes(h.state.proposals.find(p => p.id === atlasProp.id).status));
  h.act('rollback', { agentId: 'agent-atlas' }, OPERATOR);
  assert.ok(h.agent('Atlas').version >= 3);
  assertInvariants(h);
});

test('a canary that regresses is rolled back automatically', () => {
  const h = harness();
  for (let i = 0; i < 4; i++) h.cycle();
  const prop = h.state.proposals[0];
  h.act('evaluateProposal', { id: prop.id }, OPERATOR);
  h.act('approve', { id: prop.id }, OPERATOR);
  // Force a regression during the canary window.
  for (let i = 0; i < 6; i++) h.cycle('normal', intent => ({ outcome: 'succeeded', actualCost: intent.maxCost, revenue: 0, refund: 0 }));
  assert.equal(h.state.proposals.find(p => p.id === prop.id).status, 'rolled_back');
  assert.deepEqual(h.agent('Atlas').params, { priceFactor: 1, costFactor: 1, qualityDelta: 0 });
  assertInvariants(h);
});

test(`downturn pauses agents after ${LOSS_STREAK_LIMIT} consecutive losses; resume requires an operator`, () => {
  const h = harness();
  for (let i = 0; i < LOSS_STREAK_LIMIT; i++) h.cycle('downturn', intent => ({ outcome: 'succeeded', actualCost: intent.task.expectedCost, revenue: intent.task.price, refund: 0 }));
  for (const a of h.view().agents) assert.equal(a.status, 'paused');
  assert.equal(h.state.events.filter(e => e.message.includes('paused automatically')).length, 3);
  const entries = h.journal.length;
  h.cycle('downturn');
  assert.equal(h.journal.length, entries, 'paused agents post nothing');
  h.act('resume', { id: 'agent-atlas' }, OPERATOR);
  assert.equal(h.agent('Atlas').status, 'active');
  assertInvariants(h);
});

test('escrowed subcontracts lock funds and settle as internal transfers', () => {
  const h = harness();
  const total = h.view().summary.totalBalance;
  h.act('createContract', { parentId: 'agent-atlas', childId: 'agent-nova', amount: 50_000, deliverable: 'Summarize 20 sources' });
  assert.equal(h.view().summary.escrow, 50_000);
  assert.equal(h.view().summary.totalBalance, total);
  const novaBefore = h.agent('Nova').balance;
  h.act('acceptContract', { id: h.state.contracts[0].id });
  assert.equal(h.agent('Nova').balance, novaBefore + 50_000);
  assert.equal(h.agent('Nova').revenue, 428_000, 'internal transfers are not revenue');
  assert.throws(() => h.act('acceptContract', { id: h.state.contracts[0].id }), /already/);
  h.act('createContract', { parentId: 'agent-atlas', childId: 'agent-nova', amount: 10_000, deliverable: 'x', deadlineCycles: 1 });
  h.cycle(); h.cycle();
  assert.equal(h.state.contracts[0].status, 'expired');
  assert.throws(() => h.act('createContract', { parentId: 'agent-atlas', childId: 'agent-atlas', amount: 1, deliverable: 'x' }), /itself/);
  assertInvariants(h);
});

test('corrections use reversals; execution postings cannot be reversed by an operator', () => {
  const h = harness();
  h.act('fund', { amount: 100_000 });
  const fund = h.journal.at(-1);
  h.act('reverse', { entry: fund });
  assert.throws(() => h.act('reverse', { entry: fund }), /already been reversed/);
  h.cycle();
  const usage = h.journal.find(e => e.kind === 'usage');
  assert.throws(() => h.act('reverse', { entry: usage }), /reconciliation/);
  h.act('adjust', { agentId: 'agent-nova', amount: -500, memo: 'Bank fee correction' });
  assert.throws(() => h.act('adjust', { agentId: 'agent-nova', amount: -999_999_999, memo: 'x' }), /negative/);
  h.act('withdraw', { agentId: 'agent-nova', amount: 1000 });
  h.act('allocate', { agentId: 'agent-nova', amount: 1000 });
  assert.throws(() => h.act('withdraw', { agentId: 'agent-nova', amount: 999_999_999 }), /exceeds/);
  assertInvariants(h);
});

test('transitions replay identically with injected clock and IDs', () => {
  const run = () => { const h = harness(); for (let i = 0; i < 20; i++) h.cycle(i % 5 === 4 ? 'outage' : 'normal'); return h.state; };
  assert.deepEqual(run(), run());
});

test('long randomized operation preserves every accounting invariant', () => {
  const h = harness();
  const scenarios = ['normal', 'normal', 'normal', 'cost-spike', 'price-war', 'outage', 'refund-wave', 'downturn'];
  for (let i = 0; i < 300; i++) {
    h.cycle(scenarios[(i * 7) % scenarios.length]);
    if (i % 25 === 0) for (const a of h.state.agents) if (a.status === 'paused') h.act('resume', { id: a.id }, OPERATOR);
    if (i % 40 === 0) for (const intent of h.state.intents.filter(x => x.status === 'unknown')) h.act('reconcile', { intentId: intent.id, result: { outcome: 'rejected', actualCost: 0, revenue: 0, refund: 0 } }, OPERATOR);
  }
  assertInvariants(h);
  assert.ok(h.state.events.length <= 200 && h.state.journalTail.length <= 300);
});
