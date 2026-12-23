// Simulated research writer implementing the research execution port.
// It never contacts an external system. Output, usage and failures are deterministic per intent,
// and every report it writes says at the top that it is simulated and its sources are placeholders.
import { rng } from '../../core/market.js';
import { meteredCost, extractClaims, DEFAULT_RATES } from '../../core/research.js';

const TOPICS = ['adoption', 'pricing pressure', 'regulation', 'buyer criteria', 'operating cost', 'vendor landscape', 'integration effort', 'risk controls', 'budget cycles', 'switching costs'];
const VERBS = ['shapes', 'constrains', 'accelerates', 'complicates', 'reframes'];

function sentence(rand, n) {
  const t = TOPICS[Math.floor(rand() * TOPICS.length)], v = VERBS[Math.floor(rand() * VERBS.length)], u = TOPICS[Math.floor(rand() * TOPICS.length)];
  return `Observed ${t} ${v} ${u} for the teams in scope, according to source material [${n}].`;
}

/** Writes a deterministic Markdown report for a brief. `defect` plants one failure for revision testing. */
export function writeSimReport(brief, seed, { defect = null } = {}) {
  const rand = rng(seed);
  const sources = Array.from({ length: brief.minSources + 1 }, (_, i) => ({ n: i + 1, url: `https://example.org/sim/${seed.slice(0, 8)}/source-${i + 1}` }));
  const body = brief.sections.filter(s => s.toLowerCase() !== 'sources');
  const target = Math.round((brief.minWords + brief.maxWords) / 2);
  const perSection = Math.max(20, Math.floor(target / body.length));
  let cite = 0;
  const out = [`# ${brief.question.replace(/\?$/, '')}: research report`, '', '_Simulated report written in sandbox mode. Sources are placeholders on example.org; no real research was performed._', ''];
  for (const heading of body) {
    if (defect === 'missing-section' && heading === body.at(-1)) continue;
    out.push(`## ${heading}`, '');
    let words = 0;
    const para = [];
    while (words < perSection) {
      const s = sentence(rand, (cite++ % sources.length) + 1);
      para.push(s); words += s.split(/\s+/).length;
      if (para.length === 4) { out.push(para.join(' '), ''); para.length = 0; }
    }
    if (para.length) out.push(para.join(' '), '');
  }
  if (defect === 'uncited-figure') out.splice(6, 0, 'Spending on this category grew 47% last year.', '');
  out.push('## Sources', '');
  for (const s of sources) out.push(`${s.n}. Placeholder source ${s.n} — ${s.url}`);
  // One quoted passage per source, as a real writer's citations would carry; `unbacked-source` drops one.
  const evidence = sources.filter(s => !(defect === 'unbacked-source' && s.n === sources.length)).map(s => ({ url: s.url, quote: `Simulated passage ${s.n}: placeholder text standing in for a quoted line of the source.` }));
  return { markdown: out.join('\n'), retrievedUrls: sources.map(s => s.url), evidence };
}

/** Simulated checker: every claim supported, or the middle claim unsupported when asked. Never contacts anything. */
export function simFactCheck(markdown, unsupported = false) {
  const claims = extractClaims(markdown);
  const bad = unsupported ? claims[Math.floor(claims.length / 2)]?.id : null;
  return { checker: 'simulated-checker', verdicts: claims.map(c => c.id === bad
    ? { id: c.id, verdict: 'unsupported', note: 'The quoted passage does not mention this.' }
    : { id: c.id, verdict: 'supported', note: '' }) };
}

export function createSimWriterAdapter({ latencyMs = 0, timeoutMs = 5000, unknownRate = 0.03, defectRate = 0.18 } = {}) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  function produce(intent, seedKey) {
    const rand = rng(seedKey);
    const task = intent.task;
    const rates = task.rates || DEFAULT_RATES;
    const r = rand();
    const pick = rand();
    // Verified jobs can also get a claim the checker cannot match to its sources, to exercise revision.
    const unsupportedClaim = task.brief.factCheck && task.attempt === 1 && r >= defectRate && r < defectRate * 1.6;
    const defect = task.attempt === 1 && r < defectRate ? (pick < 0.4 ? 'missing-section' : pick < 0.8 ? 'uncited-figure' : 'unbacked-source') : null;
    const { markdown, retrievedUrls, evidence } = writeSimReport(task.brief, intent.id, { defect });
    const factCheck = task.brief.factCheck ? simFactCheck(markdown, unsupportedClaim) : undefined;
    const usage = {
      requests: 1 + Math.floor(rand() * 2),
      searches: Math.min(task.brief.maxSearches, task.brief.minSources + Math.floor(rand() * 3)),
      attempts: [{ inputTokens: 20_000 + Math.floor(rand() * 40_000), outputTokens: 3_000 + Math.floor(rand() * 6_000), fallback: false }],
    };
    if (factCheck) { usage.requests++; usage.attempts.push({ inputTokens: 8_000 + Math.floor(rand() * 8_000), outputTokens: 1_500 + Math.floor(rand() * 2_000), fallback: false }); }
    const actualCost = Math.min(intent.maxCost, meteredCost(usage, rates));
    return { outcome: 'succeeded', actualCost, report: markdown, retrievedUrls, evidence, usage, model: 'simulated-writer', ...(factCheck ? { factCheck } : {}) };
  }
  return {
    name: 'sim-writer',
    live: false,
    timeoutMs,
    /** Idempotent per intent: a repeated call returns the same result. */
    async execute(intent) {
      if (latencyMs) await wait(latencyMs);
      if (rng(`unknown:${intent.id}`)() < unknownRate) return { outcome: 'unknown' };
      return { ...produce(intent, intent.id), providerRef: `sim-writer:${intent.id}` };
    },
    /** Authoritative lookup for an unknown outcome. */
    async lookup(intent) {
      if (latencyMs) await wait(latencyMs);
      if (rng(`lookup:${intent.id}`)() < 0.3) return { outcome: 'rejected', actualCost: Math.min(intent.maxCost, Math.ceil(intent.task.expectedCost * 0.2)), note: 'Provider record shows the run was aborted.' };
      return { ...produce(intent, intent.id), providerRef: intent.providerRef };
    },
  };
}
