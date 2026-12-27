// v1.5 over HTTP: account recovery (recovery codes, owner-led resets), session management,
// and identity changes recorded in the hash-chained audit trail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app.js';
import { createStore } from './store.js';
import { createRuntime } from './runtime.js';
import { hotp, counterAt } from '../adapters/identity/totp.js';
import { authorizeAction } from '../core/permissions.js';
import { createEngine } from '../core/engine.js';

const PASSWORD = 'correct-horse-battery';

async function fixture(fn) {
  const store = createStore(':memory:');
  const runtime = createRuntime({ store });
  const server = createApp({ store, runtime }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = (agent = 'test-agent') => {
    const c = {
      cookie: '',
      async req(method, path, body, headers = {}) {
        const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'user-agent': agent, ...(c.cookie ? { cookie: c.cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
        const set = res.headers.get('set-cookie'); if (set) c.cookie = set.split(';')[0];
        return res;
      },
      post: (path, body = {}) => c.req('POST', path, body),
      json: async (method, path, body) => { const res = await c.req(method, path, body); const data = await res.json(); if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status, data }); return data; },
      login: (email, password, code) => c.req('POST', '/api/auth/login', { email, password, ...(code === undefined ? {} : { code }) }),
    };
    return c;
  };
  const owner = client('owner-laptop');
  assert.equal((await owner.post('/api/auth/setup', { email: 'owner@example.com', password: PASSWORD, orgName: 'Acme' })).status, 201);
  const orgId = (await owner.json('GET', '/api/auth/status')).org.id;
  const securityEvents = () => store.auditAll(orgId).filter(r => r.type === 'security').map(r => r.data.event);
  try { await fn({ owner, client, store, orgId, securityEvents }); } finally { await runtime.idle(); await new Promise(resolve => server.close(resolve)); store.close(); }
}

async function turnOnTwoFactor(c) {
  const setup = await c.json('POST', '/api/auth/2fa/setup');
  const r = await c.json('POST', '/api/auth/2fa/enable', { code: hotp(setup.secret, counterAt()) });
  return { secret: setup.secret, codes: r.recoveryCodes, user: r.user };
}

test('recovery codes: ten shown once, each signs in once, and a new set retires the old one', () => fixture(async ({ owner, client, store, orgId, securityEvents }) => {
  const { codes, user, secret } = await turnOnTwoFactor(owner);
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const c of codes) assert.match(c, /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
  assert.equal(user.recoveryCodesLeft, 10);
  assert.equal(JSON.stringify(store.listUsers(orgId)).includes(codes[0]), false);

  const phone = client('phone');
  assert.equal((await phone.login('owner@example.com', PASSWORD)).status, 401, 'a code is still required');
  assert.equal((await phone.login('owner@example.com', PASSWORD, 'aaaa-bbbb-cccc-dddd')).status, 401, 'an unknown recovery code is refused');
  // Case and separators do not matter.
  const signedIn = await phone.login('owner@example.com', PASSWORD, codes[0].toUpperCase().replace(/-/g, ' '));
  assert.equal(signedIn.status, 200);
  assert.equal((await signedIn.json()).user.recoveryCodesLeft, 9);
  assert.equal((await client().login('owner@example.com', PASSWORD, codes[0])).status, 401, 'a recovery code works once');

  // A new set needs the password, and the old codes stop working.
  assert.equal((await owner.post('/api/auth/2fa/recovery-codes', { password: 'not-the-password' })).status, 403);
  const fresh = await owner.json('POST', '/api/auth/2fa/recovery-codes', { password: PASSWORD });
  assert.equal(fresh.recoveryCodes.length, 10);
  assert.equal((await client().login('owner@example.com', PASSWORD, codes[1])).status, 401);
  assert.equal((await client().login('owner@example.com', PASSWORD, fresh.recoveryCodes[3])).status, 200);

  // Turning two-factor off removes every code; turning it back on issues a new set.
  await owner.json('POST', '/api/auth/2fa/disable', { password: PASSWORD, code: hotp(secret, counterAt() + 1) });
  const again = await turnOnTwoFactor(owner);
  assert.equal((await client().login('owner@example.com', PASSWORD, fresh.recoveryCodes[4])).status, 401);
  assert.equal((await client().login('owner@example.com', PASSWORD, again.codes[0])).status, 200);
  assert.deepEqual(securityEvents(), ['two-factor-on', 'recovery-code-used', 'recovery-codes-created', 'recovery-code-used', 'two-factor-off', 'two-factor-on', 'recovery-code-used']);
  assert.equal(store.verify(orgId).ok, true, 'audit chain still verifies');
}));

test('sessions: people see their own sign-ins and can end the others, never the one they are using', () => fixture(async ({ owner, client, securityEvents }) => {
  const phone = client('phone-browser');
  assert.equal((await phone.login('owner@example.com', PASSWORD)).status, 200);
  const tablet = client('tablet-browser');
  assert.equal((await tablet.login('owner@example.com', PASSWORD)).status, 200);

  const { sessions } = await owner.json('GET', '/api/auth/sessions');
  assert.equal(sessions.length, 3);
  assert.equal(sessions.filter(s => s.current).length, 1);
  assert.equal(sessions.find(s => s.current).userAgent, 'owner-laptop');
  for (const s of sessions) assert.match(s.id, /^[0-9a-f]{16}$/);
  const phoneSession = sessions.find(s => s.userAgent === 'phone-browser');
  const current = sessions.find(s => s.current);

  assert.equal((await owner.post(`/api/auth/sessions/${current.id}/end`)).status, 404, 'the current session is not ended here');
  assert.equal((await owner.post('/api/auth/sessions/zz/end')).status, 404);
  assert.deepEqual(await owner.json('POST', `/api/auth/sessions/${phoneSession.id}/end`), { ended: 1 });
  assert.equal((await phone.req('GET', '/api/state')).status, 401, 'the ended session no longer works');
  assert.equal((await tablet.req('GET', '/api/state')).status, 200);

  // Another person cannot end someone else's session by id.
  const admin = await owner.json('POST', '/api/users', { email: 'ops@example.com', role: 'operator' });
  const ops = client('ops');
  assert.equal((await ops.login('ops@example.com', admin.temporaryPassword)).status, 200);
  const tabletId = (await owner.json('GET', '/api/auth/sessions')).sessions.find(s => s.userAgent === 'tablet-browser').id;
  assert.equal((await ops.post(`/api/auth/sessions/${tabletId}/end`)).status, 404);
  assert.equal((await tablet.req('GET', '/api/state')).status, 200);

  assert.deepEqual(await owner.json('POST', '/api/auth/sessions/end-others'), { ended: 1 });
  assert.equal((await tablet.req('GET', '/api/state')).status, 401);
  assert.equal((await owner.req('GET', '/api/state')).status, 200, 'the session in use survives');
  assert.deepEqual(await owner.json('POST', '/api/auth/sessions/end-others'), { ended: 0 });
  assert.deepEqual(securityEvents(), ['sessions-revoked', 'member-added', 'sessions-revoked']);
}));

test('owner-led recovery: a temporary password, or removing a lost authenticator; never for yourself, never by API key', () => fixture(async ({ owner, client, orgId, securityEvents, store }) => {
  const invite = await owner.json('POST', '/api/users', { email: 'ana@example.com', role: 'owner' });
  const ana = client('ana');
  assert.equal((await ana.login('ana@example.com', invite.temporaryPassword)).status, 200);
  await ana.json('POST', '/api/auth/password', { current: invite.temporaryPassword, next: 'ana-new-password' });
  await ana.login('ana@example.com', 'ana-new-password');
  await turnOnTwoFactor(ana);

  const me = (await owner.json('GET', '/api/users')).find(u => u.email === 'owner@example.com');
  const anaId = (await owner.json('GET', '/api/users')).find(u => u.email === 'ana@example.com').id;
  assert.equal((await owner.post(`/api/users/${me.id}/reset-password`)).status, 409);
  assert.equal((await owner.post(`/api/users/${me.id}/reset-2fa`)).status, 409);
  assert.equal((await owner.post('/api/users/nobody/reset-password')).status, 404);

  // Ana lost her phone and her recovery codes: another owner removes two-factor and her sessions end.
  const reset = await owner.json('POST', `/api/users/${anaId}/reset-2fa`);
  assert.equal(reset.user.twoFactor, false);
  assert.equal((await ana.req('GET', '/api/state')).status, 401);
  assert.equal((await owner.post(`/api/users/${anaId}/reset-2fa`)).status, 409, 'nothing left to reset');
  assert.equal((await client().login('ana@example.com', 'ana-new-password')).status, 200, 'password alone works until she turns two-factor on again');

  // Forgotten password: a temporary one, the old one stops working.
  const pw = await owner.json('POST', `/api/users/${anaId}/reset-password`);
  assert.equal(typeof pw.temporaryPassword, 'string');
  assert.equal((await client().login('ana@example.com', 'ana-new-password')).status, 401);
  assert.equal((await client().login('ana@example.com', pw.temporaryPassword)).status, 200);

  // A non-owner cannot reset anyone; an API key cannot either, even an operator one.
  const viewerInvite = await owner.json('POST', '/api/users', { email: 'vic@example.com', role: 'viewer' });
  const vic = client('vic');
  await vic.login('vic@example.com', viewerInvite.temporaryPassword);
  assert.equal((await vic.post(`/api/users/${anaId}/reset-password`)).status, 403);
  const key = await owner.json('POST', '/api/api-keys', { name: 'ci', role: 'operator' });
  assert.equal((await client().req('POST', `/api/users/${anaId}/reset-password`, {}, { authorization: `Bearer ${key.key}` })).status, 403);

  // Every step is in the audit chain, in order, with who did it.
  const events = securityEvents();
  assert.deepEqual(events, ['member-added', 'password-changed', 'two-factor-on', 'two-factor-reset', 'password-reset', 'member-added', 'api-key-created']);
  const records = store.auditAll(orgId).filter(r => r.type === 'security');
  assert.equal(records.find(r => r.data.event === 'two-factor-reset').actor, 'owner@example.com');
  assert.equal(records.find(r => r.data.event === 'two-factor-on').actor, 'ana@example.com');
  assert.equal(JSON.stringify(records).includes(pw.temporaryPassword), false, 'no secret is ever written to the audit chain');
  assert.equal(JSON.stringify(records).includes(key.key), false);
  assert.equal(store.verify(orgId).ok, true);
}));

test('membership changes are audited only when something changes, and the last owner is still protected', () => fixture(async ({ owner, securityEvents }) => {
  const invite = await owner.json('POST', '/api/users', { email: 'bo@example.com', role: 'viewer' });
  const id = invite.user.id;
  await owner.json('PATCH', `/api/users/${id}`, { role: 'viewer' });
  await owner.json('PATCH', `/api/users/${id}`, { role: 'operator' });
  await owner.json('PATCH', `/api/users/${id}`, { disabled: true });
  await owner.json('PATCH', `/api/users/${id}`, { disabled: true });
  await owner.json('PATCH', `/api/users/${id}`, { disabled: false });
  const keys = await owner.json('POST', '/api/api-keys', { name: 'deploy', role: 'viewer' });
  await owner.json('POST', `/api/api-keys/${keys.id}/revoke`);
  assert.deepEqual(securityEvents(), ['member-added', 'role-changed', 'member-disabled', 'member-enabled', 'api-key-created', 'api-key-revoked']);
  // A refused change writes nothing: the transaction rolls back with it.
  const me = (await owner.json('GET', '/api/users')).find(u => u.email === 'owner@example.com');
  await owner.json('PATCH', `/api/users/${id}`, { role: 'owner' });
  await owner.json('PATCH', `/api/users/${id}`, { disabled: true });
  assert.equal((await owner.req('PATCH', `/api/users/${me.id}`, { role: 'viewer' })).status, 409);
  assert.deepEqual(securityEvents().slice(-2), ['role-changed', 'member-disabled']);
}));

test('only the identity store can write access records, and it can write nothing else', () => {
  assert.equal(authorizeAction({ kind: 'identity' }, 'recordAccess').ok, true);
  assert.equal(authorizeAction({ kind: 'identity' }, 'fund').ok, false);
  assert.equal(authorizeAction({ kind: 'identity' }, 'issueGrant').ok, false);
  for (const actor of [{ kind: 'user', role: 'owner' }, { kind: 'system' }, { kind: 'agent' }, { kind: 'provider' }, { kind: 'customer', jobId: 'x' }, { kind: 'public' }]) {
    assert.equal(authorizeAction(actor, 'recordAccess').ok, false, `${actor.kind} must not forge access records`);
  }
  let n = 0;
  const engine = createEngine({ now: () => '2026-12-25T00:00:00.000Z', id: () => `id-${++n}` });
  const { state } = engine.initialize();
  const identity = { kind: 'identity', label: 'owner@example.com' };
  assert.throws(() => engine.mutate(state, 'recordAccess', { event: 'free-text', target: 'x' }, identity), /Unknown access event/);
  // Fields outside the fixed list (a password, a code) are dropped, never recorded.
  const r = engine.mutate(state, 'recordAccess', { event: 'password-changed', target: 'a@example.com', password: 'hunter2-secret', code: '123456' }, identity);
  assert.equal(r.journal.length, 0, 'access records never touch the ledger');
  assert.deepEqual(r.audit[0].data, { event: 'password-changed', target: 'a@example.com' });
  assert.equal(r.audit[0].type, 'security');
});

test('a v4 database upgrades in place: existing people and sign-ins keep working', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createHash } = await import('node:crypto');
  const { MIGRATIONS, hashPassword, createStore: openStore } = await import('../adapters/persistence/sqlite-store.js');
  const dir = mkdtempSync(join(tmpdir(), 'autonomix-v4-'));
  const path = join(dir, 'v4.sqlite');
  try {
    // Build the schema exactly as 1.4 left it, with one person and one live session.
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    MIGRATIONS.slice(0, 4).forEach((m, i) => { m(db); db.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(i + 1, '2026-12-01T00:00:00Z'); });
    db.prepare('INSERT INTO orgs VALUES (?, ?, ?)').run('org-1', 'Old Co', '2026-12-01T00:00:00Z');
    db.prepare('INSERT INTO users (id, org_id, email, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('u-1', 'org-1', 'old@example.com', 'Old', 'owner', hashPassword(PASSWORD), '2026-12-01T00:00:00Z');
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(createHash('sha256').update('old-token').digest('hex'), 'u-1', Date.now() + 60_000, '2026-12-01T00:00:00Z');
    db.close();

    const store = openStore(path);
    try {
      const user = store.sessionUser('old-token');
      assert.equal(user.email, 'old@example.com', 'a session from before the upgrade still works');
      assert.equal(user.recoveryCodesLeft, 0);
      const [s] = store.listSessions('u-1', 'old-token');
      assert.equal(s.current, true);
      assert.equal(s.userAgent, null);
      assert.ok(s.lastSeenAt, 'the first request after the upgrade records activity');
      assert.ok(store.authenticate('old@example.com', PASSWORD).user);
    } finally { store.close(); }
    const check = new DatabaseSync(path);
    assert.deepEqual(check.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(r => r.version), [1, 2, 3, 4, 5, 6]);
    check.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
