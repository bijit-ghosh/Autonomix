// Compatibility facade tests: legacy seedState/mutate/present callers keep working.
import test from 'node:test';
import assert from 'node:assert/strict';
import { seedState, mutate, present } from './economy.js';

test('legacy facade seeds a reconciled workspace', () => {
  const s = present(seedState());
  assert.equal(s.summary.totalBalance, s.treasury.initialBalance + s.summary.netProfit);
  assert.ok(s.summary.ledgerBalanced);
});
test('legacy simulate action runs a full reserved cycle and keeps capital reconciled', () => {
  let s = seedState();
  for (let i = 0; i < 5; i++) s = mutate(s, 'simulate');
  const v = present(s);
  assert.equal(v.tick, 5);
  assert.ok(v.summary.reconciled);
  assert.ok(v.ledger.some(e => e.type === 'usage'));
});
test('unknown scenarios are rejected atomically', () => {
  for (const scenario of ['chaos', '', null, '__proto__', 'constructor']) assert.throws(() => mutate(seedState(), 'simulate', { scenario }), /Scenario must be one of/);
});
test('legacy create/pause/resume actions keep their API behavior', () => {
  let s = mutate(seedState(), 'create', { name: 'Test', strategy: 'Research', budget: 10_000, dailyLimit: 1000 });
  const agent = s.agents.at(-1);
  s = mutate(s, 'pause', { id: agent.id });
  assert.throws(() => mutate(s, 'pause', { id: agent.id }), /already paused/);
  s = mutate(s, 'resume', { id: agent.id });
  assert.equal(present(s).agents.at(-1).status, 'active');
});
