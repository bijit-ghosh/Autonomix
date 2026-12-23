import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHttpMailer } from './http-mailer.js';
import { createSimMailer } from './sim-mailer.js';

const MSG = { id: 'msg-1', to: 'buyer@northwind.test', subject: 'Quote', text: 'Hello' };
const fake = (status, body, seen = []) => async (url, init) => { seen.push({ url, init }); if (status === 'throw') throw new Error('network down'); return { status, json: async () => body }; };

test('simulated mailer records messages and never leaves the server', async () => {
  const m = createSimMailer();
  const r = await m.send(MSG);
  assert.equal(r.outcome, 'sent'); assert.equal(r.simulated, true);
  assert.equal(m.sent[0].to, MSG.to); assert.equal(m.live, false);
});

test('HTTP mailer sends the documented request shape with an idempotency key', async () => {
  const seen = [];
  const m = createHttpMailer({ url: 'https://mail.example.test/emails', apiKey: 'k_test', from: 'Reports <reports@example.test>', fetchImpl: fake(200, { id: 'em_1' }, seen) });
  const r = await m.send(MSG);
  assert.deepEqual(r, { outcome: 'sent', providerId: 'em_1', adapter: 'http-mailer' });
  const { url, init } = seen[0];
  assert.equal(url, 'https://mail.example.test/emails');
  assert.equal(init.headers.authorization, 'Bearer k_test');
  assert.equal(init.headers['idempotency-key'], 'msg-1');
  assert.deepEqual(JSON.parse(init.body), { from: 'Reports <reports@example.test>', to: ['buyer@northwind.test'], subject: 'Quote', text: 'Hello' });
});

test('HTTP mailer: refusals fail, ambiguous answers are unknown, never sent', async () => {
  const mk = (status, body) => createHttpMailer({ url: 'https://mail.example.test/emails', apiKey: 'k', from: 'a@example.test', fetchImpl: fake(status, body) });
  assert.equal((await mk(422, { message: 'invalid to' }).send(MSG)).outcome, 'failed');
  assert.match((await mk(422, { message: 'invalid to' }).send(MSG)).error, /invalid to/);
  assert.equal((await mk(429, {}).send(MSG)).outcome, 'unknown', 'rate limited: may or may not be queued');
  assert.equal((await mk(500, {}).send(MSG)).outcome, 'unknown');
  assert.equal((await mk('throw').send(MSG)).outcome, 'unknown');
});

test('HTTP mailer refuses plain-HTTP endpoints and missing settings', () => {
  assert.throws(() => createHttpMailer({ url: 'http://mail.example.test', apiKey: 'k', from: 'a@example.test' }), /HTTPS/);
  assert.throws(() => createHttpMailer({ url: 'https://mail.example.test', apiKey: '', from: 'a@example.test' }), /API key/);
});

// ---- v1.4: operational alert webhook --------------------------------------------------------
import { createAlertWebhook } from './alert-webhook.js';
import { createHmac as hmac } from 'node:crypto';

test('alert webhook: HTTPS only, signed body, idempotency key, failures reported not thrown', async () => {
  assert.throws(() => createAlertWebhook({ url: 'http://alerts.example.test/hook' }), /HTTPS/);
  const calls = [];
  const hook = createAlertWebhook({ url: 'https://alerts.example.test/hook', secret: 's3cret', now: () => 1_800_000_000_000, fetchImpl: async (url, init) => { calls.push({ url, ...init }); return { ok: true, status: 202 }; } });
  assert.deepEqual(await hook.send({ type: 'alert.opened', text: 'x' }, 'org:key:opened'), { ok: true, status: 202 });
  const { headers, body } = calls[0];
  assert.equal(headers['idempotency-key'], 'org:key:opened');
  assert.equal(headers['autonomix-signature'], `t=1800000000,v1=${hmac('sha256', 's3cret').update(`1800000000.${body}`).digest('hex')}`);
  const failing = createAlertWebhook({ url: 'https://alerts.example.test/hook', fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.deepEqual(await failing.send({}, 'k'), { ok: false, status: 500, error: 'HTTP 500' });
  const down = createAlertWebhook({ url: 'https://alerts.example.test/hook', fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal((await down.send({}, 'k')).ok, false);
  assert.equal(createAlertWebhook({ url: 'https://alerts.example.test/hook' }).signed, false, 'a secret is optional (some chat webhooks carry it in the URL)');
});
