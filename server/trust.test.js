// v1.4 over HTTP: public order page, signed checkpoints with offline verification, and alert delivery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app.js';
import { createStore } from './store.js';
import { createRuntime } from './runtime.js';
import { verifyEvidence } from './checkpoint-verify.js';
import { createSimWriterAdapter } from '../adapters/research/sim-writer.js';
import { createSimMailer } from '../adapters/notify/sim-mailer.js';
import { createCheckpointSigner, generateCheckpointKey } from '../adapters/identity/checkpoint-signer.js';

const PASSWORD = 'correct-horse-battery';
const QUESTION = 'Which vendors lead AI spend-control tooling for mid-size firms?';

function fakeSink({ fail = false } = {}) {
  const sink = { name: 'alert-webhook', host: 'alerts.example.test', signed: true, events: [], fail,
    async send(event, key) { if (sink.fail) return { ok: false, error: 'HTTP 503' }; sink.events.push({ ...event, key }); return { ok: true, status: 200 }; } };
  return sink;
}

async function fixture(fn, { signer = null, alertSink = null, config = {} } = {}) {
  const store = createStore(':memory:');
  const mailer = createSimMailer();
  const runtime = createRuntime({ store, simWriter: createSimWriterAdapter({ unknownRate: 0, defectRate: 0 }), mailer, publicUrl: 'https://reports.example.test', signer, alertSink });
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
      post: (path, body = {}) => c.req('POST', path, body),
      json: async (method, path, body) => { const res = await c.req(method, path, body); const data = await res.json(); if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status }); return data; },
    };
    return c;
  };
  const owner = client();
  assert.equal((await owner.post('/api/auth/setup', { email: 'owner@example.com', password: PASSWORD, orgName: 'Acme Research' })).status, 201);
  const orgId = (await owner.json('GET', '/api/auth/status')).org.id;
  try { await fn({ owner, client, store, runtime, mailer, orgId }); } finally { await runtime.idle(); await new Promise(resolve => server.close(resolve)); store.close(); }
}

test('public order page: the owner publishes a link; a visitor asks; an operator quotes; the customer is emailed', () => fixture(async ({ owner, client, store, runtime, mailer, orgId }) => {
  await owner.json('POST', '/api/pilot/settings', { minTier: 0, notifyCustomers: true });
  const stranger = client();
  assert.equal((await stranger.req('GET', '/api/order/nope')).status, 404);
  const state = await owner.json('POST', '/api/pilot/order-link', {});
  const link = state.orderLink.link;
  assert.match(link, new RegExp(`^${orgId}\\.[A-Za-z0-9_-]{32}$`));
  const page = await stranger.json('GET', `/api/order/${link}`);
  assert.equal(page.accepting, false, 'publishing the link does not open it');
  assert.equal(page.organization, 'Acme Research');
  assert.deepEqual(page.tiers.map(t => [t.id, t.listPrice, t.verifiedSurcharge]), [['brief', 4_900, 2_000], ['standard', 14_900, 5_000], ['deep', 39_900, 10_000]]);
  assert.equal(JSON.stringify(page).includes('portal'), false);
  const ask = { customer: 'Fabrikam', email: 'cfo@fabrikam.test', question: QUESTION, tier: 'brief', template: 'vendor', factCheck: true };
  assert.equal((await stranger.post(`/api/order/${link}`, ask)).status, 423);
  await owner.json('POST', '/api/pilot/settings', { publicOrders: true });
  const sent = await stranger.post(`/api/order/${link}`, ask);
  assert.equal(sent.status, 201);
  assert.match((await sent.json()).message, /email you a quote/);
  assert.equal(mailer.sent.length, 0, 'nothing is emailed on submission');

  const v = await owner.json('GET', '/api/state');
  assert.equal(v.inquiries[0].status, 'new');
  assert.equal(v.pilot.newInquiries, 1);
  assert.ok(v.alerts.some(a => a.area === 'sales'));
  const quoted = await owner.json('POST', `/api/inquiries/${v.inquiries[0].id}/quote`);
  const job = quoted.jobs[0];
  assert.deepEqual([job.customer, job.customerEmail, job.brief.factCheck, job.quote.price], ['Fabrikam', 'cfo@fabrikam.test', true, 6_900]);
  await runtime.idle(); await runtime.flushOutbox(orgId);
  assert.equal(mailer.sent.length, 1);
  assert.match(mailer.sent[0].text, new RegExp(`https://reports\\.example\\.test/portal/${job.portal.link.replace('.', '\\.')}`), 'the quote email carries the customer link');

  // Viewers never see the order link; rotating it retires the old one.
  const viewer = await owner.json('POST', '/api/users', { email: 'viewer@example.com', role: 'viewer' });
  const vc = client();
  await vc.json('POST', '/api/auth/login', { email: 'viewer@example.com', password: viewer.temporaryPassword });
  assert.equal((await vc.json('GET', '/api/state')).orderLink, null);
  assert.equal((await vc.post(`/api/inquiries/${v.inquiries[0].id}/decline`, { reason: 'x' })).status, 403);
  const rotated = (await owner.json('POST', '/api/pilot/order-link', {})).orderLink.link;
  assert.notEqual(rotated, link);
  assert.equal((await stranger.req('GET', `/api/order/${link}`)).status, 404);
  assert.equal((await stranger.req('GET', `/api/order/${rotated}`)).status, 200);
  assert.equal((await owner.json('POST', '/api/pilot/order-link', { remove: true })).orderLink, null);
  assert.equal((await stranger.req('GET', `/api/order/${rotated}`)).status, 404);
  assert.equal(store.raw(orgId).inquiries.length, 1);
}));

test('public order page is rate-limited per address', () => fixture(async ({ owner, client }) => {
  await owner.json('POST', '/api/pilot/settings', { minTier: 0, publicOrders: true });
  const link = (await owner.json('POST', '/api/pilot/order-link', {})).orderLink.link;
  const visitor = client();
  for (let i = 0; i < 2; i++) assert.equal((await visitor.post(`/api/order/${link}`, { customer: `C${i}`, email: `c${i}@x.test`, question: `${QUESTION} ${i}` })).status, 201);
  const third = await visitor.post(`/api/order/${link}`, { customer: 'C3', email: 'c3@x.test', question: `${QUESTION} 3` });
  assert.equal(third.status, 429);
  assert.ok(Number(third.headers.get('retry-after')) > 0);
}, { config: { orderMax: 2 } }));

test('signed checkpoints: written over HTTP, linked, published, and verified offline from an evidence export', () => {
  const key = generateCheckpointKey();
  const sink = fakeSink();
  return fixture(async ({ owner, store, orgId }) => {
    await owner.json('POST', '/api/simulate', { cycles: 2 });
    const first = await owner.json('POST', '/api/checkpoints');
    assert.equal(store.checkpoints(orgId).length, 1);
    assert.equal(first.checkpoint.seq, 1);
    assert.equal(first.checkpoint.keyId, key.keyId);
    assert.equal(first.signing.publicKey, key.publicKeyPem);
    assert.equal(first.checkpoints[0].publishedAt !== null, true, 'published to the outside channel');
    assert.equal(sink.events.at(-1).type, 'checkpoint.created');
    assert.equal(sink.events.at(-1).checkpoint.signature, first.checkpoint.signature);
    await owner.json('POST', '/api/simulate', { cycles: 1 });
    const second = (await owner.json('POST', '/api/checkpoints')).checkpoint;
    assert.equal(second.previous, first.checkpoint.hash);

    const evidence = await owner.json('GET', '/api/audit/export.json');
    assert.equal(evidence.checkpoints.length, 2);
    const ok = verifyEvidence(evidence, key.publicKeyPem);
    assert.equal(ok.ok, true, ok.problems.join('; '));
    assert.equal(ok.unsigned, 0);

    // A rewritten history with consistent hashes still fails: the signed heads no longer match.
    const forged = structuredClone(evidence);
    forged.journal[0].memo = 'Rewritten';
    const { createHash } = await import('node:crypto');
    const { canonical } = await import('../core/ledger.js');
    let head = '0'.repeat(64);
    for (const row of forged.journal) { const { hash, ...body } = row; head = createHash('sha256').update(head + canonical(body)).digest('hex'); row.hash = head; }
    const caught = verifyEvidence(forged, key.publicKeyPem);
    assert.equal(caught.ok, false);
    assert.ok(caught.problems.some(p => /journal head/.test(p)));
    assert.equal(verifyEvidence(evidence, generateCheckpointKey().publicKeyPem).ok, false, 'a different key fails');
    assert.equal(store.createCheckpoint(orgId, null), null, 'nothing changed since the last checkpoint: none written');
  }, { signer: createCheckpointSigner(key.privateKeyBase64), alertSink: sink });
});

test('checkpoints without a key are unsigned and the go-live checklist says so', () => fixture(async ({ owner }) => {
  await owner.json('POST', '/api/simulate', { cycles: 1 });
  const { checkpoint, signing } = await owner.json('POST', '/api/checkpoints');
  assert.equal(signing, null);
  assert.equal(checkpoint.signature, null);
  const items = (await owner.json('GET', '/api/pilot')).readiness.items;
  assert.deepEqual(items.filter(i => ['alerts', 'checkpoints'].includes(i.id)).map(i => i.done), [false, false]);
  assert.equal(items.length, 10);
}));

test('alerts: opened and resolved once each on the webhook; failed deliveries retry; history over HTTP', () => {
  const sink = fakeSink();
  return fixture(async ({ owner, runtime, orgId }) => {
    await runtime.syncAlerts(orgId);
    assert.equal(sink.events.length, 0);
    await owner.json('POST', '/api/freeze', { reason: 'Investigating a payment' });
    await runtime.syncAlerts(orgId);
    await runtime.syncAlerts(orgId);
    assert.deepEqual(sink.events.map(e => [e.type, e.alert.severity]), [['alert.opened', 'critical']]);
    assert.match(sink.events[0].text, /CRITICAL: Emergency stop is on — Acme Research/);
    await owner.json('POST', '/api/unfreeze', { reason: 'Resolved' });
    sink.fail = true;
    await runtime.syncAlerts(orgId);
    assert.equal(sink.events.length, 1);
    sink.fail = false;
    await runtime.syncAlerts(orgId);
    assert.deepEqual(sink.events.map(e => e.type), ['alert.opened', 'alert.resolved']);
    assert.notEqual(sink.events[0].key, sink.events[1].key);
    const { history, delivery } = await owner.json('GET', '/api/alerts');
    assert.equal(history[0].resolvedAt !== null && history[0].resolvedSentAt !== null, true);
    assert.equal(history[0].attempts, 1);
    assert.deepEqual(delivery, { configured: true, host: 'alerts.example.test', signed: true });
  }, { alertSink: sink });
});
