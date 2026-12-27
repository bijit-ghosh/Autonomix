// Password reset by email: offered only with a real mailer, reveals nothing about who has an account,
// links work once and expire, two-factor stays on, and every step is in the audit chain without the token.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from './app.js';
import { createStore } from './store.js';
import { createRuntime } from './runtime.js';
import { hotp, counterAt } from '../adapters/identity/totp.js';

const PASSWORD = 'original-password-1';

function liveMailer() {
  const sent = [];
  return { sent, mailer: { name: 'test-mailer', live: true, host: 'mail.test', async send(m) { sent.push(m); return { outcome: 'sent', providerId: `m${sent.length}` }; } } };
}

async function fixture(fn, { mail = true, config = {}, path = ':memory:' } = {}) {
  const store = createStore(path);
  const box = liveMailer();
  const runtime = createRuntime({ store, ...(mail ? { mailer: box.mailer, publicUrl: 'https://app.example.com/' } : {}) });
  const server = createApp({ store, runtime, config }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, cookie) => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const settle = () => new Promise(resolve => setTimeout(resolve, 30));
  try {
    const setup = await call('POST', '/api/auth/setup', { email: 'owner@example.com', password: PASSWORD, orgName: 'Acme', name: 'Ada' });
    assert.equal(setup.status, 201);
    await fn({ call, store, sent: box.sent, owner: setup.cookie, settle });
  } finally { await runtime.idle(); await new Promise(resolve => server.close(resolve)); store.close(); }
}
const tokenOf = mail => mail.text.match(/https:\/\/app\.example\.com\/reset#([A-Za-z0-9_-]+)/)[1];

test('without a real email service the feature is off and says so', () => fixture(async ({ call }) => {
  assert.equal((await call('GET', '/api/auth/status')).json.passwordResetByEmail, false);
  const r = await call('POST', '/api/auth/forgot', { email: 'owner@example.com' });
  assert.equal(r.status, 404);
  assert.match(r.json.error, /not set up/);
}, { mail: false }));

test('a reset link sets a new password once, ends every session, and is audited without the token', () => fixture(async ({ call, sent, owner, settle }) => {
  assert.equal((await call('GET', '/api/auth/status')).json.passwordResetByEmail, true);
  const known = await call('POST', '/api/auth/forgot', { email: ' Owner@Example.com ' });
  const unknown = await call('POST', '/api/auth/forgot', { email: 'nobody@example.com' });
  assert.equal(known.status, 200);
  assert.deepEqual(unknown, known, 'the answer is identical whether or not the account exists');
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'owner@example.com');
  assert.match(sent[0].subject, /Reset your Autonomix password/);
  assert.match(sent[0].text, /Hello Ada/);
  const token = tokenOf(sent[0]);
  assert.ok(token.length >= 40);

  assert.equal((await call('POST', '/api/auth/reset', { token, password: 'short' })).status, 400, 'password rules apply');
  const done = await call('POST', '/api/auth/reset', { token, password: 'brand-new-password-2' });
  assert.equal(done.status, 200);
  assert.equal(done.json.twoFactor, false);
  assert.equal((await call('GET', '/api/state', undefined, owner)).status, 401, 'old sessions are signed out');
  assert.equal((await call('POST', '/api/auth/reset', { token, password: 'another-password-3' })).status, 400, 'a link works once');
  assert.equal((await call('POST', '/api/auth/login', { email: 'owner@example.com', password: PASSWORD })).status, 401);
  const login = await call('POST', '/api/auth/login', { email: 'owner@example.com', password: 'brand-new-password-2' });
  assert.equal(login.status, 200);

  const audit = (await call('GET', '/api/audit?limit=200', undefined, login.cookie)).json;
  const records = (audit.records || audit.audit || audit).filter(r => r.type === 'security');
  const events = records.map(r => r.data?.event);
  assert.ok(events.includes('password-reset-requested'));
  assert.ok(events.includes('password-reset-by-email'));
  assert.ok(!JSON.stringify(audit).includes(token), 'the token never reaches the audit log');
  assert.ok(!events.some(e => e === undefined));
}));

test('a newer request retires the older link; unknown, forged and empty tokens are refused', () => fixture(async ({ call, sent, settle }) => {
  await call('POST', '/api/auth/forgot', { email: 'owner@example.com' });
  await call('POST', '/api/auth/forgot', { email: 'owner@example.com' });
  await settle();
  assert.equal(sent.length, 2);
  const [first, second] = sent.map(tokenOf);
  assert.notEqual(first, second);
  for (const token of [first, 'x'.repeat(43), '', null, 'y'.repeat(5000), { $ne: 1 }]) {
    const r = await call('POST', '/api/auth/reset', { token, password: 'brand-new-password-2' });
    assert.equal(r.status, 400, JSON.stringify(token)?.slice(0, 20));
    assert.match(r.json.error, /not valid or has expired/);
  }
  assert.equal((await call('POST', '/api/auth/reset', { token: second, password: 'brand-new-password-2' })).status, 200);
}));

test('two-factor sign-in stays on after a reset', () => fixture(async ({ call, store, sent, settle }) => {
  const user = (await call('POST', '/api/auth/login', { email: 'owner@example.com', password: PASSWORD })).json.user;
  const { secret } = store.beginTwoFactor(user.id);
  store.enableTwoFactor(user.id, hotp(secret, counterAt()));
  await call('POST', '/api/auth/forgot', { email: 'owner@example.com' });
  await settle();
  const done = await call('POST', '/api/auth/reset', { token: tokenOf(sent[0]), password: 'brand-new-password-2' });
  assert.equal(done.json.twoFactor, true);
  const login = await call('POST', '/api/auth/login', { email: 'owner@example.com', password: 'brand-new-password-2' });
  assert.equal(login.status, 401);
  assert.equal(login.json.needsCode, true, 'a new password alone does not sign in');
}));

test('disabled members get no email, and disabling or changing a password retires an open link', () => fixture(async ({ call, sent, owner, settle }) => {
  const invite = await call('POST', '/api/users', { email: 'ops@example.com', role: 'operator' }, owner);
  await call('POST', '/api/auth/forgot', { email: 'ops@example.com' });
  await settle();
  assert.equal(sent.length, 1);
  const open = tokenOf(sent[0]);
  assert.equal((await call('PATCH', `/api/users/${invite.json.user.id}`, { disabled: true }, owner)).status, 200);
  assert.equal((await call('POST', '/api/auth/reset', { token: open, password: 'brand-new-password-2' })).status, 400, 'disabling retires the link');
  await call('POST', '/api/auth/forgot', { email: 'ops@example.com' });
  await settle();
  assert.equal(sent.length, 1, 'no email for a disabled member');

  await call('POST', '/api/auth/forgot', { email: 'owner@example.com' });
  await settle();
  const ownerLink = tokenOf(sent[1]);
  assert.equal((await call('POST', '/api/auth/password', { current: PASSWORD, next: 'changed-myself-4' }, owner)).status, 200);
  assert.equal((await call('POST', '/api/auth/reset', { token: ownerLink, password: 'brand-new-password-2' })).status, 400, 'changing the password retires the link');
}));

test('links expire after 30 minutes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'autonomix-reset-'));
  const path = join(dir, 'db.sqlite');
  try {
    await fixture(async ({ call, sent, settle }) => {
      await call('POST', '/api/auth/forgot', { email: 'owner@example.com' });
      await settle();
      const raw = new DatabaseSync(path);
      const row = raw.prepare('SELECT expires_at, created_at FROM password_resets').get();
      assert.ok(row.expires_at - Date.now() > 29 * 60_000 && row.expires_at - Date.now() <= 30 * 60_000);
      raw.prepare('UPDATE password_resets SET expires_at = ?').run(Date.now() - 1);
      raw.close();
      assert.equal((await call('POST', '/api/auth/reset', { token: tokenOf(sent[0]), password: 'brand-new-password-2' })).status, 400);
    }, { path });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('reset requests are rate limited per address and per sender', () => fixture(async ({ call }) => {
  const statuses = [];
  for (let i = 0; i < 4; i++) statuses.push((await call('POST', '/api/auth/forgot', { email: 'owner@example.com' })).status);
  assert.deepEqual(statuses, [200, 200, 429, 429]);
  const spray = await call('POST', '/api/auth/forgot', { email: 'someone-else@example.com' });
  assert.equal(spray.status, 429, 'one sender cannot spray many addresses either');
}, { config: { loginMax: 2 } }));
