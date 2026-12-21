import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, ACCOUNTS } from './engine.js';
import { balanceOf, trialBalance, rebuildBalances } from './ledger.js';
import { validateBrief, quoteResearch, verifyReport, meteredCost, parseReport, DEFAULT_RATES, REPORT_TIERS } from './research.js';
import { writeSimReport } from '../adapters/research/sim-writer.js';

const OWNER = { kind: 'user', role: 'owner', id: 'u-owner', label: 'owner@example.com' };
const OPERATOR = { kind: 'user', role: 'operator', id: 'u-op', label: 'op@example.com' };
const VIEWER = { kind: 'user', role: 'viewer', id: 'u-view', label: 'viewer@example.com' };
const SYSTEM = { kind: 'system', id: 'scheduler', label: 'scheduler' };
const AGENT = { kind: 'agent', id: 'agent-atlas', label: 'Atlas' };
const QUESTION = 'How are mid-size firms budgeting for AI agent spend controls?';

function harness() {
  let t = Date.parse('2026-12-01T00:00:00.000Z'), n = 0;
  const engine = createEngine({ now: () => new Date(t += 1000).toISOString(), id: () => `id-${++n}` });
  const init = engine.initialize();
  const h = {
    engine, state: init.state, journal: [...init.journal],
    act(action, payload = {}, actor = OPERATOR) { const r = engine.mutate(h.state, action, payload, actor); h.state = r.state; h.journal.push(...r.journal); return h; },
    view: () => engine.present(h.state),
    job: () => h.state.jobs[0],
    /** Starts production and records the given adapter result, as the runtime does. */
    produce(result) {
      h.act('startJob', { jobId: h.job().id });
      const intentId = h.state.lastJobIntent;
      h.act('dispatch', { intentId });
      const intent = h.state.intents.find(i => i.id === intentId);
      h.act('record', { intentId, result: typeof result === 'function' ? result(intent) : result });
      return intent;
    },
  };
  return h;
}

function goodResult(intent, { cost = 300 } = {}) {
  const { markdown, retrievedUrls, evidence } = writeSimReport(intent.task.brief, intent.id);
  return { outcome: 'succeeded', actualCost: cost, report: markdown, retrievedUrls, evidence };
}

function newJob(h, brief = { question: QUESTION, tier: 'brief' }) {
  h.act('pilotSettings', { minTier: 0 }, OWNER);
  h.act('createJob', { customer: 'Northwind Ltd', brief });
  h.act('fundJob', { jobId: h.job().id, paymentRef: 'SIM-0001' });
  return h.job();
}

function assertBooksBalance(h) {
  const v = h.view();
  assert.equal(trialBalance(h.state.balances).balanced, true);
  assert.deepEqual(rebuildBalances(h.journal), h.state.balances);
  assert.equal(v.summary.reconciled, true, 'own capital must equal contributions plus net results');
}

// ---- research rules ------------------------------------------------------------

test('briefs are validated and always require a Sources section', () => {
  const b = validateBrief({ question: QUESTION, tier: 'deep', sections: ['Summary', 'Market size'] });
  assert.deepEqual(b.sections, ['Summary', 'Market size', 'Sources']);
  assert.equal(b.maxWords, REPORT_TIERS.deep.maxWords);
  assert.throws(() => validateBrief({ question: 'short' }), /Research question/);
  assert.throws(() => validateBrief({ question: QUESTION, tier: 'premium' }), /Tier must be one of/);
  assert.throws(() => validateBrief({ question: QUESTION, sections: ['A', 'a'] }), /unique/);
});

test('quotes reserve the worst case: every request at its token ceiling on the dearer model, twice for fallback', () => {
  const brief = validateBrief({ question: QUESTION, tier: 'standard' });
  const q = quoteResearch(brief, DEFAULT_RATES);
  const perRequest = (250_000 * 500 + 32_000 * 2_500) / 1_000_000;
  assert.equal(q.maxCost, Math.ceil(perRequest * 4 * 2 + brief.maxSearches * 1));
  assert.ok(q.expectedCost < q.maxCost && q.price === REPORT_TIERS.standard.price && q.worstCaseMargin > 0);
});

test('metered cost prices fallback attempts at fallback rates and rounds up', () => {
  const cost = meteredCost({ requests: 1, searches: 3, attempts: [{ inputTokens: 1_000_000, outputTokens: 0 }, { inputTokens: 0, outputTokens: 100_000, fallback: true }] }, DEFAULT_RATES);
  assert.equal(cost, 400 + 250 + 3);
  assert.equal(meteredCost({ attempts: [{ inputTokens: 1 }] }, DEFAULT_RATES), 1);
});

test('verification catches missing sections, dangling citations, unretrieved sources, uncited figures and guarantees', () => {
  const brief = validateBrief({ question: QUESTION, tier: 'brief' });
  const good = writeSimReport(brief, 'seed-1');
  assert.equal(verifyReport(brief, good.markdown, { retrievedUrls: good.retrievedUrls, simulated: true }).passed, true);
  const failed = (md, opts = { retrievedUrls: good.retrievedUrls }) => verifyReport(brief, md, opts).checks.filter(c => !c.passed).map(c => c.id);
  assert.deepEqual(failed(good.markdown, { retrievedUrls: [] }), ['provenance'], 'sources not in the retrieval log are fabricated');
  assert.ok(failed(good.markdown.replace('## Findings', '## Other')).includes('sections'));
  assert.ok(failed(good.markdown.replace('[1]', '[99]')).includes('citations'));
  assert.ok(failed(good.markdown.replace('## Findings\n', '## Findings\n\nRevenue rose 40% in 2025.\n')).includes('figures'));
  assert.ok(failed(good.markdown.replace('## Findings\n', '## Findings\n\nThis approach is guaranteed to work [1].\n')).includes('claims'));
  assert.ok(verifyReport(brief, good.markdown.replace('Simulated report', 'Report'), { retrievedUrls: good.retrievedUrls, simulated: true }).checks.find(c => c.id === 'disclosure').passed === false);
  assert.equal(parseReport(good.markdown).sources.length, brief.minSources + 1);
});

// ---- job lifecycle and money -----------------------------------------------------

test('a customer prepayment is a liability, not revenue or capital, until the customer accepts', () => {
  const h = harness();
  const before = h.view().summary;
  const job = newJob(h);
  const held = h.view();
  assert.equal(job.status, 'funded');
  assert.equal(balanceOf(h.state.balances, ACCOUNTS.customerFunds(job.id)), job.quote.price);
  assert.equal(balanceOf(h.state.balances, ACCOUNTS.deposits(job.id)), -job.quote.price);
  assert.equal(held.summary.totalBalance, before.totalBalance, 'customer money is not owner capital');
  assert.equal(held.summary.totalRevenue, before.totalRevenue);
  assert.equal(held.summary.customerFunds, job.quote.price);
  assertBooksBalance(h);
});

test('happy path: reserve, produce, pass checks, human review, customer accepts, revenue recognised', () => {
  const h = harness();
  const job = newJob(h);
  const atlasBefore = h.view().agents.find(a => a.id === job.agentId);
  const intent = h.produce(i => goodResult(i, { cost: 300 }));
  assert.equal(intent.maxCost, job.quote.maxCost);
  assert.equal(h.job().status, 'in_review');
  assert.equal(h.job().report.verification.passed, true);
  assert.equal(h.job().cost, 300);
  assertBooksBalance(h);
  h.act('approveDelivery', { jobId: job.id });
  h.act('customerAccept', { jobId: job.id });
  const done = h.job(), v = h.view(), atlas = v.agents.find(a => a.id === job.agentId);
  assert.equal(done.status, 'completed');
  assert.equal(done.revenue, job.quote.price);
  assert.equal(atlas.revenue - atlasBefore.revenue, job.quote.price);
  assert.equal(atlas.costs - atlasBefore.costs, 300 + 900, 'research usage plus a Brief spot-check review');
  assert.equal(done.reviewCost, 900);
  assert.equal(atlas.evidence.settled, 1, 'a completed job counts once as autonomy evidence');
  assert.equal(v.pilot.completed, 1);
  assert.equal(v.summary.customerFunds, 0);
  assert.equal(balanceOf(h.state.balances, ACCOUNTS.reserved(job.agentId)), 0);
  assertBooksBalance(h);
});

test('failed checks send the job back for revision; a second failure returns the prepayment and absorbs the cost', () => {
  const h = harness();
  const job = newJob(h);
  h.produce({ outcome: 'succeeded', actualCost: 200, report: '# Draft\n\n## Summary\n\nToo short.', retrievedUrls: [] });
  assert.equal(h.job().status, 'needs_revision');
  assert.match(h.job().revisionNote, /Required sections/);
  const capitalBefore = h.view().summary.totalBalance;
  h.produce({ outcome: 'rejected', actualCost: 150, note: 'aborted' });
  const failed = h.job(), v = h.view();
  assert.equal(failed.status, 'failed');
  assert.equal(failed.cost, 350);
  assert.equal(v.summary.customerFunds, 0, 'customer gets the prepayment back');
  assert.equal(v.summary.totalBalance, capitalBefore - 150);
  assert.equal(v.agents.find(a => a.id === job.agentId).evidence.settled, 1);
  assertBooksBalance(h);
});

test('a dispute after delivery books revenue and a full refund, so refund rate reflects it', () => {
  const h = harness();
  const job = newJob(h);
  h.produce(i => goodResult(i, { cost: 250 }));
  h.act('approveDelivery', { jobId: job.id });
  assert.throws(() => h.act('customerDispute', { jobId: job.id }), /Dispute reason/);
  h.act('customerDispute', { jobId: job.id, reason: 'Did not cover EU firms' });
  const v = h.view(), a = v.agents.find(x => x.id === job.agentId);
  assert.equal(h.job().status, 'refunded');
  assert.equal(a.evidence.refunds, job.quote.price);
  assert.equal(v.summary.customerFunds, 0);
  assertBooksBalance(h);
});

test('unknown production outcomes keep the reservation until reconciled; owners can resolve by hand with evidence', () => {
  const h = harness();
  const job = newJob(h);
  const intent = h.produce({ outcome: 'unknown' });
  assert.equal(h.state.intents.find(i => i.id === intent.id).status, 'unknown');
  assert.equal(balanceOf(h.state.balances, ACCOUNTS.reserved(job.agentId)), job.quote.maxCost);
  assert.equal(h.view().pilot.committed, job.quote.maxCost);
  assert.throws(() => h.act('resolveUnknown', { intentId: intent.id, outcome: 'succeeded', actualCost: 90, evidence: 'console log 42' }, OPERATOR), /owner role/);
  assert.throws(() => h.act('resolveUnknown', { intentId: intent.id, outcome: 'succeeded', actualCost: 90 }, OWNER), /evidence/);
  h.act('resolveUnknown', { intentId: intent.id, outcome: 'succeeded', actualCost: 90, evidence: 'console log 42' }, OWNER);
  assert.equal(h.job().status, 'needs_revision', 'no deliverable was recovered, so the job needs another attempt');
  assert.equal(balanceOf(h.state.balances, ACCOUNTS.reserved(job.agentId)), 0);
  assertBooksBalance(h);
});

test('a cost overrun is booked honestly, paid from agent cash, and pauses the pilot', () => {
  const h = harness();
  const job = newJob(h);
  h.produce(i => goodResult(i, { cost: job.quote.maxCost + 500 }));
  const v = h.view();
  assert.equal(h.job().cost, job.quote.maxCost + 500);
  assert.equal(v.pilot.enabled, false);
  assert.ok(h.journal.some(e => e.kind === 'overrun' && e.lines.some(l => l.amount === 500)));
  assert.throws(() => h.act('createJob', { customer: 'Next', brief: { question: QUESTION } }), /paused/);
  assertBooksBalance(h);
});

test('production is gated by tier, pilot budget, per-job cap, freeze and attempt limit', () => {
  const h = harness();
  h.act('createJob', { customer: 'Northwind Ltd', brief: { question: QUESTION, tier: 'brief' } });
  h.act('fundJob', { jobId: h.job().id, paymentRef: 'SIM-1' });
  assert.throws(() => h.act('startJob', { jobId: h.job().id }), /requires T1/, 'seeded agents are T0 and the pilot defaults to T1');
  h.act('pilotSettings', { minTier: 0 }, OWNER);
  assert.throws(() => h.act('pilotSettings', { totalBudget: 1000 }, OPERATOR), /owner role/);
  h.act('pilotSettings', { totalBudget: h.job().quote.maxCost - 1 }, OWNER);
  assert.throws(() => h.act('startJob', { jobId: h.job().id }), /remaining pilot budget/);
  h.act('pilotSettings', { totalBudget: 50_000 }, OWNER);
  h.act('freeze', { reason: 'drill' });
  assert.throws(() => h.act('startJob', { jobId: h.job().id }), /frozen/);
  h.act('unfreeze', { reason: 'drill over' }, OWNER);
  assert.throws(() => h.act('pilotSettings', { maxJobCost: 100 }, OWNER) && h.act('createJob', { customer: 'X', brief: { question: QUESTION } }), /per-job cap/);
  h.act('pilotSettings', { maxJobCost: 5_000, maxAttempts: 1 }, OWNER);
  h.produce({ outcome: 'succeeded', actualCost: 10, report: '# x\n## Summary\nshort' });
  assert.equal(h.job().status, 'failed', 'with one attempt allowed, a failed check ends the job');
  assertBooksBalance(h);
});

test('live production needs the owner permission; agents and the scheduler cannot run the pilot', () => {
  const h = harness();
  const job = newJob(h);
  assert.throws(() => h.act('startJob', { jobId: job.id, adapter: 'claude-writer', live: true }), /not permitted the live provider/);
  h.act('pilotSettings', { liveProviderAllowed: true }, OWNER);
  h.act('startJob', { jobId: job.id, adapter: 'claude-writer', live: true });
  assert.equal(h.state.intents.find(i => i.id === h.state.lastJobIntent).live, true);
  for (const actor of [AGENT, SYSTEM]) assert.throws(() => h.act('createJob', { customer: 'X', brief: { question: QUESTION } }, actor), /cannot/);
  assert.throws(() => h.act('createJob', { customer: 'X', brief: { question: QUESTION } }, VIEWER), /operator role/);
});

test('cancelling a funded job returns the prepayment; payments must match the quote', () => {
  const h = harness();
  h.act('pilotSettings', { minTier: 0 }, OWNER);
  h.act('createJob', { customer: 'Northwind Ltd', brief: { question: QUESTION } });
  assert.throws(() => h.act('fundJob', { jobId: h.job().id, paymentRef: 'P', amount: 1 }), /equal the quoted price/);
  h.act('fundJob', { jobId: h.job().id, paymentRef: 'P' });
  h.act('cancelJob', { jobId: h.job().id, reason: 'Customer withdrew' });
  assert.equal(h.job().status, 'cancelled');
  assert.equal(h.view().summary.customerFunds, 0);
  assert.equal(h.view().summary.totalRevenue, harness().view().summary.totalRevenue);
  assertBooksBalance(h);
});

test('human review time is charged as an expense on every review decision, and owners can set it to zero', () => {
  const h = harness();
  const job = newJob(h);
  h.act('pilotSettings', { maxAttempts: 2 }, OWNER);
  h.produce(i => goodResult(i, { cost: 100 }));
  h.act('returnForRevision', { jobId: job.id, note: 'Add a section on EU firms' });
  assert.equal(h.job().reviewCost, 900, 'Brief jobs get a spot check by default');
  assert.equal(h.job().status, 'needs_revision');
  h.act('pilotSettings', { reviewCost: 0 }, OWNER);
  assert.deepEqual(h.state.pilot.reviewCosts, { brief: 0, standard: 0, deep: 0 }, 'the 1.1 single setting still applies to every tier');
  h.produce(i => goodResult(i, { cost: 100 }));
  h.act('approveDelivery', { jobId: job.id });
  assert.equal(h.job().reviewCost, 900);
  assert.equal(h.job().cost, 1_100);
  assert.ok(h.journal.some(e => e.kind === 'review' && e.lines.some(l => l.account === ACCOUNTS.review(job.agentId))));
  assertBooksBalance(h);
});

test('open job limit holds, and older workspaces without pilot state are upgraded in place', () => {
  const h = harness();
  h.act('pilotSettings', { maxOpenJobs: 1 }, OWNER);
  h.act('createJob', { customer: 'A', brief: { question: QUESTION } });
  assert.throws(() => h.act('createJob', { customer: 'B', brief: { question: QUESTION } }), /at most 1 open jobs/);
  const legacy = structuredClone(h.state); delete legacy.pilot; delete legacy.jobs; delete legacy.pilotSpent;
  const v = h.engine.present(legacy);
  assert.equal(v.pilot.minTier, 1);
  assert.deepEqual(v.jobs, []);
});


// ---- 1.2: pricing, payments, customer link, quoted evidence ---------------------------

test('each tier has its own review cost and quotes include it in the margin', () => {
  const h = harness();
  h.act('pilotSettings', { minTier: 0 }, OWNER);
  h.act('createJob', { customer: 'A', brief: { question: QUESTION, tier: 'brief' } });
  const q = h.job().quote;
  assert.equal(q.reviewCost, REPORT_TIERS.brief.reviewCost);
  assert.equal(q.worstCaseMargin, (q.price - q.maxCost - q.reviewCost) / q.price);
  h.act('pilotSettings', { reviewCosts: { deep: 6_000 } }, OWNER);
  assert.deepEqual(h.state.pilot.reviewCosts, { brief: 900, standard: 2_500, deep: 6_000 });
  assert.throws(() => h.act('pilotSettings', { reviewCosts: { premium: 1 } }, OWNER), /Unknown tier/);
});

test('the margin guard refuses a quote whose worst case leaves too little margin', () => {
  const h = harness();
  h.act('pilotSettings', { minTier: 0, reviewCosts: { brief: 3_000 }, minMargin: 25 }, OWNER);
  assert.throws(() => h.act('createJob', { customer: 'A', brief: { question: QUESTION, tier: 'brief' } }), /below the pilot minimum of 25%/);
  h.act('pilotSettings', { minMargin: 0 }, OWNER);
  h.act('createJob', { customer: 'A', brief: { question: QUESTION, tier: 'brief' } });
  assert.equal(h.job().status, 'quoted');
});

test('changing the rate sheet records when the owner last reviewed it', () => {
  const h = harness();
  assert.equal(h.view().pilot.ratesReviewedAt, null);
  h.act('pilotSettings', { rates: { perSearch: 2 } }, OWNER);
  assert.ok(h.view().pilot.ratesReviewedAt);
});

test('a provider-confirmed payment funds the job once, ignores retries and cannot do anything else', () => {
  const h = harness();
  const PROVIDER = { kind: 'provider', id: 'payments', label: 'payment provider' };
  h.act('pilotSettings', { minTier: 0 }, OWNER);
  h.act('createJob', { customer: 'A', brief: { question: QUESTION, tier: 'brief' }, portalToken: 'tok_'.padEnd(40, 'x') });
  const job = h.job();
  assert.throws(() => h.act('paymentReceived', { jobId: job.id, paymentRef: 'pay_1', provider: 'test', amount: job.quote.price - 1 }, PROVIDER), /equal the quoted price/);
  h.act('paymentReceived', { jobId: job.id, paymentRef: 'pay_1', provider: 'test', amount: job.quote.price }, PROVIDER);
  assert.equal(h.job().status, 'funded');
  assert.equal(h.job().payment.status, 'held');
  const entries = h.journal.length;
  h.act('paymentReceived', { jobId: job.id, paymentRef: 'pay_1', provider: 'test', amount: job.quote.price }, PROVIDER);
  assert.equal(h.journal.length, entries, 'a retried webhook books nothing');
  assert.throws(() => h.act('paymentReceived', { jobId: job.id, paymentRef: 'pay_2', provider: 'test', amount: job.quote.price }, PROVIDER), /needs a manual refund/);
  assert.throws(() => h.act('startJob', { jobId: job.id }, PROVIDER), /only confirm payments/);
  assert.throws(() => h.act('paymentReceived', { jobId: job.id, paymentRef: 'pay_3', provider: 'test', amount: 1 }, OPERATOR), /owner role/);
  assertBooksBalance(h);
});

test('a customer link can accept or dispute only its own delivered job', () => {
  const h = harness();
  const job = newJob(h);
  h.produce(i => goodResult(i));
  h.act('approveDelivery', { jobId: job.id });
  const customer = { kind: 'customer', id: `customer:${job.id}`, jobId: job.id, label: 'customer (link)' };
  assert.throws(() => h.act('customerAccept', { jobId: 'another-job' }, customer), /does not grant access/);
  assert.throws(() => h.act('approveDelivery', { jobId: job.id }, customer), /only accept or dispute/);
  h.act('customerAccept', { jobId: job.id }, customer);
  assert.equal(h.job().status, 'completed');
  assert.equal(h.job().history.at(-1).by, 'customer (link)');
  assertBooksBalance(h);
});

test('a source without a quoted passage fails the support check and sends the report back', () => {
  const h = harness();
  const job = newJob(h);
  h.produce(intent => { const r = writeSimReport(intent.task.brief, intent.id, { defect: 'unbacked-source' }); return { outcome: 'succeeded', actualCost: 200, report: r.markdown, retrievedUrls: r.retrievedUrls, evidence: r.evidence }; });
  const check = h.job().report.verification.checks.find(c => c.id === 'support');
  assert.equal(check.passed, false);
  assert.match(check.detail, /No quoted passage for source/);
  assert.equal(h.job().status, 'needs_revision');
  assert.equal(job.id, h.job().id);
});

test('1.1 workspaces keep a deliberate review cost and adopt tier defaults otherwise', () => {
  const h = harness();
  const custom = structuredClone(h.state); custom.pilot = { ...custom.pilot, reviewCost: 1_200 }; delete custom.pilot.reviewCosts; delete custom.pilot.minMargin;
  assert.deepEqual(h.engine.present(custom).pilot.reviewCosts, { brief: 1_200, standard: 1_200, deep: 1_200 });
  const stock = structuredClone(h.state); stock.pilot = { ...stock.pilot, reviewCost: 2_500 }; delete stock.pilot.reviewCosts; delete stock.pilot.minMargin;
  const v = h.engine.present(stock).pilot;
  assert.deepEqual(v.reviewCosts, { brief: 900, standard: 2_500, deep: 4_000 });
  assert.equal(v.minMargin, 25);
});
