import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEntry, applyEntry, trialBalance, rebuildBalances, reversalLines, canonical } from './ledger.js';
import { nextBreakerState, DEFAULT_BREAKER, executeTask, quoteTask, SCENARIOS, PROFILES } from './market.js';
import { evaluateCandidate, runBenchmark } from './evaluation.js';
import { authorizeAction } from './permissions.js';

const line = (account, amount, asset = 'USD') => ({ account, amount, asset });

test('journal entries must balance per asset and use nonzero integer amounts', () => {
  assert.throws(() => validateEntry({ id: 'a', lines: [line('x', 5), line('y', -4)] }), /does not balance/);
  assert.throws(() => validateEntry({ id: 'a', lines: [line('x', 5), line('y', -5, 'EUR')] }), /does not balance/);
  assert.throws(() => validateEntry({ id: 'a', lines: [line('x', 1.5), line('y', -1.5)] }), /safe integer/);
  assert.throws(() => validateEntry({ id: 'a', lines: [line('x', 5)] }), /two lines/);
  assert.throws(() => validateEntry({ id: 'a', lines: [line('x', 5, 'usd'), line('y', -5, 'usd')] }), /asset code/);
  assert.ok(validateEntry({ id: 'a', lines: [line('x', 5), line('y', -5), line('p', 3, 'EUR'), line('q', -3, 'EUR')] }));
});

test('reversal restores balances and rebuild matches incremental application', () => {
  const entries = [{ id: '1', lines: [line('asset:a', 100), line('equity', -100)] }];
  entries.push({ id: '2', lines: reversalLines(entries[0]) });
  const balances = {};
  for (const e of entries) applyEntry(balances, e);
  assert.deepEqual(balances, {});
  assert.deepEqual(rebuildBalances(entries), balances);
  assert.ok(trialBalance(balances).balanced);
});

test('canonical JSON is key-order independent', () => {
  assert.equal(canonical({ b: 1, a: [2, { d: 1, c: 2 }] }), canonical({ a: [2, { c: 2, d: 1 }], b: 1 }));
});

test('circuit breaker escalates on bad metrics and needs stronger metrics to recover (hysteresis)', () => {
  const base = { margin: 0.5, runwayCycles: 100, unknownExposure: 0, cash: 10_000 };
  assert.equal(nextBreakerState('normal', base), 'normal');
  assert.equal(nextBreakerState('normal', { ...base, margin: 0.05 }), 'conserve');
  assert.equal(nextBreakerState('conserve', { ...base, margin: 0.15 }), 'conserve', 'stays conserved between enter and exit thresholds');
  assert.equal(nextBreakerState('conserve', { ...base, margin: 0.25 }), 'normal');
  assert.equal(nextBreakerState('normal', { ...base, runwayCycles: 2 }), 'restricted');
  assert.equal(nextBreakerState('restricted', { ...base, margin: -0.4 }), 'restricted');
  assert.equal(nextBreakerState('normal', { ...base, unknownExposure: DEFAULT_BREAKER.maxUnknownExposure + 1 }), 'frozen');
  assert.equal(nextBreakerState('normal', { ...base, cash: 0 }), 'frozen');
});

test('market execution is deterministic, bounded by quote, and refunds never exceed revenue', () => {
  const task = quoteTask({ profile: PROFILES['Market research'], scenario: SCENARIOS.normal });
  for (let i = 0; i < 500; i++) {
    const r = executeTask(task, `seed-${i}`);
    assert.deepEqual(r, executeTask(task, `seed-${i}`));
    if (r.outcome !== 'unknown') { assert.ok(r.actualCost <= task.maxCost); assert.ok(r.refund <= r.revenue); }
  }
});

test('candidate evaluation rejects price-elastic overpricing and benchmark validates inputs', () => {
  const r = evaluateCandidate({ strategy: 'Content studio', candidate: { priceFactor: 1.25, costFactor: 1, qualityDelta: 0 } });
  assert.equal(r.passed, false);
  assert.ok(r.reasons.length);
  const agents = [{ id: 'a', name: 'A', strategy: 'Market research', params: { priceFactor: 1, costFactor: 1, qualityDelta: 0 }, balance: 100_000, version: 1 }];
  const b = runBenchmark({ agents, shock: 'cost-spike', cycles: 60, seeds: 3 });
  assert.equal(b.results.length, 1);
  assert.ok(b.results[0].survivalRate >= 0 && b.results[0].survivalRate <= 1);
  assert.deepEqual(b, runBenchmark({ agents, shock: 'cost-spike', cycles: 60, seeds: 3 }));
  assert.throws(() => runBenchmark({ agents, cycles: 5 }), /Cycles/);
  assert.throws(() => runBenchmark({ agents, shock: 'meteor' }), /Shock/);
});

test('permission matrix fails closed', () => {
  assert.equal(authorizeAction({ kind: 'user', role: 'owner' }, 'nope').status, 404);
  assert.equal(authorizeAction({ kind: 'user', role: 'superuser' }, 'plan').ok, false);
  assert.equal(authorizeAction({ kind: 'agent', role: 'owner' }, 'pause').ok, false);
  assert.equal(authorizeAction({ kind: 'user', role: 'operator' }, 'approve').ok, true);
  assert.equal(authorizeAction({ kind: 'user', role: 'auditor' }, 'freeze').ok, false);
});
