// Live research writer: produces a cited report with the Claude API and its web search tool.
// OFF BY DEFAULT. The server builds it only when AUTONOMIX_RESEARCH_PROVIDER=claude, and the engine
// dispatches to it only when the workspace owner has also permitted the live provider.
// Every call spends real money on the operator's API account; the engine has already reserved the
// worst case before this runs, and settles the metered cost this adapter reports afterwards.
import Anthropic from '@anthropic-ai/sdk';
import { meteredCost, extractClaims, parseReport, normalizeUrl, FACT_CHECK, VERDICTS, DEFAULT_RATES } from '../../core/research.js';

export const DEFAULT_RESEARCH_MODEL = 'claude-opus-5-5';
// The fallback runs only when the primary model declines on policy grounds. It is named explicitly
// (not "default") so the rate sheet can price it; DEFAULT_RATES.fallback* are its list prices.
export const DEFAULT_FALLBACK_MODEL = 'claude-opus-4-8';

const SYSTEM_PROMPT = `You are a careful research analyst producing a paid report for a business customer.
Research the question with the web_search tool before writing. Then write the report in Markdown with this exact structure:
- One H1 line with the report title.
- The required sections, each as an H2 heading with exactly the given wording, in the given order.
- Inline numeric citations like [1] or [2] immediately after every claim that relies on a source, and in every paragraph that states a figure, percentage, amount or date.
- A final "## Sources" section: a numbered list "n. Title — URL" containing only pages returned by your web searches. Every listed source must be cited at least once, and every citation number must appear in the list.
Stay within the word range for the body (the Sources list does not count). Say plainly where evidence is thin, conflicting or dated.
Never promise outcomes: do not write "guaranteed", "risk-free", "proven to", "100% accurate" or similar certainty claims.
Return only the report.`;

// The checker sees only each claim and the passages quoted from the sources it cites, not the writer's
// reasoning or the open web: it judges whether the quoted evidence backs the claim as written.
const CHECK_PROMPT = `You are an independent fact checker for a paid research report.
For each claim you receive the passages that were quoted from the sources the claim cites.
Judge only whether those passages support the claim as written:
- "supported": the passages state or directly imply the claim, including any figures, dates and named entities.
- "unsupported": the passages contradict the claim, or the claim adds figures, dates, entities or certainty the passages do not contain.
- "unclear": the passages are related but too thin to decide.
Return one verdict for every claim id, with a short note for any verdict other than "supported".`;

const VERDICT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['verdicts'],
  properties: { verdicts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'verdict', 'note'],
    properties: { id: { type: 'string' }, verdict: { type: 'string', enum: [...VERDICTS] }, note: { type: 'string' } } } } },
};

/** The checking request's input: each claim with the passages quoted from the sources it cites. */
export function factCheckInput(report, evidence) {
  const sources = new Map(parseReport(report).sources.map(s => [s.n, normalizeUrl(s.url)]));
  const quotes = new Map();
  for (const e of evidence) { const k = normalizeUrl(e.url); if (!quotes.has(k)) quotes.set(k, []); if (quotes.get(k).length < 6) quotes.get(k).push(e.quote); }
  return extractClaims(report).map(c => ({ id: c.id, claim: c.text, evidence: c.cites.flatMap(n => (quotes.get(sources.get(n)) || []).map(q => `[${n}] ${q}`)) }));
}

function briefMessage(task) {
  const b = task.brief;
  const lines = [
    `Research question: ${b.question}`,
    `Audience: ${b.audience}`,
    b.scope ? `Scope notes: ${b.scope}` : null,
    `Required sections, in order: ${b.sections.join(' | ')}`,
    `Body length: ${b.minWords}–${b.maxWords} words.`,
    `Use at least ${b.minSources} distinct sources found by web search.`,
    task.attempt > 1 && task.revisionNote ? `This is revision ${task.attempt}. The previous draft was returned with this note: ${task.revisionNote}` : null,
  ];
  return lines.filter(Boolean).join('\n');
}

/** Collects provider usage per attempt from a final message. `usage.iterations` is the per-attempt record when present. */
function addUsage(total, message) {
  const u = message.usage || {};
  const iterations = Array.isArray(u.iterations) && u.iterations.length ? u.iterations : [{ type: 'message', ...u }];
  for (const it of iterations) {
    total.attempts.push({
      fallback: it.type === 'fallback_message',
      inputTokens: it.input_tokens || 0, outputTokens: it.output_tokens || 0,
      cacheCreationTokens: it.cache_creation_input_tokens || 0, cacheReadTokens: it.cache_read_input_tokens || 0,
    });
  }
  total.searches += u.server_tool_use?.web_search_requests || 0;
  total.requests += 1;
}

/**
 * URLs the provider actually returned from searches, plus any it attached as citations, and the
 * passages it quoted from them (`cited_text` on web search citations): the evidence the support check reads.
 */
function collectSources(message, into, evidence) {
  for (const block of message.content || []) {
    if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) for (const r of block.content) if (r?.url) into.add(r.url);
    if (block.type === 'text' && Array.isArray(block.citations)) for (const c of block.citations) {
      if (c?.url) into.add(c.url);
      if (c?.url && typeof c.cited_text === 'string' && c.cited_text.trim()) evidence.push({ url: c.url, quote: c.cited_text.trim().slice(0, 600) });
    }
  }
}

const reportText = message => (message.content || []).filter(b => b.type === 'text').map(b => b.text).join('');

export function createClaudeWriterAdapter({ client = new Anthropic(), model = DEFAULT_RESEARCH_MODEL, fallbackModel = DEFAULT_FALLBACK_MODEL, checkerModel = model, effort = 'high', timeoutMs = 15 * 60_000, maxResumes = 3 } = {}) {
  // The provider has no lookup by our idempotency key. Results are deduplicated in-process here, and the
  // runtime saves every finished result to the database before recording it, so a restart after a call
  // finished recovers it. A call still running when the process stopped stays unknown until resolved by hand.
  const results = new Map();

  async function run(intent) {
    const task = intent.task;
    const rates = task.rates || DEFAULT_RATES;
    const usage = { attempts: [], searches: 0, requests: 0 };
    const urls = new Set();
    const evidence = [];
    const messages = [{ role: 'user', content: briefMessage(task) }];
    let container;
    let finalMessage = null;
    const cost = () => meteredCost(usage, rates);
    try {
      for (let turn = 0; turn <= maxResumes && usage.requests < rates.maxRequests; turn++) {
        const stream = client.beta.messages.stream({
          model,
          max_tokens: rates.maxOutputTokens,
          system: SYSTEM_PROMPT,
          messages,
          tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: task.brief.maxSearches }],
          thinking: { type: 'adaptive' },
          output_config: { effort },
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: [{ model: fallbackModel }],
          ...(container ? { container } : {}),
        });
        const message = await stream.finalMessage();
        addUsage(usage, message);
        collectSources(message, urls, evidence);
        if (message.container?.id) container = message.container.id;
        finalMessage = message;
        if (message.stop_reason !== 'pause_turn') break;
        messages.push({ role: 'assistant', content: message.content }); // resume the server-side loop unchanged
      }
    } catch (error) {
      // A dropped connection or server error may still have been billed: the outcome is unknown, never "nothing happened".
      if (error instanceof Anthropic.APIConnectionError || (error instanceof Anthropic.APIError && (error.status === undefined || error.status >= 500))) {
        return { outcome: 'unknown', note: `Provider call interrupted: ${error.message}`.slice(0, 300), usage };
      }
      if (error instanceof Anthropic.APIError) return { outcome: 'rejected', actualCost: cost(), note: `Provider refused the request (HTTP ${error.status}).`, usage };
      // A client-side error before any response (e.g. missing credentials) never reached the provider.
      if (error instanceof Anthropic.AnthropicError && usage.requests === 0) return { outcome: 'rejected', actualCost: 0, note: `Provider client not usable: ${error.message}`.slice(0, 300), usage };
      throw error;
    }
    const base = () => ({ actualCost: cost(), usage, model: finalMessage?.model || model, retrievedUrls: [...urls], evidence, providerRef: `claude-writer:${intent.id}` });
    if (!finalMessage) return { outcome: 'rejected', note: 'Request budget exhausted before the provider answered.', ...base() };
    if (finalMessage.stop_reason === 'refusal') return { outcome: 'rejected', note: `Provider declined the brief (${finalMessage.stop_details?.category || 'no category'}).`, ...base() };
    if (finalMessage.stop_reason === 'max_tokens') return { outcome: 'rejected', note: 'Report was cut off at the output limit.', ...base() };
    if (finalMessage.stop_reason === 'pause_turn') return { outcome: 'rejected', note: 'Research did not finish within the allowed requests.', ...base() };
    const report = reportText(finalMessage);
    if (!task.brief.factCheck) return { outcome: 'succeeded', report, ...base() };
    try {
      return { outcome: 'succeeded', report, factCheck: await checkClaims(report, evidence, rates, usage), ...base() };
    } catch (error) {
      // The report was produced and billed; a checking request that may have been billed too makes the whole outcome unknown.
      if (error instanceof Anthropic.APIConnectionError || (error instanceof Anthropic.APIError && (error.status === undefined || error.status >= 500))) {
        return { outcome: 'unknown', note: `Fact check interrupted: ${error.message}`.slice(0, 300), usage };
      }
      if (error instanceof Anthropic.APIError) return { outcome: 'succeeded', report, factCheck: { checker: checkerModel, verdicts: [], error: `Checker refused the request (HTTP ${error.status}).` }, ...base() };
      throw error;
    }
  }

  /** One checking request: a verdict per cited claim, as structured output. Its usage is metered with the report's. */
  async function checkClaims(report, evidence, rates, usage) {
    const claims = factCheckInput(report, evidence);
    if (!claims.length) return { checker: checkerModel, verdicts: [], error: 'The report has no cited claims.' };
    if (claims.length > FACT_CHECK.maxClaims) return { checker: checkerModel, verdicts: [], error: `Too many claims to check (${claims.length}).` };
    const stream = client.beta.messages.stream({
      model: checkerModel,
      max_tokens: rates.maxOutputTokens,
      system: CHECK_PROMPT,
      messages: [{ role: 'user', content: JSON.stringify({ claims }) }],
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: VERDICT_SCHEMA } },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: [{ model: fallbackModel }],
    });
    const message = await stream.finalMessage();
    addUsage(usage, message);
    const checker = message.model || checkerModel;
    if (message.stop_reason !== 'end_turn') return { checker, verdicts: [], error: `Checker stopped early (${message.stop_reason}).` };
    try {
      const parsed = JSON.parse(reportText(message));
      const verdicts = (Array.isArray(parsed?.verdicts) ? parsed.verdicts : []).filter(v => v && typeof v.id === 'string' && VERDICTS.includes(v.verdict))
        .slice(0, FACT_CHECK.maxClaims + 50).map(v => ({ id: v.id.slice(0, 10), verdict: v.verdict, note: typeof v.note === 'string' ? v.note.slice(0, 200) : '' }));
      return { checker, verdicts };
    } catch { return { checker, verdicts: [], error: 'Checker returned unreadable output.' }; }
  }

  return {
    name: 'claude-writer',
    live: true,
    timeoutMs,
    model,
    checkerModel,
    async execute(intent) {
      if (!results.has(intent.id)) {
        results.set(intent.id, run(intent));
        if (results.size > 500) results.delete(results.keys().next().value);
      }
      return results.get(intent.id);
    },
    async lookup(intent) {
      return results.has(intent.id) ? results.get(intent.id) : { outcome: 'unknown', note: 'No in-process record; resolve from the provider console.' };
    },
  };
}
