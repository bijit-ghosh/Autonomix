import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app.js';
import { createStore } from './store.js';
import { createRuntime } from './runtime.js';
import { createHmac } from 'node:crypto';
import { createSimWriterAdapter, writeSimReport } from '../adapters/research/sim-writer.js';
import { hotp, counterAt, base32Decode, verifyTotp } from '../adapters/identity/totp.js';
import { createSimMailer } from '../adapters/notify/sim-mailer.js';

const PASSWORD = 'correct-horse-battery';
const QUESTION = 'How are mid-size firms budgeting for AI agent spend controls?';

async function fixture(fn, { liveWriter = null, config = {}, simWriter = createSimWriterAdapter({ unknownRate: 0, defectRate: 0 }), mailer = createSimMailer(), publicUrl = 'https://reports.example.test' } = {}) {
  const store = createStore(':memory:');
  const runtime = createRuntime({ store, simWriter, liveWriter, mailer, publicUrl });
  const server = createApp({ store, runtime, config }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    const c = {
      cookie: '',
      async req(method, path, body) {
        const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(c.cookie ? { cookie: c.cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
        const set = res.headers.get('set-cookie'); if (set) c.cookie = set.split(';')[0];
        return res;
      },
      get: path => c.req('GET', path),
      post: (path, body = {}) => c.req('POST', path, body),
      json: async (method, path, body) => { const res = await c.req(method, path, body); const data = await res.json(); if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status }); return data; },
    };
    return c;
  };
  const owner = client();
  assert.equal((await owner.post('/api/auth/setup', { email: 'owner@example.com', password: PASSWORD, orgName: 'Acme' })).status, 201);
  try { await fn({ owner, client, store, runtime, base, mailer }); } finally { await runtime.idle(); await new Promise(resolve => server.close(resolve)); store.close(); }
}

async function fundedJob(c) {
  await c.json('POST', '/api/pilot/settings', { minTier: 0 });
  const state = await c.json('POST', '/api/jobs', { customer: 'Northwind Ltd', brief: { question: QUESTION, tier: 'brief' } });
  const job = state.jobs[0];
  await c.json('POST', `/api/jobs/${job.id}/fund`, { paymentRef: 'SIM-0001' });
  return job;
}

test('a research job runs end to end over HTTP with the simulated writer', () => fixture(async ({ owner }) => {
  const pilot = await owner.json('GET', '/api/pilot');
  assert.deepEqual(pilot.provider, { writer: 'sim-writer', live: false, liveConfigured: false, model: null });
  const job = await fundedJob(owner);
  let state = await owner.json('POST', `/api/jobs/${job.id}/produce`);
  let current = state.jobs.find(j => j.id === job.id);
  assert.equal(current.status, 'in_review');
  assert.equal(current.report.markdown, undefined, 'polled state never carries report bodies');
  assert.equal(current.report.hasText, true);
  const full = await owner.json('GET', `/api/jobs/${job.id}`);
  assert.match(full.report.markdown, /Simulated report/);
  const md = await owner.get(`/api/jobs/${job.id}/report.md`);
  assert.equal(md.status, 200);
  assert.match(md.headers.get('content-type'), /text\/markdown/);
  await owner.json('POST', `/api/jobs/${job.id}/approve`);
  state = await owner.json('POST', `/api/jobs/${job.id}/accept`);
  current = state.jobs.find(j => j.id === job.id);
  assert.equal(current.status, 'completed');
  assert.equal(state.summary.reconciled, true);
  assert.equal(state.summary.ledgerBalanced, true);
  assert.equal((await owner.json('GET', '/api/audit/verify')).ok, true);
  const journal = await owner.json('GET', '/api/journal?limit=50');
  assert.ok(['customer-deposit', 'reserve', 'usage', 'revenue'].every(kind => journal.some(e => e.kind === kind)));
}));

test('the live writer is used only after the owner permits it, and only owners can permit it', () => {
  const calls = [];
  const liveWriter = {
    name: 'claude-writer', live: true, model: 'claude-opus-5-5', timeoutMs: 1000,
    async execute(intent) { calls.push(intent.id); const { markdown, retrievedUrls, evidence } = writeSimReport(intent.task.brief, intent.id); return { outcome: 'succeeded', actualCost: 120, report: markdown.replace(/_Simulated[^\n]*\n/, ''), retrievedUrls, evidence, model: 'claude-opus-5-5' }; },
    async lookup() { return { outcome: 'unknown' }; },
  };
  return fixture(async ({ owner, client, store }) => {
    assert.equal((await owner.json('GET', '/api/pilot')).provider.writer, 'sim-writer', 'configured but not permitted: simulated writer');
    const created = await owner.json('POST', '/api/users', { email: 'op@example.com', role: 'operator', name: 'Op' });
    const op = client();
    await op.json('POST', '/api/auth/login', { email: 'op@example.com', password: created.temporaryPassword });
    assert.equal((await op.post('/api/pilot/settings', { liveProviderAllowed: true })).status, 403);
    await owner.json('POST', '/api/pilot/settings', { liveProviderAllowed: true });
    const pilot = await owner.json('GET', '/api/pilot');
    assert.deepEqual(pilot.provider, { writer: 'claude-writer', live: true, liveConfigured: true, model: 'claude-opus-5-5' });
    const job = await fundedJob(owner);
    const state = await op.json('POST', `/api/jobs/${job.id}/produce`);
    assert.equal(calls.length, 1);
    const done = state.jobs.find(j => j.id === job.id);
    assert.equal(done.report.live, true);
    assert.equal(done.status, 'in_review');
    const org = store.orgIds()[0];
    assert.ok(store.journalAll(org).some(e => e.kind === 'usage' && /live provider/.test(e.memo)));
  }, { liveWriter });
});

test('viewers can read the pilot but cannot run jobs; bad input is rejected with clear errors', () => fixture(async ({ owner, client }) => {
  const created = await owner.json('POST', '/api/users', { email: 'v@example.com', role: 'viewer', name: 'V' });
  const viewer = client();
  await viewer.json('POST', '/api/auth/login', { email: 'v@example.com', password: created.temporaryPassword });
  assert.equal((await viewer.get('/api/pilot')).status, 200);
  assert.equal((await viewer.post('/api/jobs', { customer: 'X', brief: { question: QUESTION } })).status, 403);
  const bad = await owner.post('/api/jobs', { customer: 'X', brief: { question: 'too short' } });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /Research question/);
  const job = await fundedJob(owner);
  const blocked = await owner.post(`/api/jobs/${job.id}/accept`);
  assert.equal(blocked.status, 409);
  assert.equal((await owner.get('/api/jobs/missing')).status, 404);
}));


// ---- 1.2 -------------------------------------------------------------------------

const SECRET = 'whsec_test_secret_value';
function signed(body, { secret = SECRET, t = Math.floor(Date.now() / 1000) } = {}) {
  const raw = JSON.stringify(body);
  return { raw, signature: `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}` };
}

test('one-time codes match the RFC 6238 reference values', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // ASCII "12345678901234567890"
  assert.equal(base32Decode(secret).toString(), '12345678901234567890');
  assert.equal(hotp(secret, 1, 8), '94287082');
  assert.equal(hotp(secret, 37037036, 8), '07081804');
  const now = 1_111_111_109_000;
  assert.equal(verifyTotp(secret, hotp(secret, counterAt(now)), { now }), counterAt(now));
  assert.equal(verifyTotp(secret, hotp(secret, counterAt(now)), { now, lastCounter: counterAt(now) }), null, 'a used code is refused');
  assert.equal(verifyTotp(secret, '12345a', { now }), null);
});

test('two-factor sign-in: setup, enable, required at login, single use, and disable', () => fixture(async ({ owner, client }) => {
  const setup = await owner.json('POST', '/api/auth/2fa/setup');
  assert.match(setup.uri, /^otpauth:\/\/totp\/Autonomix:owner%40example\.com\?secret=/);
  assert.equal((await owner.post('/api/auth/2fa/enable', { code: '000000' })).status, 400);
  const enabled = await owner.json('POST', '/api/auth/2fa/enable', { code: hotp(setup.secret, counterAt()) });
  assert.equal(enabled.user.twoFactor, true);
  const c = client();
  const first = await c.post('/api/auth/login', { email: 'owner@example.com', password: PASSWORD });
  assert.equal(first.status, 401);
  assert.equal((await first.json()).needsCode, true);
  assert.equal((await c.post('/api/auth/login', { email: 'owner@example.com', password: PASSWORD, code: '123456' })).status, 401);
  const next = hotp(setup.secret, counterAt() + 1);
  assert.equal((await c.post('/api/auth/login', { email: 'owner@example.com', password: PASSWORD, code: next })).status, 200);
  assert.equal((await client().post('/api/auth/login', { email: 'owner@example.com', password: PASSWORD, code: next })).status, 401, 'the same code cannot be replayed');
  const readiness = (await owner.json('GET', '/api/pilot')).readiness;
  assert.equal(readiness.items.find(i => i.id === 'twofactor').done, true);
  assert.equal((await owner.post('/api/auth/2fa/disable', { password: 'wrong-password-x', code: hotp(setup.secret, counterAt() + 2) })).status, 403);
}));

test('customer link: the customer pays (sandbox), reads the delivered report and accepts it; viewers never see the link', () => fixture(async ({ owner, client }) => {
  await owner.json('POST', '/api/pilot/settings', { minTier: 0 });
  let state = await owner.json('POST', '/api/jobs', { customer: 'Northwind Ltd', customerEmail: 'buyer@northwind.test', brief: { question: QUESTION, tier: 'brief' } });
  const job = state.jobs[0];
  assert.ok(job.portal.link, 'operators see the customer link');
  assert.equal(job.portal.token, undefined, 'the raw token is never in the state');
  const created = await owner.json('POST', '/api/users', { email: 'v2@example.com', role: 'viewer', name: 'V' });
  const viewer = client();
  await viewer.json('POST', '/api/auth/login', { email: 'v2@example.com', password: created.temporaryPassword });
  assert.equal((await viewer.json('GET', '/api/state')).jobs[0].portal.link, null);
  const customer = client();
  const link = `/api/portal/${job.portal.link}`;
  assert.equal((await customer.get('/api/portal/not-a-link')).status, 404);
  let p = await customer.json('GET', link);
  assert.equal(p.job.status, 'quoted');
  assert.equal(p.paymentMode, 'simulated');
  assert.equal(p.job.report, null);
  p = await customer.json('POST', `${link}/pay`);
  assert.equal(p.job.status, 'funded');
  assert.equal(p.job.payment.status, 'held');
  assert.equal((await customer.post(`${link}/accept`)).status, 409, 'nothing to accept before delivery');
  await owner.json('POST', `/api/jobs/${job.id}/produce`);
  await owner.json('POST', `/api/jobs/${job.id}/approve`);
  p = await customer.json('GET', link);
  assert.equal(p.job.status, 'delivered');
  assert.match(p.job.report.markdown, /Simulated report/);
  assert.equal(p.job.report.checksPassed, p.job.report.checks);
  p = await customer.json('POST', `${link}/accept`);
  assert.equal(p.job.status, 'completed');
  state = await owner.json('GET', '/api/state');
  assert.equal(state.jobs[0].history.at(-1).by, 'Northwind Ltd (customer link)');
  assert.equal(state.summary.reconciled, true);
  assert.equal((await owner.json('GET', '/api/audit/verify')).ok, true);
}));

test('payment webhook: only correctly signed, fresh events fund a job, and retries book once', () => fixture(async ({ owner, store, base }) => {
  await owner.json('POST', '/api/pilot/settings', { minTier: 0 });
  const job = (await owner.json('POST', '/api/jobs', { customer: 'Northwind Ltd', brief: { question: QUESTION, tier: 'brief' } })).jobs[0];
  const orgId = store.orgIds()[0];
  const event = { id: 'evt_1', type: 'payment.succeeded', data: { reference: `${orgId}.${job.id}`, paymentId: 'pay_123', amount: job.quote.price, currency: 'USD' } };
  const post = (body, opts = {}, header) => {
    const { raw, signature } = signed(body, opts);
    return fetch(`${base}/api/webhooks/payments`, { method: 'POST', headers: { 'content-type': 'application/json', 'autonomix-signature': header ?? signature }, body: raw });
  };
  assert.equal((await post(event, {}, 't=1,v1=' + 'a'.repeat(64))).status, 401, 'expired signature');
  assert.equal((await post(event, { secret: 'wrong-secret' })).status, 401, 'wrong secret');
  assert.equal((await post(event, { t: Math.floor(Date.now() / 1000) - 3600 })).status, 401, 'replayed old event');
  assert.equal((await post({ ...event, data: { ...event.data, amount: 1 } })).status, 409, 'amount must match the quote');
  const ok = await post(event);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { received: true, duplicate: false });
  const again = await post(event);
  assert.deepEqual(await again.json(), { received: true, duplicate: true });
  const state = await owner.json('GET', '/api/state');
  assert.equal(state.jobs[0].status, 'funded');
  assert.equal(state.jobs[0].paymentRef, 'pay_123');
  assert.equal(state.ledger.filter(e => e.type === 'customer-deposit').length, 1, 'the retry booked nothing');
  assert.equal((await owner.json('GET', '/api/pilot')).readiness.items.find(i => i.id === 'payments').done, true);
  assert.equal((await owner.post(`/api/portal/${state.jobs[0].portal.link}/pay`)).status, 409, 'no simulated payments when a provider is connected');
}, { config: { paymentWebhookSecret: SECRET } }));

test('a finished provider result survives a crash before it was recorded', () => fixture(async ({ owner, store, runtime }) => {
  const job = await fundedJob(owner);
  const orgId = store.orgIds()[0];
  const original = store.dispatch;
  store.dispatch = (o, action, ...rest) => { if (action === 'record') { store.dispatch = original; throw new Error('process crashed'); } return original(o, action, ...rest); };
  await assert.rejects(runtime.runJob(orgId, job.id, { kind: 'user', id: 'x', role: 'owner', label: 'owner' }), /process crashed/);
  const intent = store.raw(orgId).intents.find(i => i.jobId === job.id);
  assert.equal(intent.status, 'dispatched', 'the crash left the intent dispatched');
  assert.ok(store.providerResult(orgId, intent.id), 'the finished result was saved first');
  assert.equal(runtime.recover(), 1);
  const after = store.raw(orgId);
  assert.equal(after.intents.find(i => i.id === intent.id).status, 'closed');
  assert.equal(after.jobs.find(j => j.id === job.id).status, 'in_review', 'recovered from the saved result, not marked unknown');
}));

// ---- v1.3: retainers and customer emails ------------------------------------------

test('a retainer created over HTTP issues its first job at once, with its own customer link', () => fixture(async ({ owner, client }) => {
  await owner.json('POST', '/api/pilot/settings', { minTier: 0 });
  const res = await owner.post('/api/retainers', { customer: 'Northwind Ltd', customerEmail: 'buyer@northwind.test', brief: { question: QUESTION, tier: 'brief', template: 'competitor' }, cadence: 'weekly', issues: 4, discount: 10 });
  assert.equal(res.status, 201);
  const state = await res.json();
  assert.equal(state.retainers[0].issued, 1);
  assert.equal(state.retainers[0].monthlyValue, Math.round(4_410 * 52 / 12));
  const job = state.jobs[0];
  assert.equal(job.brief.template, 'competitor');
  assert.equal(job.quote.price, 4_410);
  assert.ok(job.portal.link, 'each issue has its own customer link');
  const portal = await (await client().get(`/api/portal/${job.portal.link}`)).json();
  assert.deepEqual(portal.job.retainer, { number: 1, issue: 1, of: 4 });
  assert.equal((await owner.json('POST', '/api/retainers/issue')).jobs.length, 1, 'the next issue is not due yet');
  assert.equal((await owner.json('POST', `/api/retainers/${state.retainers[0].id}/pause`)).retainers[0].status, 'paused');
}));

test('customer emails are sent with the link filled in, and only when the owner turned them on', () => fixture(async ({ owner, runtime, store, mailer }) => {
  await owner.json('POST', '/api/pilot/settings', { minTier: 0 });
  await owner.json('POST', '/api/jobs', { customer: 'Quiet Ltd', customerEmail: 'quiet@example.test', brief: { question: QUESTION, tier: 'brief' } });
  await runtime.idle();
  assert.equal(mailer.sent.length, 0, 'off by default');
  await owner.json('POST', '/api/pilot/settings', { notifyCustomers: true });
  const state = await owner.json('POST', '/api/jobs', { customer: 'Northwind Ltd', customerEmail: 'buyer@northwind.test', brief: { question: QUESTION, tier: 'brief' } });
  const orgId = store.orgIds()[0];
  await new Promise(r => setTimeout(r, 20)); await runtime.idle();
  assert.equal(mailer.sent.length, 1);
  const mail = mailer.sent[0];
  assert.equal(mail.to, 'buyer@northwind.test');
  assert.ok(mail.text.includes(`https://reports.example.test/portal/${state.jobs[0].portal.link}`), 'the real customer link is filled in at send time');
  const after = await owner.json('GET', '/api/state');
  assert.equal(after.outbox[0].status, 'sent');
  assert.equal(after.outbox[0].simulated, true);
  assert.ok(!JSON.stringify(store.raw(orgId).outbox).includes(state.jobs[0].portal.link.split('.')[1]), 'the stored message never holds the link secret');
  const pilot = await owner.json('GET', '/api/pilot');
  assert.equal(pilot.mail.live, false);
  assert.equal(pilot.readiness.items.find(i => i.id === 'email').done, false, 'simulated mail does not count as go-live ready');
}));

test('a crash while sending leaves the message unknown; it is not resent until a person decides', () => fixture(async ({ owner, runtime, store, mailer }) => {
  await owner.json('POST', '/api/pilot/settings', { minTier: 0, notifyCustomers: true });
  const orgId = store.orgIds()[0];
  const original = store.dispatch;
  store.dispatch = (o, action, ...rest) => { if (action === 'recordMessage') { store.dispatch = original; throw new Error('process crashed'); } return original(o, action, ...rest); };
  mailer.send = async () => { throw new Error('connection reset'); };
  await owner.json('POST', '/api/jobs', { customer: 'Northwind Ltd', customerEmail: 'buyer@northwind.test', brief: { question: QUESTION, tier: 'brief' } });
  await new Promise(r => setTimeout(r, 20)); await runtime.idle();
  assert.equal(store.raw(orgId).outbox[0].status, 'sending', 'the crash left it mid-send');
  assert.equal(runtime.recover(), 1);
  const m = store.raw(orgId).outbox[0];
  assert.equal(m.status, 'unknown');
  assert.equal(await runtime.flushOutbox(orgId), 0, 'unknown messages are never resent automatically');
  const sim = createSimMailer();
  mailer.send = sim.send;
  await owner.json('POST', `/api/messages/${m.id}/resolve`, { outcome: 'resend' });
  await new Promise(r => setTimeout(r, 20)); await runtime.idle();
  assert.equal(store.raw(orgId).outbox[0].status, 'sent');
  assert.equal((await owner.post(`/api/messages/${m.id}/resolve`, { outcome: 'resend' })).status, 409);
}));
