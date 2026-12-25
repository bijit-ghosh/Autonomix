// v1.4: verified (fact-checked) jobs, public order requests and operational alerts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from './engine.js';
import { trialBalance } from './ledger.js';
import { validateBrief, quoteResearch, extractClaims, factCheckSummary, verifyReport, FACT_CHECK, DEFAULT_RATES } from './research.js';
import { authorizeAction } from './permissions.js';
import { alertsFor } from './alerts.js';
import { writeSimReport, simFactCheck } from '../adapters/research/sim-writer.js';

const OWNER = { kind: 'user', role: 'owner', id: 'u-owner', label: 'owner@example.com' };
const OPERATOR = { kind: 'user', role: 'operator', id: 'u-op', label: 'op@example.com' };
const PUBLIC = { kind: 'public', id: 'order-page', label: 'order page' };
const QUESTION = 'Which vendors lead AI spend-control tooling for mid-size firms?';
const HOUR = 3_600_000;

function harness() {
  const clock = { t: Date.parse('2026-12-01T09:00:00.000Z') };
  let n = 0;
  const engine = createEngine({ now: () => new Date(clock.t).toISOString(), id: () => `id-${++n}` });
  const h = {
    engine, clock, state: engine.initialize().state,
    act(action, payload = {}, actor = OPERATOR) { h.state = engine.mutate(h.state, action, payload, actor).state; return h; },
    view: () => engine.present(h.state),
    /** Funds, produces and records one attempt with the given fact-check verdicts. */
    produce(job, factCheck) {
      if (job.status === 'quoted') h.act('fundJob', { jobId: job.id, paymentRef: `SIM-${job.number}` });
      h.act('startJob', { jobId: job.id });
      const intentId = h.state.lastJobIntent;
      h.act('dispatch', { intentId });
      const intent = h.state.intents.find(i => i.id === intentId);
      const { markdown, retrievedUrls, evidence } = writeSimReport(intent.task.brief, intent.id);
      h.act('record', { intentId, result: { outcome: 'succeeded', actualCost: 400, report: markdown, retrievedUrls, evidence, factCheck: typeof factCheck === 'function' ? factCheck(markdown) : factCheck } });
      return h.state.jobs.find(j => j.id === job.id);
    },
  };
  h.act('pilotSettings', { minTier: 0, maxAttempts: 2 }, OWNER);
  return h;
}
const job = (h, brief = {}) => { h.act('createJob', { customer: 'Contoso', customerEmail: 'buyer@contoso.test', brief: { question: QUESTION, tier: 'brief', ...brief }, portalToken: 'P'.repeat(40) }); return h.state.jobs[0]; };

// ---- verified option: pricing and claim rules ------------------------------------------

test('verified option adds a tier surcharge and one more worst-case request to the quote', () => {
  assert.equal(validateBrief({ question: QUESTION }).factCheck, false);
  assert.throws(() => validateBrief({ question: QUESTION, factCheck: 'yes' }), /true or false/);
  for (const tier of ['brief', 'standard', 'deep']) {
    const plain = quoteResearch(validateBrief({ question: QUESTION, tier }), DEFAULT_RATES);
    const verified = quoteResearch(validateBrief({ question: QUESTION, tier, factCheck: true }), DEFAULT_RATES);
    assert.equal(verified.price - plain.price, FACT_CHECK.surcharge[tier]);
    const perRequest = (plain.maxCost - validateBrief({ question: QUESTION, tier }).maxSearches * DEFAULT_RATES.perSearch) / DEFAULT_RATES.maxRequests;
    assert.equal(verified.maxCost - plain.maxCost, perRequest, 'exactly one extra request at its ceiling');
    assert.ok(verified.worstCaseMargin > 0.25, `${tier} verified clears the default margin floor`);
  }
});

test('claims are the cited sentences of the body; the checker must cover every one', () => {
  const brief = validateBrief({ question: QUESTION, tier: 'brief', factCheck: true });
  const { markdown, retrievedUrls, evidence } = writeSimReport(brief, 'seed-1');
  const claims = extractClaims(markdown);
  assert.ok(claims.length > 10);
  assert.ok(claims.every(c => /\[\d+\]/.test(c.text) && c.cites.length));
  assert.ok(!claims.some(c => /Placeholder source/.test(c.text)), 'the Sources list is not a claim');

  const pass = verifyReport(brief, markdown, { retrievedUrls, evidence, simulated: true, factCheck: simFactCheck(markdown) });
  assert.equal(pass.passed, true);
  assert.equal(pass.factCheck.supported, claims.length);

  const bad = verifyReport(brief, markdown, { retrievedUrls, evidence, simulated: true, factCheck: simFactCheck(markdown, true) });
  const check = bad.checks.find(c => c.id === 'factcheck');
  assert.equal(check.passed, false);
  assert.match(check.detail, /^Unsupported: "Observed/);

  const partial = simFactCheck(markdown); partial.verdicts.pop();
  assert.match(verifyReport(brief, markdown, { retrievedUrls, evidence, factCheck: partial }).checks.find(c => c.id === 'factcheck').detail, /1 of \d+ claims were not checked/);

  const unclear = simFactCheck(markdown);
  const limit = Math.floor(claims.length * FACT_CHECK.maxUnclearShare);
  unclear.verdicts.slice(0, limit).forEach(v => { v.verdict = 'unclear'; });
  assert.equal(verifyReport(brief, markdown, { retrievedUrls, evidence, factCheck: unclear }).checks.find(c => c.id === 'factcheck').passed, true, 'up to 10% unclear is allowed');
  unclear.verdicts[limit].verdict = 'unclear';
  assert.equal(verifyReport(brief, markdown, { retrievedUrls, evidence, factCheck: unclear }).checks.find(c => c.id === 'factcheck').passed, false);

  assert.match(verifyReport(brief, markdown, { retrievedUrls, evidence }).checks.find(c => c.id === 'factcheck').detail, /were not checked/, 'no checker result fails');
  assert.equal(verifyReport(validateBrief({ question: QUESTION, tier: 'brief' }), markdown, { retrievedUrls, evidence }).checks.some(c => c.id === 'factcheck'), false, 'plain jobs have no fact check');
  assert.equal(factCheckSummary(markdown, { verdicts: [{ id: 'c1', verdict: 'made-up' }] }).missing, claims.length, 'unknown verdicts do not count');
});

test('engine: a verified job is delivered only when every claim is supported; an unsupported claim is sent back with its text', () => {
  const h = harness();
  const j = job(h, { factCheck: true });
  assert.equal(j.quote.price, 4_900 + FACT_CHECK.surcharge.brief);
  const first = h.produce(j, md => simFactCheck(md, true));
  assert.equal(first.status, 'needs_revision');
  assert.match(first.revisionNote, /fact check\): Unsupported: "/);
  assert.equal(first.report.verification.factCheck.unsupported.length, 1);
  const second = h.produce(first, md => simFactCheck(md));
  assert.equal(second.status, 'in_review');
  assert.equal(second.report.verification.factCheck.unsupported.length, 0);
  assert.equal(trialBalance(h.state.balances).balanced, true);
});

test('engine: malformed checker output is dropped, so the claims count as unchecked', () => {
  const h = harness();
  const j = job(h, { factCheck: true });
  const done = h.produce(j, _md => ({ checker: 'x'.repeat(500), verdicts: [{ id: 'c1', verdict: 'supported' }, { id: 7, verdict: 'supported' }, { id: 'c2', verdict: 'trust me' }, null] }));
  assert.equal(done.status, 'needs_revision');
  assert.equal(done.report.verification.factCheck.checker.length, 60);
  assert.equal(done.report.verification.factCheck.checked, 1);
});

// ---- public order requests -------------------------------------------------------------

test('order requests: refused until the owner publishes the link; the public may only submit', () => {
  const h = harness();
  const ask = { customer: 'Fabrikam', email: 'cfo@fabrikam.test', question: QUESTION, tier: 'standard', template: 'vendor', factCheck: true };
  assert.throws(() => h.act('submitInquiry', ask, PUBLIC), /not taking requests/);
  assert.throws(() => h.act('setOrderLink', { token: 'O'.repeat(40) }, OPERATOR), /owner role/);
  h.act('setOrderLink', { token: 'O'.repeat(40) }, OWNER);
  assert.throws(() => h.act('submitInquiry', ask, PUBLIC), /not taking requests/, 'link alone is not enough');
  h.act('pilotSettings', { publicOrders: true, notifyCustomers: true }, OWNER);
  h.act('submitInquiry', ask, PUBLIC);
  const q = h.state.inquiries[0];
  assert.deepEqual([q.number, q.status, q.brief.tier, q.brief.template, q.brief.factCheck], [1, 'new', 'standard', 'vendor', true]);
  assert.equal(h.state.outbox.length, 0, 'a request alone never emails anyone');
  assert.equal(h.state.jobs.length, 0);
  assert.throws(() => h.act('submitInquiry', ask, PUBLIC), /already have this request/);
  assert.throws(() => h.act('submitInquiry', { ...ask, email: 'not-an-email' }, PUBLIC), /not a valid address/);
  assert.throws(() => h.act('submitInquiry', { ...ask, email: '' }, PUBLIC), /email address is required/);
  assert.throws(() => h.act('submitInquiry', { ...ask, question: 'short' }, PUBLIC), /Research question/);
  for (const action of ['createJob', 'quoteInquiry', 'declineInquiry', 'pilotSettings', 'fundJob', 'customerAccept']) assert.equal(authorizeAction(PUBLIC, action).ok, false, action);
});

test('order requests: an operator quotes one into a normal job (customer emailed then) or declines it', () => {
  const h = harness();
  h.act('setOrderLink', { token: 'O'.repeat(40) }, OWNER).act('pilotSettings', { publicOrders: true, notifyCustomers: true }, OWNER);
  h.act('submitInquiry', { customer: 'Fabrikam', email: 'cfo@fabrikam.test', question: QUESTION, tier: 'brief', template: 'market' }, PUBLIC);
  h.act('submitInquiry', { customer: 'Spam Co', email: 'x@spam.test', question: 'Please write my essay about anything at all', tier: 'brief' }, PUBLIC);
  const [spam, real] = h.state.inquiries;
  h.act('quoteInquiry', { inquiryId: real.id, portalToken: 'Q'.repeat(40) });
  const quoted = h.state.jobs[0];
  assert.deepEqual([quoted.customer, quoted.customerEmail, quoted.brief.template, quoted.inquiry, quoted.status], ['Fabrikam', 'cfo@fabrikam.test', 'market', 1, 'quoted']);
  assert.equal(h.state.inquiries.find(q => q.id === real.id).jobId, quoted.id);
  assert.deepEqual(h.state.outbox.map(m => [m.kind, m.to]), [['quote', 'cfo@fabrikam.test']]);
  assert.throws(() => h.act('quoteInquiry', { inquiryId: real.id, portalToken: 'R'.repeat(40) }), /already quoted/);
  h.act('declineInquiry', { inquiryId: spam.id, reason: 'Outside what we sell' });
  assert.equal(h.state.inquiries.find(q => q.id === spam.id).status, 'declined');
  assert.equal(h.state.outbox.length, 1, 'declining sends nothing');
  h.act('setOrderLink', { token: null }, OWNER);
  assert.throws(() => h.act('submitInquiry', { customer: 'Late', email: 'l@late.test', question: QUESTION }, PUBLIC), /not taking requests/);
});

test('order requests: at most 25 wait at once', () => {
  const h = harness();
  h.act('setOrderLink', { token: 'O'.repeat(40) }, OWNER).act('pilotSettings', { publicOrders: true }, OWNER);
  for (let i = 0; i < 25; i++) h.act('submitInquiry', { customer: `C${i}`, email: `c${i}@x.test`, question: `${QUESTION} (${i})` }, PUBLIC);
  assert.throws(() => h.act('submitInquiry', { customer: 'C26', email: 'c26@x.test', question: QUESTION }, PUBLIC), err => err.status === 429);
});

// ---- operational alerts ----------------------------------------------------------------

test('alerts: computed from state, ordered by severity, with stable keys that clear when resolved', () => {
  const h = harness();
  assert.deepEqual(h.view().alerts, []);
  const j = job(h);
  h.act('fundJob', { jobId: j.id, paymentRef: 'SIM-1' }).act('startJob', { jobId: j.id });
  const intentId = h.state.lastJobIntent;
  h.act('dispatch', { intentId }).act('record', { intentId, result: { outcome: 'unknown' } });
  h.act('freeze', { reason: 'Investigating' });
  const alerts = h.view().alerts;
  assert.deepEqual(alerts.map(a => [a.severity, a.area]), [['critical', 'workspace'], ['warning', 'reconciliation']]);
  assert.equal(alerts[1].key, `intent-unknown:${intentId}`);
  assert.match(alerts[1].detail, /stays reserved/);
  h.act('unfreeze', { reason: 'Checked' }, OWNER);
  assert.equal(h.view().alerts.some(a => a.area === 'workspace'), false);
});

test('alerts: a cost overrun pauses the pilot and raises an alert until the owner re-enables it', () => {
  const h = harness();
  const j = job(h);
  h.act('fundJob', { jobId: j.id, paymentRef: 'SIM-1' }).act('startJob', { jobId: j.id });
  const intentId = h.state.lastJobIntent;
  const intent = h.state.intents.find(i => i.id === intentId);
  h.act('dispatch', { intentId });
  const { markdown, retrievedUrls, evidence } = writeSimReport(intent.task.brief, intent.id);
  h.act('record', { intentId, result: { outcome: 'succeeded', actualCost: intent.maxCost + 50, report: markdown, retrievedUrls, evidence } });
  assert.equal(h.state.pilot.enabled, false);
  assert.ok(h.view().alerts.some(a => a.key.startsWith('pilot-overrun:')));
  h.act('pilotSettings', { enabled: true }, OWNER);
  assert.equal(h.view().alerts.some(a => a.key.startsWith('pilot-overrun:')), false);
});

test('alerts: a report waiting over a day for review, order requests and the budget threshold', () => {
  const h = harness();
  h.act('setOrderLink', { token: 'O'.repeat(40) }, OWNER).act('pilotSettings', { publicOrders: true }, OWNER);
  h.act('submitInquiry', { customer: 'Fabrikam', email: 'cfo@fabrikam.test', question: QUESTION }, PUBLIC);
  const j = h.produce(job(h));
  assert.equal(j.status, 'in_review');
  assert.equal(h.view().alerts.some(a => a.key === `review-overdue:${j.id}`), false);
  h.clock.t += 25 * HOUR;
  const v = h.view();
  assert.ok(v.alerts.some(a => a.key === `review-overdue:${j.id}`));
  assert.ok(v.alerts.some(a => a.area === 'sales' && /1 order request waiting/.test(a.title)));
  assert.ok(alertsFor(h.state, new Date(h.clock.t).toISOString(), { committed: 45_000 }).some(a => a.key === 'pilot-budget-80'));
  assert.ok(alertsFor(h.state, new Date(h.clock.t).toISOString(), { ledgerBalanced: false })[0].key === 'ledger-out-of-balance');
});
