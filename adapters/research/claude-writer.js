// Live research writer: produces a cited report with the Claude API and its web search tool.
// OFF BY DEFAULT. The server builds it only when AUTONOMIX_RESEARCH_PROVIDER=claude, and the engine
// dispatches to it only when the workspace owner has also permitted the live provider.
// Every call spends real money on the operator's API account; the engine has already reserved the
// worst case before this runs, and settles the metered cost this adapter reports afterwards.
import Anthropic from '@anthropic-ai/sdk';
import { meteredCost, DEFAULT_RATES } from '../../core/research.js';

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

export function createClaudeWriterAdapter({ client = new Anthropic(), model = DEFAULT_RESEARCH_MODEL, fallbackModel = DEFAULT_FALLBACK_MODEL, effort = 'high', timeoutMs = 15 * 60_000, maxResumes = 3 } = {}) {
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
    const base = { actualCost: cost(), usage, model: finalMessage?.model || model, retrievedUrls: [...urls], evidence, providerRef: `claude-writer:${intent.id}` };
    if (!finalMessage) return { outcome: 'rejected', note: 'Request budget exhausted before the provider answered.', ...base };
    if (finalMessage.stop_reason === 'refusal') return { outcome: 'rejected', note: `Provider declined the brief (${finalMessage.stop_details?.category || 'no category'}).`, ...base };
    if (finalMessage.stop_reason === 'max_tokens') return { outcome: 'rejected', note: 'Report was cut off at the output limit.', ...base };
    if (finalMessage.stop_reason === 'pause_turn') return { outcome: 'rejected', note: 'Research did not finish within the allowed requests.', ...base };
    return { outcome: 'succeeded', report: reportText(finalMessage), ...base };
  }

  return {
    name: 'claude-writer',
    live: true,
    timeoutMs,
    model,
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
