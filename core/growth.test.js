// v1.3: job templates, retainers, customer messages and unit economics.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from './engine.js';
import { trialBalance, rebuildBalances } from './ledger.js';
import { validateBrief, TEMPLATES } from './research.js';
import { buildMessage, checkMessage, MAX_MESSAGES_PER_JOB } from './notify.js';
import { authorizeAction } from './permissions.js';
import { writeSimReport } from '../adapters/research/sim-writer.js';

const OWNER = { kind: 'user', role: 'owner', id: 'u-owner', label: 'owner@example.com' };
const OPERATOR = { kind: 'user', role: 'operator', id: 'u-op', label: 'op@example.com' };
const SYSTEM = { kind: 'system', id: 'scheduler', label: 'scheduler' };
const CUSTOMER = { kind: 'customer', id: 'c', label: 'customer' };
const QUESTION = 'Which competitors changed pricing for AI agent spend controls?';
const TOKEN = 'T'.repeat(40);
const DAY = 86_400_000;

function harness(start = '2026-12-01T09:00:00.000Z') {
  const clock = { t: Date.parse(start) };
  let n = 0;
  const engine = createEngine({ now: () => new Date(clock.t).toISOString(), id: () => `id-${++n}` });
  const init = engine.initialize();
  const h = {
    engine, clock, state: init.state, journal: [...init.journal],
    act(action, payload = {}, actor = OPERATOR) { const r = engine.mutate(h.state, action, payload, actor); h.state = r.state; h.journal.push(...r.journal); return h; },
    view: () => engine.present(h.state),
    tokens: (k = 3) => Array.from({ length: k }, (_, i) => `${'t'.repeat(39)}${i}`),
    produceAndDeliver(job) {
      h.act('fundJob', { jobId: job.id, paymentRef: `SIM-${job.number}` });
      h.act('startJob', { jobId: job.id });
      const intentId = h.state.lastJobIntent;
      h.act('dispatch', { intentId });
      const intent = h.state.intents.find(i => i.id === intentId);
      const { markdown, retrievedUrls, evidence } = writeSimReport(intent.task.brief, intent.id);
      h.act('record', { intentId, result: { outcome: 'succeeded', actualCost: 300, report: markdown, retrievedUrls, evidence } });
      h.act('approveDelivery', { jobId: job.id });
    },
  };
  h.act('pilotSettings', { minTier: 0 }, OWNER);
  return h;
}

// ---- templates --------------------------------------------------------------------

test('templates set the section outline; tiers still set price and checks', () => {
  for (const [key, t] of Object.entries(TEMPLATES)) {
    const b = validateBrief({ question: QUESTION, tier: 'brief', template: key });
    assert.equal(b.template, key);
    assert.deepEqual(b.sections, [...t.sections]);
    assert.equal(b.sections.at(-1), 'Sources');
  }
  assert.equal(validateBrief({ question: QUESTION }).template, 'report', 'older briefs default to the general report');
  assert.throws(() => validateBrief({ question: QUESTION, template: 'poem' }), /Template must be one of/);
  const h = harness();
  h.act('createJob', { customer: 'Northwind', brief: { question: QUESTION, tier: 'brief', template: 'competitor' } });
  const job = h.state.jobs[0];
  assert.equal(job.quote.price, 4_900, 'a template does not change the tier price');
  h.produceAndDeliver(job);
  assert.equal(h.state.jobs[0].status, 'delivered', 'the simulated writer satisfies every template outline');
  assert.ok(h.state.jobs[0].report.verification.checks.find(c => c.id === 'sections').passed);
});

// ---- retainers --------------------------------------------------------------------

test('a retainer issues one quoted job per period, never back-fills, and completes', () => {
  const h = harness('2026-01-31T09:00:00.000Z');
  h.act('createRetainer', { customer: 'Northwind', customerEmail: 'buyer@northwind.test', brief: { question: QUESTION, tier: 'brief', template: 'competitor' }, cadence: 'monthly', issues: 3, discount: 10 });
  const r = h.state.retainers[0];
  assert.equal(r.pricePerIssue, 4_410, '10% retainer discount on the 49.00 brief');
  assert.equal(h.view().pilot.monthlyRecurring, 4_410);
  h.act('issueRetainers', { portalTokens: h.tokens(1) }, SYSTEM);
  const job = h.state.jobs[0];
  assert.equal(job.status, 'quoted');
  assert.equal(job.quote.price, 4_410);
  assert.deepEqual(job.retainer, { id: r.id, number: 1, issue: 1, of: 3 });
  assert.equal(job.portal.token, h.tokens(1)[0]);
  assert.equal(h.state.retainers[0].nextAt, '2026-02-28T09:00:00.000Z', 'monthly keeps the day where the month allows it');
  h.act('issueRetainers', { portalTokens: h.tokens(1) }, SYSTEM);
  assert.equal(h.state.jobs.length, 1, 'nothing is issued before it is due');
  h.clock.t = Date.parse('2026-06-15T00:00:00.000Z'); // the server was down for months
  h.act('issueRetainers', { portalTokens: h.tokens(3) }, SYSTEM);
  assert.equal(h.state.jobs.length, 2, 'missed periods are not back-filled');
  assert.equal(h.state.retainers[0].nextAt, '2026-06-28T09:00:00.000Z');
  h.clock.t = Date.parse('2026-06-28T09:00:00.000Z');
  h.act('issueRetainers', { portalTokens: h.tokens(1) }, SYSTEM);
  assert.equal(h.state.retainers[0].status, 'completed');
  assert.equal(h.view().pilot.monthlyRecurring, 0);
  assert.deepEqual(h.state.jobs.map(j => j.retainer.issue), [3, 2, 1]);
  assert.equal(trialBalance(h.state.balances).balanced, true, 'issuing quotes moves no money');
});

test('retainer quotes obey the margin floor and job cap; a blocked issue waits without advancing', () => {
  const h = harness();
  h.act('pilotSettings', { minMargin: 60 }, OWNER);
  assert.throws(() => h.act('createRetainer', { customer: 'N', brief: { question: QUESTION, tier: 'brief' }, cadence: 'weekly', issues: 4, discount: 20 }), /below the pilot minimum of 60%/);
  h.act('pilotSettings', { minMargin: 25, maxOpenJobs: 1 }, OWNER);
  h.act('createJob', { customer: 'Other', brief: { question: QUESTION, tier: 'brief' } });
  h.act('createRetainer', { customer: 'N', brief: { question: QUESTION, tier: 'brief' }, cadence: 'weekly', issues: 4 });
  const due = h.state.retainers[0].nextAt;
  h.act('issueRetainers', { portalTokens: h.tokens(1) }, SYSTEM);
  assert.equal(h.state.retainers[0].issued, 0);
  assert.equal(h.state.retainers[0].nextAt, due, 'a refused issue is retried, not skipped');
  assert.match(h.state.retainers[0].lastError, /at most 1 open jobs/);
  const events = h.state.events.length;
  h.act('issueRetainers', { portalTokens: h.tokens(1) }, SYSTEM);
  assert.equal(h.state.events.length, events, 'the same refusal is logged once, not every tick');
  h.act('cancelJob', { jobId: h.state.jobs[0].id, reason: 'make room' });
  h.act('issueRetainers', { portalTokens: h.tokens(1) }, SYSTEM);
  assert.equal(h.state.retainers[0].issued, 1);
  assert.equal(h.state.retainers[0].lastError, null);
  assert.equal(h.state.retainers[0].nextAt, new Date(Date.parse(due) + 7 * DAY).toISOString());
});

test('pause, resume and cancel; only people create retainers, the scheduler only issues them', () => {
  const h = harness();
  h.act('createRetainer', { customer: 'N', brief: { question: QUESTION, tier: 'brief' }, cadence: 'weekly', issues: 2, firstAt: '2026-12-10T00:00:00.000Z' });
  const id = h.state.retainers[0].id;
  h.act('pauseRetainer', { retainerId: id });
  h.clock.t = Date.parse('2026-12-20T00:00:00.000Z');
  h.act('issueRetainers', { portalTokens: h.tokens(1) }, SYSTEM);
  assert.equal(h.state.jobs.length, 0, 'paused retainers issue nothing');
  h.act('resumeRetainer', { retainerId: id });
  assert.equal(h.state.retainers[0].nextAt, '2026-12-20T00:00:00.000Z', 'resuming issues at the next run, not for the missed weeks');
  h.act('cancelRetainer', { retainerId: id });
  assert.throws(() => h.act('resumeRetainer', { retainerId: id }), /cancelled/);
  for (const action of ['createRetainer', 'cancelRetainer', 'pilotSettings', 'resolveMessage']) assert.equal(authorizeAction(SYSTEM, action).ok, false, action);
  for (const action of ['issueRetainers', 'sendMessage', 'recordMessage']) assert.equal(authorizeAction(SYSTEM, action).ok, true, action);
  assert.equal(authorizeAction(CUSTOMER, 'createRetainer').ok, false);
  assert.equal(authorizeAction({ kind: 'agent', id: 'a' }, 'issueRetainers').ok, false);
  assert.equal(authorizeAction(OPERATOR, 'pilotSettings').ok, false, 'turning customer emails on is owner policy');
});

// ---- customer messages ------------------------------------------------------------

test('messages are queued only when the owner turned them on and the job has an email', () => {
  const h = harness();
  h.act('createJob', { customer: 'Northwind', customerEmail: 'buyer@northwind.test', brief: { question: QUESTION, tier: 'brief' }, portalToken: TOKEN });
  assert.equal(h.state.outbox.length, 0, 'off by default');
  h.act('pilotSettings', { notifyCustomers: true }, OWNER);
  h.act('createJob', { customer: 'No email', brief: { question: QUESTION, tier: 'brief' } });
  assert.equal(h.state.outbox.length, 0);
  h.act('createJob', { customer: 'Northwind', customerEmail: 'buyer@northwind.test', brief: { question: QUESTION, tier: 'brief' }, portalToken: TOKEN });
  const m = h.state.outbox[0];
  assert.equal(m.kind, 'quote'); assert.equal(m.status, 'pending'); assert.equal(m.to, 'buyer@northwind.test');
  assert.match(m.subject, /49\.00 USD/);
  assert.ok(m.body.includes('{link}'), 'the link is filled in at send time');
  assert.ok(!m.body.includes(TOKEN) && !JSON.stringify(h.state.outbox).includes(TOKEN), 'the link secret is never stored in a message');
});

test('a full job sends quote, delivered and receipt messages, each built from ledger figures', () => {
  const h = harness();
  h.act('pilotSettings', { notifyCustomers: true }, OWNER);
  h.act('createJob', { customer: 'Northwind', customerEmail: 'buyer@northwind.test', brief: { question: QUESTION, tier: 'brief' }, portalToken: TOKEN });
  const job = h.state.jobs[0];
  h.produceAndDeliver(job);
  h.act('customerAccept', { jobId: job.id });
  assert.deepEqual(h.state.outbox.map(m => m.kind).reverse(), ['quote', 'delivered', 'completed']);
  for (const m of h.state.outbox) assert.deepEqual(checkMessage({ subject: m.subject, body: m.body.split('\n') }, h.state.jobs[0]), []);
  assert.match(h.state.outbox[0].subject, /Receipt for job #1: 49\.00 USD/);
});

test('the send protocol: authorize just before sending, unknown is never resent automatically', () => {
  const h = harness();
  h.act('pilotSettings', { notifyCustomers: true }, OWNER);
  h.act('createJob', { customer: 'Northwind', customerEmail: 'buyer@northwind.test', brief: { question: QUESTION, tier: 'brief' }, portalToken: TOKEN });
  const id = h.state.outbox[0].id;
  h.act('sendMessage', { messageId: id }, SYSTEM);
  assert.equal(h.state.outbox[0].status, 'sending');
  assert.throws(() => h.act('sendMessage', { messageId: id }, SYSTEM), /sending/, 'one send per message');
  h.act('recordMessage', { messageId: id, result: { outcome: 'unknown' } }, SYSTEM);
  assert.equal(h.state.outbox[0].status, 'unknown');
  assert.throws(() => h.act('sendMessage', { messageId: id }, SYSTEM), /unknown/);
  h.act('resolveMessage', { messageId: id, outcome: 'resend' });
  h.act('sendMessage', { messageId: id }, SYSTEM);
  h.act('recordMessage', { messageId: id, result: { outcome: 'failed', error: 'mailbox full' } }, SYSTEM);
  assert.equal(h.state.outbox[0].status, 'pending', 'a refused message may be tried again');
  for (let i = 0; i < 2; i++) { h.act('sendMessage', { messageId: id }, SYSTEM); h.act('recordMessage', { messageId: id, result: { outcome: 'failed' } }, SYSTEM); }
  assert.equal(h.state.outbox[0].status, 'failed', 'three refusals and it stops');
  h.act('resolveMessage', { messageId: id, outcome: 'resend' });
  h.act('pilotSettings', { notifyCustomers: false }, OWNER);
  h.act('sendMessage', { messageId: id }, SYSTEM);
  assert.equal(h.state.outbox[0].status, 'blocked', 'turning emails off stops queued messages too');
  assert.match(h.state.outbox[0].lastError, /turned off/);
});

test('the truthfulness gate refuses wrong amounts, guarantees and secrets', () => {
  const job = { number: 7, customer: 'N', brief: { question: QUESTION }, quote: { price: 4_900 }, revenue: 0, refund: 0, portal: { token: TOKEN } };
  const good = buildMessage('quote', job, { workspace: 'W' });
  assert.deepEqual(checkMessage(good, job), []);
  assert.match(checkMessage({ ...good, subject: 'Quote: 99.00 USD' }, job)[0], /99\.00/);
  assert.match(checkMessage({ ...good, body: [...good.body, 'Results guaranteed.'] }, job)[0], /guarantee/);
  assert.match(checkMessage({ ...good, body: [...good.body, TOKEN] }, job)[0], /secret/);
  const h = harness();
  h.act('pilotSettings', { notifyCustomers: true }, OWNER);
  for (let i = 0; i < MAX_MESSAGES_PER_JOB + 3; i++) {
    h.act('createJob', { customer: 'N', customerEmail: 'b@n.test', brief: { question: QUESTION, tier: 'brief' } });
    h.act('cancelJob', { jobId: h.state.jobs[0].id, reason: 'test' });
  }
  assert.ok(Object.values(Object.groupBy(h.state.outbox, m => m.jobId)).every(list => list.length <= MAX_MESSAGES_PER_JOB));
});

// ---- unit economics ---------------------------------------------------------------

test('unit economics by tier, template and channel come from settled job figures', () => {
  const h = harness();
  h.act('createJob', { customer: 'A', brief: { question: QUESTION, tier: 'brief', template: 'market' } });
  h.produceAndDeliver(h.state.jobs[0]);
  h.act('customerAccept', { jobId: h.state.jobs[0].id });
  h.act('createJob', { customer: 'B', brief: { question: QUESTION, tier: 'brief', template: 'market' } });
  h.produceAndDeliver(h.state.jobs[0]);
  h.act('customerDispute', { jobId: h.state.jobs[0].id, reason: 'off topic' });
  const e = h.view().pilot.economics;
  const market = e.byTemplate.find(r => r.key === 'market');
  assert.equal(market.closed, 2); assert.equal(market.completed, 1); assert.equal(market.refunded, 1);
  assert.equal(market.revenue, 4_900, 'refunded revenue does not count');
  assert.equal(market.cost, 2 * (300 + 900), 'writing plus review time on both jobs');
  assert.equal(market.net, 4_900 - 2_400);
  assert.equal(market.refundRate, 0.5);
  assert.equal(market.avgAttempts, 1);
  assert.ok(market.avgHoursToDeliver >= 0);
  assert.equal(e.byTier[0].key, 'brief');
  assert.equal(e.byChannel[0].key, 'one-off');
  assert.deepEqual(rebuildBalances(h.journal), h.state.balances);
});
