// Every route, every way in. As the owner: with real ids and unknown ids, and with empty, malformed and
// oversized bodies. As a viewer and with no session: refused exactly where the OpenAPI spec says.
// No request may cause a server error (5xx). Routes that end the session or freeze the workspace run last.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp } from './app.js';
import { createStore } from './store.js';
import { createRuntime } from './runtime.js';

const spec = JSON.parse(readFileSync(new URL('../docs/openapi.json', import.meta.url), 'utf8'));
const RANK = { public: 0, viewer: 1, auditor: 2, operator: 3, owner: 4 };
const LAST = ['/api/auth/logout', '/api/auth/password', '/api/auth/sessions/end-others', '/api/freeze', '/api/unfreeze'];
const ONCE = ['/api/auth/setup', '/api/auth/register'];
const ops = Object.entries(spec.paths)
  .flatMap(([path, v]) => Object.entries(v).map(([method, op]) => ({ method: method.toUpperCase(), path, role: op['x-autonomix-role'] })))
  .sort((a, b) => LAST.indexOf(a.path) - LAST.indexOf(b.path));
const PASSWORD = 'sweep-owner-password-1';
const BODIES = [undefined, {}, { amount: -5, name: '', role: 'god', cycles: 9999, email: 'not-an-email', code: 12 },
  { amount: 'x'.repeat(4000), toTier: null, scenario: ['x'], disabled: 'yes', tier: { a: 1 } }];

async function server(fn) {
  const store = createStore(':memory:');
  const runtime = createRuntime({ store });
  const srv = createApp({ store, runtime, config: { allowSignup: true } }).listen(0, '127.0.0.1');
  await new Promise(resolve => srv.once('listening', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, body, cookie) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined || method === 'GET' ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* CSV, Markdown or Prometheus text */ }
    return { status: res.status, json, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  try { await fn({ call }); } finally { await runtime.idle(); await new Promise(resolve => srv.close(resolve)); store.close(); }
}

async function populated(call) {
  const setup = await call('POST', '/api/auth/setup', { email: 'owner@example.com', password: PASSWORD, orgName: 'Sweep' });
  assert.equal(setup.status, 201);
  const owner = setup.cookie;
  assert.equal((await call('POST', '/api/simulate', { cycles: 6 }, owner)).status, 200);
  const people = { owner };
  for (const role of ['viewer', 'auditor', 'operator']) {
    const invite = await call('POST', '/api/users', { email: `${role}@example.com`, role }, owner);
    assert.equal(invite.status, 201);
    assert.ok(invite.json.temporaryPassword, 'the invite returns a temporary password');
    people[role] = (await call('POST', '/api/auth/login', { email: `${role}@example.com`, password: invite.json.temporaryPassword })).cookie;
    assert.ok(people[role]);
  }
  const state = (await call('GET', '/api/state', undefined, owner)).json;
  return { ...people, people, state };
}

test('no route causes a server error, whatever the caller sends', () => server(async ({ call }) => {
  const { owner, state } = await populated(call);
  const real = { id: state.agents[0].id, entryId: state.ledger?.[0]?.id ?? 'unknown', token: 'unknown-token', link: 'unknown-link' };
  const fill = (path, useReal) => path.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(useReal ? real[k] : `does-not-exist-${k}`));
  const failures = [];
  let calls = 0;
  for (const op of ops) {
    if (ONCE.includes(op.path)) continue;
    for (const useReal of [true, false]) for (const body of BODIES) {
      const res = await call(op.method, fill(op.path, useReal), body, owner);
      calls += 1;
      if (res.status >= 500) failures.push(`${op.method} ${fill(op.path, useReal)} ${JSON.stringify(body)?.slice(0, 50)} -> ${res.status} ${res.json?.error ?? ''}`);
    }
  }
  assert.ok(calls > 500, `exercised ${calls} requests`);
  assert.deepEqual(failures, []);
}));

test('without a session, every non-public route is refused with 401', () => server(async ({ call }) => {
  const { state } = await populated(call);
  const failures = [];
  for (const op of ops.filter(o => o.role !== 'public')) {
    const res = await call(op.method, op.path.replace(/\{(\w+)\}/g, state.agents[0].id), {});
    if (res.status !== 401) failures.push(`${op.method} ${op.path} -> ${res.status}`);
  }
  assert.deepEqual(failures, []);
}));

for (const role of ['viewer', 'auditor', 'operator', 'owner']) {
  test(`${role}: refused exactly the routes the spec marks above ${role}`, () => server(async ({ call }) => {
    const { people, state } = await populated(call);
    const failures = [];
    for (const op of ops.filter(o => o.role !== 'public' && !LAST.includes(o.path))) {
      const res = await call(op.method, op.path.replace(/\{(\w+)\}/g, state.agents[0].id), {}, people[role]);
      const refused = res.status === 403;
      if (refused !== RANK[op.role] > RANK[role]) failures.push(`${op.method} ${op.path} (${op.role}) -> ${res.status} ${res.json?.error ?? ''}`);
    }
    assert.deepEqual(failures, []);
  }));
}
