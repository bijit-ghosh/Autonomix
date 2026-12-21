import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from './app.js';
import { createStore } from './store.js';
import { createRuntime } from './runtime.js';
import { createSimWriterAdapter, writeSimReport } from '../adapters/research/sim-writer.js';

const PASSWORD = 'correct-horse-battery';
const QUESTION = 'How are mid-size firms budgeting for AI agent spend controls?';

async function fixture(fn, { liveWriter = null } = {}) {
  const store = createStore(':memory:');
  const runtime = createRuntime({ store, simWriter: createSimWriterAdapter({ unknownRate: 0, defectRate: 0 }), liveWriter });
  const server = createApp({ store, runtime }).listen(0, '127.0.0.1');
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
  try { await fn({ owner, client, store, runtime }); } finally { await runtime.idle(); await new Promise(resolve => server.close(resolve)); store.close(); }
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
    async execute(intent) { calls.push(intent.id); const { markdown, retrievedUrls } = writeSimReport(intent.task.brief, intent.id); return { outcome: 'succeeded', actualCost: 120, report: markdown.replace(/_Simulated[^\n]*\n/, ''), retrievedUrls, model: 'claude-opus-5-5' }; },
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
