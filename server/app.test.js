import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from './app.js';
import { createStore } from './store.js';
import { createRuntime } from './runtime.js';

const PASSWORD = 'correct-horse-battery';

async function fixture(fn, { config = {}, path = ':memory:', adapter } = {}) {
  const store = createStore(path);
  const runtime = createRuntime({ store, ...(adapter ? { adapter } : {}) });
  const server = createApp({ store, runtime, config }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = (cookie = '') => {
    const c = {
      cookie,
      async req(method, path, body, headers = {}) {
        const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(c.cookie ? { cookie: c.cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
        const set = res.headers.get('set-cookie'); if (set) c.cookie = set.split(';')[0];
        return res;
      },
      get: (path, headers) => c.req('GET', path, undefined, headers),
      post: (path, body = {}, headers) => c.req('POST', path, body, headers),
      json: async (method, path, body) => (await c.req(method, path, body)).json(),
    };
    return c;
  };
  try { await fn({ base, client, store, runtime }); } finally { await runtime.idle(); await new Promise(resolve => server.close(resolve)); store.close(); }
}

async function owner(client) {
  const c = client();
  const res = await c.post('/api/auth/setup', { email: 'owner@example.com', password: PASSWORD, orgName: 'Acme' });
  assert.equal(res.status, 201);
  return c;
}

test('first-run setup creates exactly one owner; everything else requires authentication', () => fixture(async ({ client }) => {
  const anon = client();
  assert.equal((await anon.json('GET', '/api/auth/status')).needsSetup, true);
  assert.equal((await anon.get('/api/state')).status, 401);
  assert.equal((await anon.post('/api/simulate')).status, 401);
  assert.equal((await anon.post('/api/auth/setup', { email: 'x@example.com', password: 'short' })).status, 400);
  const c = await owner(client);
  assert.equal((await anon.post('/api/auth/setup', { email: 'x@example.com', password: PASSWORD })).status, 409);
  const status = await c.json('GET', '/api/auth/status');
  assert.equal(status.user.role, 'owner');
  assert.equal(status.org.name, 'Acme');
  assert.equal((await c.get('/api/state')).status, 200);
  assert.equal((await c.post('/api/auth/logout')).status, 200);
  c.cookie = '';
  assert.equal((await c.get('/api/state')).status, 401);
  assert.equal((await anon.post('/api/auth/login', { email: 'owner@example.com', password: 'wrong-password!' })).status, 401);
  assert.equal((await anon.post('/api/auth/login', { email: 'OWNER@example.com', password: PASSWORD })).status, 200);
  assert.equal((await anon.get('/api/state')).status, 200);
}));

test('API mutations validate input, persist, and leave state unchanged on rejection', () => fixture(async ({ client }) => {
  const c = await owner(client);
  const initial = await c.json('GET', '/api/state');
  const bad = await c.post('/api/agents', { name: 'Bad', strategy: 'Test', budget: 1.5, dailyLimit: 1 });
  assert.equal(bad.status, 400);
  const after = await c.json('GET', '/api/state');
  assert.deepEqual(after.agents.map(a => a.balance), initial.agents.map(a => a.balance));
  assert.equal(after.treasury.balance, initial.treasury.balance);
  const created = await (await c.post('/api/agents', { name: 'Tester', strategy: 'Data analysis', budget: 10_000, dailyLimit: 5_000 })).json();
  assert.equal(created.summary.totalBalance, initial.summary.totalBalance);
  const agent = created.agents.at(-1);
  assert.equal((await c.post(`/api/agents/${agent.id}/pause`)).status, 200);
  const ran = await (await c.post('/api/simulate', { cycles: 3 })).json();
  assert.equal(ran.tick, 3);
  assert.equal(ran.agents.at(-1).spentToday, 0);
  assert.ok(ran.summary.reconciled && ran.summary.ledgerBalanced);
  assert.equal((await c.post('/api/simulate', { scenario: 'meteor' })).status, 400);
  assert.equal((await c.post('/api/simulate', { cycles: 51 })).status, 400);
  const prop = ran.proposals.find(p => p.title === 'Batch research requests');
  assert.equal((await c.post(`/api/proposals/${prop.id}/approve`)).status, 409);
  assert.equal((await c.post(`/api/proposals/${prop.id}/evaluate`)).status, 200);
  assert.equal((await c.post(`/api/proposals/${prop.id}/approve`)).status, 200);
  assert.equal((await c.post(`/api/proposals/${prop.id}/approve`)).status, 409);
}));

test('roles are enforced server-side and API keys cannot hold owner authority', () => fixture(async ({ client }) => {
  const c = await owner(client);
  const invited = await (await c.post('/api/users', { email: 'viewer@example.com', role: 'viewer' })).json();
  assert.ok(invited.temporaryPassword);
  const v = client();
  assert.equal((await v.post('/api/auth/login', { email: 'viewer@example.com', password: invited.temporaryPassword })).status, 200);
  assert.equal((await v.get('/api/state')).status, 200);
  assert.equal((await v.post('/api/simulate')).status, 403);
  assert.equal((await v.post('/api/freeze')).status, 403);
  assert.equal((await v.get('/api/audit')).status, 403);
  assert.equal((await v.get('/api/users')).status, 403);
  assert.equal((await c.post('/api/api-keys', { name: 'ci', role: 'owner' })).status, 400);
  const key = await (await c.post('/api/api-keys', { name: 'ci', role: 'operator' })).json();
  const k = client();
  const auth = { authorization: `Bearer ${key.key}` };
  assert.equal((await k.req('POST', '/api/simulate', {}, auth)).status, 200);
  assert.equal((await k.req('POST', '/api/settings', { reserveFloor: 1 }, auth)).status, 403);
  assert.equal((await c.post(`/api/api-keys/${key.id}/revoke`)).status, 200);
  assert.equal((await k.req('POST', '/api/simulate', {}, auth)).status, 401);
  const users = await c.json('GET', '/api/users');
  const me = users.find(u => u.role === 'owner');
  assert.equal((await c.req('PATCH', `/api/users/${me.id}`, { role: 'viewer' })).status, 409);
  const viewer = users.find(u => u.role === 'viewer');
  assert.equal((await c.req('PATCH', `/api/users/${viewer.id}`, { disabled: true })).status, 200);
  assert.equal((await v.get('/api/state')).status, 401, 'disabling a user ends their sessions');
}));

test('organizations are isolated tenants', () => fixture(async ({ client }) => {
  const a = await owner(client);
  const b = client();
  assert.equal((await b.post('/api/auth/register', { email: 'b@example.com', password: PASSWORD, orgName: 'Beta' })).status, 201);
  await a.post('/api/agents', { name: 'OnlyInA', strategy: 'Data analysis', budget: 10_000, dailyLimit: 1_000 });
  const stateB = await b.json('GET', '/api/state');
  assert.ok(!stateB.agents.some(x => x.name === 'OnlyInA'));
  const agentA = (await a.json('GET', '/api/state')).agents.find(x => x.name === 'OnlyInA');
  assert.equal((await b.post(`/api/agents/${agentA.id}/pause`)).status, 404);
  assert.ok(!(await b.json('GET', '/api/journal?limit=500')).some(e => e.agentId === agentA.id));
}, { config: { allowSignup: true } }));

test('signup is disabled unless configured; login is rate limited', () => fixture(async ({ client }) => {
  await owner(client);
  const x = client();
  assert.equal((await x.post('/api/auth/register', { email: 'b@example.com', password: PASSWORD })).status, 403);
  let last;
  for (let i = 0; i < 4; i++) last = await x.post('/api/auth/login', { email: 'owner@example.com', password: 'nope-nope-nope' });
  assert.equal(last.status, 429);
}, { config: { loginMax: 3 } }));

test('emergency stop, grants and journal reversal through the API', () => fixture(async ({ client }) => {
  const c = await owner(client);
  assert.equal((await c.post('/api/freeze', { reason: 'drill' })).status, 200);
  assert.equal((await c.post('/api/simulate')).status, 423);
  assert.equal((await c.post('/api/unfreeze', {})).status, 400);
  assert.equal((await c.post('/api/unfreeze', { reason: 'drill complete' })).status, 200);
  const refused = await c.post('/api/agents/agent-atlas/grants', { toTier: 1 });
  assert.equal(refused.status, 409);
  assert.ok((await refused.json()).details.report.reasons.length);
  await c.post('/api/simulate', { cycles: 40 });
  const eligible = (await c.json('GET', '/api/state')).agents.find(a => a.autonomy.decision === 'eligible');
  assert.ok(eligible, 'at least one agent earns T1 eligibility after 40 cycles');
  const report = await c.json('GET', `/api/agents/${eligible.id}/autonomy`);
  assert.equal(report.decision, 'eligible');
  assert.equal((await c.post(`/api/agents/${eligible.id}/grants`, { toTier: 1, expiresInDays: 14 })).status, 200);
  const funded = await (await c.post('/api/treasury/fund', { amount: 100_000 })).json();
  const entry = funded.ledger.find(e => e.type === 'fund' && e.reversible);
  assert.equal((await c.post(`/api/journal/${entry.id}/reverse`)).status, 200);
  assert.equal((await c.post(`/api/journal/${entry.id}/reverse`)).status, 409);
  assert.equal((await c.post('/api/journal/missing/reverse')).status, 404);
}));

test('audit chain verifies, exports, and detects tampering', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'autonomix-audit-'));
  const path = join(dir, 'db.sqlite');
  try {
    await fixture(async ({ client }) => {
      const c = await owner(client);
      await c.post('/api/simulate', { cycles: 5 });
      const verify = await c.json('GET', '/api/audit/verify');
      assert.equal(verify.ok, true, JSON.stringify(verify));
      assert.ok(verify.journal.count > 10);
      const csv = await (await c.get('/api/journal/export.csv')).text();
      assert.match(csv.split('\n')[0], /seq,entry_id/);
      const evidence = await c.json('GET', '/api/audit/export.json');
      assert.equal(evidence.journal.length, verify.journal.count);
      const metrics = await (await c.get('/api/metrics')).text();
      assert.match(metrics, /autonomix_cycles_total 5/);
      // Tamper with history out-of-band.
      const raw = new DatabaseSync(path);
      raw.exec('DROP TRIGGER journal_append_only_u');
      raw.exec(`UPDATE journal SET body = replace(body, '"memo":"Initial simulated owner capital"', '"memo":"edited"') WHERE seq = 1`);
      raw.close();
      const tampered = await c.json('GET', '/api/audit/verify');
      assert.equal(tampered.ok, false);
      assert.equal(tampered.journal.brokenAtSeq, 1);
    }, { path });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('append-only tables reject in-place edits', () => {
  const store = createStore(':memory:');
  try {
    store.setupOwner({ email: 'o@example.com', password: PASSWORD });
    // Access through a backup copy to prove the triggers exist in the schema.
    const dir = mkdtempSync(join(tmpdir(), 'autonomix-ao-'));
    const file = join(dir, 'b.sqlite');
    store.backup(file);
    const raw = new DatabaseSync(file);
    assert.throws(() => raw.exec('DELETE FROM journal'), /append-only/);
    assert.throws(() => raw.exec("UPDATE audit SET type = 'x'"), /append-only/);
    raw.close(); rmSync(dir, { recursive: true, force: true });
  } finally { store.close(); }
});

test('state persists across restarts and interrupted dispatches recover as unknown, never released', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'autonomix-'));
  const path = join(dir, 'state.sqlite');
  try {
    let store = createStore(path);
    const user = store.setupOwner({ email: 'o@example.com', password: PASSWORD });
    const actor = { kind: 'user', role: 'owner', id: user.id, label: user.email };
    const s = store.dispatch(user.orgId, 'plan', {}, actor);
    const intentId = s.lastPlan.intentIds[0];
    store.dispatch(user.orgId, 'dispatch', { intentId }, actor); // crash happens after this
    const before = store.get(user.orgId);
    store.close();
    store = createStore(path);
    assert.deepEqual(store.get(user.orgId).summary.reserved, before.summary.reserved);
    const runtime = createRuntime({ store });
    assert.ok(runtime.recover() >= 1);
    const intent = store.raw(user.orgId).intents.find(i => i.id === intentId);
    assert.equal(intent.status, 'unknown');
    assert.ok(store.get(user.orgId).summary.unknownExposure > 0);
    await runtime.reconcile(user.orgId, actor);
    assert.equal(store.get(user.orgId).summary.unknownExposure, 0);
    assert.ok(store.verify(user.orgId).ok);
    store.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('adapter timeouts are recorded as unknown outcomes', () => fixture(async ({ client }) => {
  const c = await owner(client);
  const s = await (await c.post('/api/simulate')).json();
  assert.ok(s.summary.unknownExposure > 0 || s.intents.some(i => i.outcome === 'unknown' || i.status === 'unknown'));
}, { adapter: { name: 'hanging', live: false, timeoutMs: 20, execute: () => new Promise(() => {}), lookup: () => new Promise(() => {}) } }));

test('API refuses cross-origin writes, malformed bodies and unknown routes', () => fixture(async ({ base, client }) => {
  const c = await owner(client);
  assert.equal((await c.post('/api/simulate', {}, { origin: 'https://untrusted.example' })).status, 403);
  assert.equal((await c.post('/api/simulate', {}, { origin: 'null' })).status, 403);
  assert.equal((await c.post('/api/simulate', {}, { origin: base })).status, 200);
  assert.equal((await c.post('/api/agents/missing/pause')).status, 404);
  assert.equal((await c.get('/api/missing')).status, 404);
  const badJson = await fetch(base + '/api/agents', { method: 'POST', headers: { 'content-type': 'application/json', cookie: c.cookie }, body: '{' });
  assert.equal(badJson.status, 400);
  assert.equal((await c.post('/api/agents', { name: 'x'.repeat(40_000) })).status, 413);
  const health = await (await c.get('/api/health')).json();
  assert.equal(health.status, 'ok');
  const res = await c.get('/api/state');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.ok(res.headers.get('x-request-id'));
}));

test('benchmark lab runs deterministic shocks over current agents', () => fixture(async ({ client }) => {
  const c = await owner(client);
  const r = await c.json('POST', '/api/benchmarks', { shock: 'outage', cycles: 60, seeds: 3 });
  assert.equal(r.results.length, 3);
  assert.match(r.disclosure, /do not establish live/);
  assert.equal((await c.post('/api/benchmarks', { cycles: 99999 })).status, 400);
}));
