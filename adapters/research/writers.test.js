import test from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { createClaudeWriterAdapter } from './claude-writer.js';
import { createSimWriterAdapter, writeSimReport } from './sim-writer.js';
import { validateBrief, quoteResearch, verifyReport, DEFAULT_RATES } from '../../core/research.js';

const brief = validateBrief({ question: 'How are mid-size firms budgeting for AI agent spend controls?', tier: 'brief' });
const quote = quoteResearch(brief);
const intent = (id = 'intent-1') => ({ id, kind: 'research', maxCost: quote.maxCost, task: { brief, expectedCost: quote.expectedCost, maxCost: quote.maxCost, rates: DEFAULT_RATES, attempt: 1, revisionNote: '' } });

/** A stand-in for the SDK client: replays scripted final messages and records each request body. */
function fakeClient(script) {
  const calls = [];
  return {
    calls,
    beta: { messages: { stream(params) {
      calls.push(structuredClone(params));
      const next = script.shift();
      return { finalMessage: async () => { if (next instanceof Error) throw next; return next; } };
    } } },
  };
}

const live = writeSimReport(brief, 'live-seed');
const reportMarkdown = live.markdown.replace(/_Simulated[^\n]*\n/, '');
const searchBlock = { type: 'web_search_tool_result', tool_use_id: 'srv_1', content: live.retrievedUrls.map(url => ({ type: 'web_search_result', url, title: 't' })) };

test('live writer resumes paused server-side turns, meters every attempt and keeps the retrieval log', async () => {
  const client = fakeClient([
    { model: 'claude-opus-5-5', stop_reason: 'pause_turn', container: { id: 'ctr_1' }, content: [{ type: 'server_tool_use', id: 'srv_1', name: 'web_search', input: {} }, searchBlock], usage: { input_tokens: 40_000, output_tokens: 2_000, server_tool_use: { web_search_requests: 3 } } },
    { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [
      { type: 'text', text: reportMarkdown, citations: live.retrievedUrls.map(url => ({ type: 'web_search_result_location', url, title: 't', cited_text: `A quoted passage from ${url} supporting the claim.` })) },
      { type: 'text', text: '' },
    ], usage: { input_tokens: 60_000, output_tokens: 5_000, cache_read_input_tokens: 10_000, server_tool_use: { web_search_requests: 1 } } },
  ]);
  const writer = createClaudeWriterAdapter({ client });
  const result = await writer.execute(intent());
  assert.equal(result.outcome, 'succeeded');
  assert.equal(client.calls.length, 2);
  assert.equal(client.calls[0].model, 'claude-opus-5-5');
  assert.deepEqual(client.calls[0].thinking, { type: 'adaptive' });
  assert.deepEqual(client.calls[0].fallbacks, [{ model: 'claude-opus-4-8' }]);
  assert.equal(client.calls[0].tools[0].max_uses, brief.maxSearches);
  assert.equal(client.calls[1].container, 'ctr_1', 'resumed turns reuse the container');
  assert.equal(client.calls[1].messages.at(-1).role, 'assistant', 'resume appends the paused response unchanged');
  const expected = Math.ceil((100_000 * 400 + 10_000 * 0.1 * 400 + 7_000 * 2_000) / 1_000_000 + 4);
  assert.equal(result.actualCost, expected);
  assert.ok(result.actualCost <= quote.maxCost);
  assert.equal(result.evidence.length, live.retrievedUrls.length, 'cited passages become evidence');
  assert.equal(verifyReport(brief, result.report, { retrievedUrls: result.retrievedUrls, evidence: result.evidence }).passed, true);
  assert.equal(verifyReport(brief, result.report, { retrievedUrls: result.retrievedUrls, evidence: result.evidence.slice(1) }).checks.find(c => c.id === 'support').passed, false);
});

test('fallback attempts in usage.iterations are priced at the fallback rates', async () => {
  const client = fakeClient([{ model: 'claude-opus-4-8', stop_reason: 'end_turn', content: [{ type: 'text', text: reportMarkdown }], usage: { input_tokens: 9, output_tokens: 9, iterations: [{ type: 'message', input_tokens: 1_000_000, output_tokens: 0 }, { type: 'fallback_message', input_tokens: 1_000_000, output_tokens: 0 }] } }]);
  const result = await createClaudeWriterAdapter({ client }).execute(intent());
  assert.equal(result.actualCost, 400 + 500);
  assert.equal(result.model, 'claude-opus-4-8');
});

test('refusals, truncation and client errors are rejected outcomes; dropped connections are unknown', async () => {
  const refused = await createClaudeWriterAdapter({ client: fakeClient([{ stop_reason: 'refusal', stop_details: { category: 'cyber' }, content: [], usage: { input_tokens: 100, output_tokens: 0 } }]) }).execute(intent());
  assert.equal(refused.outcome, 'rejected'); assert.match(refused.note, /cyber/);
  const cut = await createClaudeWriterAdapter({ client: fakeClient([{ stop_reason: 'max_tokens', content: [{ type: 'text', text: 'partial' }], usage: { input_tokens: 100, output_tokens: 32_000 } }]) }).execute(intent());
  assert.equal(cut.outcome, 'rejected'); assert.ok(cut.actualCost > 0, 'a truncated run is still billed');
  const bad = await createClaudeWriterAdapter({ client: fakeClient([Anthropic.APIError.generate(400, { error: { type: 'invalid_request_error', message: 'bad' } }, 'bad', new Headers())]) }).execute(intent());
  assert.equal(bad.outcome, 'rejected'); assert.equal(bad.actualCost, 0);
  const dropped = await createClaudeWriterAdapter({ client: fakeClient([new Anthropic.APIConnectionError({ message: 'socket hang up' })]) }).execute(intent());
  assert.equal(dropped.outcome, 'unknown', 'a dropped connection may have been billed');
  const overloaded = await createClaudeWriterAdapter({ client: fakeClient([Anthropic.APIError.generate(529, { error: { type: 'overloaded_error' } }, 'overloaded', new Headers())]) }).execute(intent());
  assert.equal(overloaded.outcome, 'unknown');
  const misconfigured = await createClaudeWriterAdapter({ client: fakeClient([new Anthropic.AnthropicError('Could not resolve authentication method')]) }).execute(intent());
  assert.equal(misconfigured.outcome, 'rejected', 'a client that never reached the provider cannot have been billed');
  assert.equal(misconfigured.actualCost, 0);
});

test('live writer is idempotent per intent and lookups only answer from its own record', async () => {
  const client = fakeClient([{ stop_reason: 'end_turn', content: [{ type: 'text', text: reportMarkdown }], usage: { input_tokens: 10, output_tokens: 10 } }]);
  const writer = createClaudeWriterAdapter({ client });
  const a = await writer.execute(intent('same')), b = await writer.execute(intent('same'));
  assert.deepEqual(a, b);
  assert.equal(client.calls.length, 1, 'a repeated intent never calls the provider twice');
  assert.equal((await writer.lookup(intent('same'))).outcome, 'succeeded');
  assert.equal((await writer.lookup(intent('other'))).outcome, 'unknown');
  assert.equal(writer.live, true);
});

test('simulated writer is deterministic, stays within the reservation and is labelled as simulated', async () => {
  const w = createSimWriterAdapter({ unknownRate: 0, defectRate: 0 });
  const first = await w.execute(intent('sim-1')), again = await w.execute(intent('sim-1'));
  assert.deepEqual(first, again);
  assert.equal(w.live, false);
  assert.ok(first.actualCost > 0 && first.actualCost <= quote.maxCost);
  assert.equal(verifyReport(brief, first.report, { retrievedUrls: first.retrievedUrls, simulated: true }).passed, true);
  assert.ok(first.retrievedUrls.every(u => u.startsWith('https://example.org/')));
});

// ---- v1.4: verified jobs (claim-level fact check) -------------------------------------------
import { factCheckInput } from './claude-writer.js';
import { extractClaims, FACT_CHECK } from '../../core/research.js';

const vBrief = validateBrief({ question: 'How are mid-size firms budgeting for AI agent spend controls?', tier: 'brief', factCheck: true });
const vQuote = quoteResearch(vBrief);
const vIntent = (id = 'v-1') => ({ id, kind: 'research', maxCost: vQuote.maxCost, task: { brief: vBrief, expectedCost: vQuote.expectedCost, maxCost: vQuote.maxCost, rates: DEFAULT_RATES, attempt: 1, revisionNote: '' } });
const vCitations = live.retrievedUrls.map(url => ({ type: 'web_search_result_location', url, title: 't', cited_text: `A quoted passage from ${url} supporting the claim.` }));
const vWriterMessage = { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: reportMarkdown, citations: vCitations }], usage: { input_tokens: 50_000, output_tokens: 6_000, server_tool_use: { web_search_requests: 4 } } };

test('live writer runs one checking request for a verified job and returns a verdict per claim', async () => {
  const claims = extractClaims(reportMarkdown);
  const verdicts = claims.map((c, i) => ({ id: c.id, verdict: i === 1 ? 'unsupported' : 'supported', note: i === 1 ? 'Passage does not say this.' : '' }));
  const client = fakeClient([vWriterMessage, { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ verdicts }) }], usage: { input_tokens: 12_000, output_tokens: 3_000 } }]);
  const result = await createClaudeWriterAdapter({ client, checkerModel: 'claude-opus-5-5' }).execute(vIntent());
  assert.equal(result.outcome, 'succeeded');
  assert.equal(client.calls.length, 2);
  const check = client.calls[1];
  assert.equal(check.output_config.format.type, 'json_schema');
  assert.deepEqual(check.output_config.format.schema.properties.verdicts.items.properties.verdict.enum, ['supported', 'unsupported', 'unclear']);
  assert.equal(check.tools, undefined, 'the checker gets no web access: only the quoted passages');
  const sent = JSON.parse(check.messages[0].content).claims;
  assert.equal(sent.length, claims.length);
  assert.ok(sent.every(c => c.evidence.length && c.evidence.every(e => /^\[\d+\] A quoted passage/.test(e))), 'each claim carries the passages from the sources it cites');
  assert.equal(result.factCheck.verdicts.length, claims.length);
  const expected = Math.ceil((62_000 * 400 + 9_000 * 2_000) / 1_000_000 + 4);
  assert.equal(result.actualCost, expected, 'the checking request is metered with the report');
  assert.ok(result.actualCost <= vQuote.maxCost);
  const v = verifyReport(vBrief, result.report, { retrievedUrls: result.retrievedUrls, evidence: result.evidence, factCheck: result.factCheck });
  assert.equal(v.checks.find(c => c.id === 'factcheck').passed, false);
  assert.match(v.checks.find(c => c.id === 'factcheck').detail, /Passage does not say this/);
});

test('a checking request that drops is an unknown outcome; a refused or unreadable one fails the fact check', async () => {
  const dropped = await createClaudeWriterAdapter({ client: fakeClient([vWriterMessage, new Anthropic.APIConnectionError({ message: 'socket hang up' })]) }).execute(vIntent('v-2'));
  assert.equal(dropped.outcome, 'unknown');
  const refused = await createClaudeWriterAdapter({ client: fakeClient([vWriterMessage, new Anthropic.BadRequestError(400, { error: { message: 'bad' } }, 'bad', new Headers())]) }).execute(vIntent('v-3'));
  assert.equal(refused.outcome, 'succeeded');
  assert.match(refused.factCheck.error, /HTTP 400/);
  const garbled = await createClaudeWriterAdapter({ client: fakeClient([vWriterMessage, { model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }], usage: { input_tokens: 1, output_tokens: 1 } }]) }).execute(vIntent('v-4'));
  assert.match(garbled.factCheck.error, /unreadable/);
  assert.equal(verifyReport(vBrief, garbled.report, { retrievedUrls: garbled.retrievedUrls, evidence: garbled.evidence, factCheck: garbled.factCheck }).checks.find(c => c.id === 'factcheck').passed, false);
});

test('checker input maps each claim to quotes from exactly the sources it cites', () => {
  const md = '# T\n\n## Summary\n\nFirms spend more [1]. Costs rose 4% [2].\n\n## Sources\n\n1. A — https://a.test/x\n2. B — https://b.test/y?utm_source=z\n';
  const input = factCheckInput(md, [{ url: 'https://a.test/x', quote: 'firms spend more than before' }, { url: 'https://b.test/y', quote: 'costs rose four percent' }]);
  assert.deepEqual(input, [{ id: 'c1', claim: 'Firms spend more [1].', evidence: ['[1] firms spend more than before'] }, { id: 'c2', claim: 'Costs rose 4% [2].', evidence: ['[2] costs rose four percent'] }]);
  assert.ok(FACT_CHECK.maxClaims >= 300);
});

test('simulated writer checks every claim of a verified job and meters the extra request', async () => {
  const sim = createSimWriterAdapter({ unknownRate: 0, defectRate: 0 });
  const result = await sim.execute(vIntent('sim-v'));
  assert.equal(result.factCheck.checker, 'simulated-checker');
  assert.equal(result.factCheck.verdicts.length, extractClaims(result.report).length);
  assert.equal(result.usage.attempts.length, 2);
  assert.equal(verifyReport(vBrief, result.report, { retrievedUrls: result.retrievedUrls, evidence: result.evidence, simulated: true, factCheck: result.factCheck }).passed, true);
});
