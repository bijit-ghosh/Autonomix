// Research-report pilot: pure domain rules for one narrow paid workflow.
// Brief validation, cost quotes with a worst-case reservation, report parsing and
// automatic delivery checks. No I/O, no clock, no SDKs: adapters produce reports,
// this module only decides whether a report meets the brief it was sold against.

export class ResearchError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/**
 * Fixed service tiers. Prices are list prices in cents; words and sources bound the deliverable.
 * `review` describes the default human review and `reviewCost` its default reviewer time in cents:
 * a short report gets a spot check so that review does not consume most of a small job's price.
 */
export const REPORT_TIERS = Object.freeze({
  brief: { label: 'Brief', price: 4_900, maxWords: 800, minWords: 250, minSources: 3, maxSearches: 5, deliveryCycles: 2, review: 'Spot check (about 5 minutes)', reviewCost: 900 },
  standard: { label: 'Standard', price: 14_900, maxWords: 2_000, minWords: 700, minSources: 6, maxSearches: 10, deliveryCycles: 4, review: 'Full read (about 15 minutes)', reviewCost: 2_500 },
  deep: { label: 'Deep dive', price: 39_900, maxWords: 4_000, minWords: 1_500, minSources: 10, maxSearches: 20, deliveryCycles: 8, review: 'Full read and source check (about 25 minutes)', reviewCost: 4_000 },
});

export const DEFAULT_REVIEW_COSTS = Object.freeze(Object.fromEntries(Object.entries(REPORT_TIERS).map(([k, t]) => [k, t.reviewCost])));

export const DEFAULT_SECTIONS = Object.freeze(['Summary', 'Findings', 'Risks and limitations', 'Sources']);

/**
 * Job templates: repeatable deliverables with a fixed section outline. The template only shapes the
 * brief; tiers still set price, length and source minimums, so every template is checked the same way.
 */
export const TEMPLATES = Object.freeze({
  report: { label: 'Research report', description: 'Answers one business question with cited evidence.', sections: DEFAULT_SECTIONS },
  competitor: { label: 'Competitor watch', description: 'What named competitors changed and what it means for the customer. Suits a weekly or monthly retainer.', sections: ['Summary', 'Competitor moves', 'What it means for you', 'Watch list', 'Sources'] },
  market: { label: 'Market scan', description: 'Size, growth, key players and trends in one market.', sections: ['Summary', 'Market size and growth', 'Key players', 'Trends', 'Risks and limitations', 'Sources'] },
  vendor: { label: 'Vendor comparison', description: 'Compares named options against the customer\'s criteria and recommends one.', sections: ['Summary', 'Options compared', 'Recommendation', 'Risks and limitations', 'Sources'] },
});

/**
 * Verified option (fact check): every cited claim is checked in a separate pass against the passages
 * quoted from its sources. The surcharge pays for that pass and the longer review; the quote's worst
 * case adds one more request at its ceiling. A claim that the checker finds unsupported fails delivery.
 * This proves each claim is backed by what its sources say, not that the sources are right.
 */
export const FACT_CHECK = Object.freeze({ label: 'Verified', surcharge: { brief: 2_000, standard: 5_000, deep: 10_000 }, maxClaims: 300, maxUnclearShare: 0.1 });
export const VERDICTS = Object.freeze(['supported', 'unsupported', 'unclear']);

/**
 * Provider price sheet used for quotes, in cents per million tokens (and cents per search).
 * These are configuration, not facts about any provider: the owner sets them from the
 * provider's current price list. `fallback` rates price a second model that may run when
 * the first declines; the reservation assumes both attempts are billed.
 */
export const DEFAULT_RATES = Object.freeze({
  inputPerMTok: 400, outputPerMTok: 2_000,
  fallbackInputPerMTok: 500, fallbackOutputPerMTok: 2_500,
  perSearch: 1, perRequestOverhead: 0,
  // Planning assumptions for the worst case of one job.
  maxInputTokens: 250_000, maxOutputTokens: 32_000, maxRequests: 4,
});

const OVERCLAIMS = [
  /\bguarantee[ds]?\b/i, /\b100\s?% (?:accurate|certain|correct)\b/i, /\brisk[- ]free\b/i,
  /\bdefinitely will\b/i, /\bproven to\b/i, /\bcannot fail\b/i,
];

function str(value, label, max, min = 1) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (v.length < min || v.length > max) throw new ResearchError(`${label} must contain ${min}–${max} characters.`);
  return v;
}

/** Validates and normalizes a customer brief. Throws ResearchError on invalid input. */
export function validateBrief(input = {}) {
  const tier = input.tier === undefined ? 'standard' : input.tier;
  if (!Object.hasOwn(REPORT_TIERS, tier)) throw new ResearchError(`Tier must be one of: ${Object.keys(REPORT_TIERS).join(', ')}.`);
  const question = str(input.question, 'Research question', 600, 15);
  const audience = input.audience === undefined ? 'Business decision makers' : str(input.audience, 'Audience', 120);
  const scope = input.scope === undefined ? '' : str(input.scope, 'Scope notes', 600, 0);
  const template = input.template === undefined || input.template === '' ? 'report' : input.template;
  if (!Object.hasOwn(TEMPLATES, template)) throw new ResearchError(`Template must be one of: ${Object.keys(TEMPLATES).join(', ')}.`);
  let sections = Array.isArray(input.sections) && input.sections.length ? input.sections : TEMPLATES[template].sections;
  sections = sections.map(s => str(s, 'Section heading', 60));
  if (sections.length > 8) throw new ResearchError('A brief can require at most 8 sections.');
  if (!sections.some(s => s.toLowerCase() === 'sources')) sections = [...sections, 'Sources'];
  const seen = new Set();
  for (const s of sections) { const k = s.toLowerCase(); if (seen.has(k)) throw new ResearchError('Section headings must be unique.'); seen.add(k); }
  if (input.factCheck !== undefined && typeof input.factCheck !== 'boolean') throw new ResearchError('Verified (fact check) must be true or false.');
  const factCheck = input.factCheck === true;
  const spec = REPORT_TIERS[tier];
  return { tier, template, factCheck, question, audience, scope, sections, maxWords: spec.maxWords, minWords: spec.minWords, minSources: spec.minSources, maxSearches: spec.maxSearches };
}

/** Validates a rate sheet supplied by an owner. All values are nonnegative integers. */
export function validateRates(input = {}) {
  const rates = { ...DEFAULT_RATES };
  for (const key of Object.keys(DEFAULT_RATES)) {
    if (input[key] === undefined) continue;
    const v = input[key];
    if (!Number.isSafeInteger(v) || v < 0 || v > 10_000_000) throw new ResearchError(`Rate ${key} must be a nonnegative integer.`);
    rates[key] = v;
  }
  if (rates.maxRequests < 1 || rates.maxOutputTokens < 1_000) throw new ResearchError('Worst-case assumptions must allow at least one request and 1,000 output tokens.');
  return rates;
}

const perTok = (tokens, perMTok) => (tokens * perMTok) / 1_000_000;

/**
 * Quotes a job. maxCost is the reservation: the cost of every planned request running to its
 * token ceiling on the more expensive of the primary and fallback models, plus every allowed search.
 * expectedCost is a planning estimate only; settlement always uses metered usage.
 * Margins include one human review decision, so a quote shows the full cost of service.
 */
export function quoteResearch(brief, rates = DEFAULT_RATES, { priceFactor = 1, reviewCost = 0 } = {}) {
  const spec = REPORT_TIERS[brief.tier];
  const inRate = Math.max(rates.inputPerMTok, rates.fallbackInputPerMTok);
  const outRate = Math.max(rates.outputPerMTok, rates.fallbackOutputPerMTok);
  const worstRequest = perTok(rates.maxInputTokens, inRate) + perTok(rates.maxOutputTokens, outRate);
  // A verified job adds one checking request, priced at its ceiling like every other request.
  const requests = rates.maxRequests + (brief.factCheck ? 1 : 0);
  const maxCost = Math.max(1, Math.ceil(worstRequest * requests * 2 + brief.maxSearches * rates.perSearch + rates.perRequestOverhead * requests));
  const expectedTokensOut = Math.round(brief.maxWords * 1.4 * 3); // draft text plus reasoning
  const expectedTokensIn = 30_000 + brief.maxSearches * 6_000;
  const expectedCost = Math.max(1, Math.min(maxCost, Math.round(perTok(expectedTokensIn, rates.inputPerMTok) + perTok(expectedTokensOut, rates.outputPerMTok) + Math.ceil(brief.maxSearches * 0.7) * rates.perSearch + rates.perRequestOverhead)));
  const price = Math.round((spec.price + (brief.factCheck ? FACT_CHECK.surcharge[brief.tier] : 0)) * priceFactor);
  return { price, expectedCost, maxCost, reviewCost, deliveryCycles: spec.deliveryCycles,
    expectedMargin: price ? (price - expectedCost - reviewCost) / price : 0, worstCaseMargin: price ? (price - maxCost - reviewCost) / price : 0 };
}

/** Computes metered cost in cents from provider usage, rounding up. Never trusts a provider-reported price. */
export function meteredCost(usage, rates = DEFAULT_RATES) {
  let exact = 0;
  for (const attempt of usage.attempts || []) {
    const fallback = attempt.fallback === true;
    const inRate = fallback ? rates.fallbackInputPerMTok : rates.inputPerMTok;
    const outRate = fallback ? rates.fallbackOutputPerMTok : rates.outputPerMTok;
    const input = (attempt.inputTokens || 0) + (attempt.cacheCreationTokens || 0) * 1.25 + (attempt.cacheReadTokens || 0) * 0.1;
    exact += perTok(input, inRate) + perTok(attempt.outputTokens || 0, outRate);
  }
  exact += (usage.searches || 0) * rates.perSearch + (usage.requests || 0) * rates.perRequestOverhead;
  return Math.ceil(exact);
}

// ---- report parsing ---------------------------------------------------------

const HEADING = /^#{1,3}\s+(.+?)\s*#*\s*$/;
const CITE = /\[(\d{1,3})\]/g;
const HAS_CITE = /\[\d{1,3}\]/;
const SOURCE_LINE = /^\s*(?:[-*]\s*)?\[?(\d{1,3})[\].)]\s*(.+)$/;
const URL = /https?:\/\/[^\s)<>\]]+/;

/** Parses a Markdown report into sections, citations and a numbered source list. */
export function parseReport(markdown) {
  const text = typeof markdown === 'string' ? markdown.replace(/\r\n/g, '\n') : '';
  const lines = text.split('\n');
  const sections = [];
  let title = '';
  let current = null;
  for (const line of lines) {
    const m = line.match(HEADING);
    if (m) {
      const level = line.match(/^#+/)[0].length;
      if (level === 1 && !title && !sections.length) { title = m[1].trim(); continue; }
      current = { heading: m[1].trim(), body: [] };
      sections.push(current);
    } else if (current) current.body.push(line);
  }
  const sourcesSection = sections.find(s => s.heading.toLowerCase() === 'sources');
  const sources = [];
  if (sourcesSection) {
    for (const line of sourcesSection.body) {
      const m = line.match(SOURCE_LINE);
      if (!m) continue;
      const url = (m[2].match(URL) || [''])[0].replace(/[.,;]+$/, '');
      sources.push({ n: Number(m[1]), text: m[2].trim(), url });
    }
  }
  const bodyText = sections.filter(s => s !== sourcesSection).map(s => s.body.join('\n')).join('\n');
  const citations = [...bodyText.matchAll(CITE)].map(m => Number(m[1]));
  const words = bodyText.replace(CITE, ' ').split(/\s+/).filter(w => /[A-Za-z0-9]/.test(w)).length;
  const paragraphs = sections.filter(s => s !== sourcesSection).flatMap(s => s.body.join('\n').split(/\n\s*\n/)).map(p => p.trim()).filter(Boolean);
  return { title, sections: sections.map(s => ({ heading: s.heading, words: s.body.join(' ').split(/\s+/).filter(Boolean).length })), sources, citations, words, paragraphs, bodyText };
}

const SENTENCE_END = /(?<=[.!?](?:\s*\[\d{1,3}\])*)\s+(?=[A-Z0-9"'(\[])/;
/**
 * Cited claims of a report: every sentence in the body that carries a citation, numbered in order.
 * The domain and every checker derive the same list from the same text, so a checker cannot skip a claim.
 */
export function extractClaims(markdown) {
  const r = parseReport(markdown);
  const claims = [];
  for (const paragraph of r.paragraphs) {
    for (const raw of paragraph.replace(/\s+/g, ' ').split(SENTENCE_END)) {
      const sentence = raw.trim();
      if (!HAS_CITE.test(sentence)) continue;
      claims.push({ id: `c${claims.length + 1}`, text: sentence.slice(0, 500), cites: [...new Set([...sentence.matchAll(CITE)].map(m => Number(m[1])))] });
    }
  }
  return claims;
}

/** Summarizes a checker's verdicts against the claims of the report it was given. */
export function factCheckSummary(markdown, factCheck) {
  const claims = extractClaims(markdown);
  const byId = new Map((Array.isArray(factCheck?.verdicts) ? factCheck.verdicts : []).filter(v => v && VERDICTS.includes(v.verdict)).map(v => [v.id, v]));
  const missing = claims.filter(c => !byId.has(c.id));
  const unsupported = claims.filter(c => byId.get(c.id)?.verdict === 'unsupported').map(c => ({ id: c.id, text: c.text, note: String(byId.get(c.id).note || '').slice(0, 200) }));
  const unclear = claims.filter(c => byId.get(c.id)?.verdict === 'unclear').length;
  return { checker: typeof factCheck?.checker === 'string' ? factCheck.checker.slice(0, 60) : null, error: typeof factCheck?.error === 'string' ? factCheck.error.slice(0, 200) : null,
    claims: claims.length, checked: claims.length - missing.length, supported: claims.length - missing.length - unsupported.length - unclear, unsupported, unclear, missing: missing.length };
}

/** Normalizes a URL for comparison: lowercase host, no trailing slash, fragment or tracking query. */
export function normalizeUrl(url) {
  try {
    const u = new globalThis.URL(url);
    for (const key of [...u.searchParams.keys()]) if (/^utm_|^ref$|^fbclid$|^gclid$/.test(key)) u.searchParams.delete(key);
    u.hash = '';
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch { return ''; }
}

/**
 * Automatic delivery checks. These are structural and provenance checks: they prove the report
 * has the sold shape, cites only sources the producer actually retrieved, backs each source with a
 * passage quoted from it, and makes no unsupported figures or guarantees. They do not prove the findings are true; human review stays in the loop.
 */
export function verifyReport(brief, markdown, { retrievedUrls = [], simulated = false, evidence, factCheck } = {}) {
  const r = parseReport(markdown);
  const checks = [];
  const add = (id, label, passed, detail) => checks.push({ id, label, passed: Boolean(passed), detail });

  const have = new Set(r.sections.map(s => s.heading.toLowerCase()));
  const missing = brief.sections.filter(s => !have.has(s.toLowerCase()));
  add('sections', 'Required sections present', !missing.length, missing.length ? `Missing: ${missing.join(', ')}` : `${brief.sections.length} of ${brief.sections.length}`);

  add('length', 'Length within the sold range', r.words >= brief.minWords && r.words <= brief.maxWords, `${r.words} words (allowed ${brief.minWords}–${brief.maxWords})`);

  const numbered = new Set(r.sources.map(s => s.n));
  const withUrl = r.sources.filter(s => s.url);
  add('sources', 'Enough sources with links', withUrl.length >= brief.minSources && withUrl.length === r.sources.length, `${withUrl.length} linked of ${r.sources.length} listed (minimum ${brief.minSources})`);

  const dangling = [...new Set(r.citations.filter(n => !numbered.has(n)))];
  const unused = r.sources.filter(s => !r.citations.includes(s.n)).map(s => s.n);
  add('citations', 'Every citation resolves and every source is cited', r.citations.length > 0 && !dangling.length && !unused.length,
    !r.citations.length ? 'No inline citations' : dangling.length ? `Citations with no source: ${dangling.join(', ')}` : unused.length ? `Sources never cited: ${unused.join(', ')}` : `${r.citations.length} citations`);

  const retrieved = new Set(retrievedUrls.map(normalizeUrl).filter(Boolean));
  const unretrieved = withUrl.filter(s => !retrieved.has(normalizeUrl(s.url))).map(s => s.n);
  add('provenance', 'Sources were actually retrieved during research', withUrl.length > 0 && !unretrieved.length,
    unretrieved.length ? `Not found in retrieval log: source ${unretrieved.join(', ')}` : `${withUrl.length} of ${withUrl.length} matched the retrieval log`);

  // Support: the producer must show, for every source, a passage it actually quoted from that page.
  // Only checked when the producer reports evidence; every production adapter does.
  if (Array.isArray(evidence)) {
    const quoted = new Set(evidence.filter(e => e && typeof e.quote === 'string' && e.quote.trim().length >= 20).map(e => normalizeUrl(e.url)).filter(Boolean));
    const unbacked = withUrl.filter(s => !quoted.has(normalizeUrl(s.url))).map(s => s.n);
    add('support', 'Every source backs a statement with quoted text', withUrl.length > 0 && !unbacked.length,
      unbacked.length ? `No quoted passage for source ${unbacked.join(', ')}` : `${withUrl.length} of ${withUrl.length} sources have quoted passages`);
  }

  const unsupported = r.paragraphs.filter(p => /\d/.test(p.replace(CITE, '')) && /(\d+(\.\d+)?\s?%|\$\s?\d|\b\d{2,}\b)/.test(p.replace(CITE, '')) && !HAS_CITE.test(p));
  add('figures', 'Every paragraph with figures carries a citation', !unsupported.length, unsupported.length ? `${unsupported.length} paragraph(s) state figures without a citation` : 'All figures cited');

  const overclaims = OVERCLAIMS.filter(rx => rx.test(r.bodyText)).map(rx => r.bodyText.match(rx)[0]);
  add('claims', 'No guarantees or certainty claims', !overclaims.length, overclaims.length ? `Found: ${[...new Set(overclaims)].join(', ')}` : 'None found');

  // Verified jobs: every cited claim must be checked, none unsupported, and at most 10% unclear.
  let fact = null;
  if (brief.factCheck) {
    fact = factCheckSummary(markdown, factCheck);
    const limit = Math.floor(fact.claims * FACT_CHECK.maxUnclearShare);
    const tooMany = fact.claims > FACT_CHECK.maxClaims;
    add('factcheck', 'Every cited claim is supported by its quoted sources (fact check)',
      !tooMany && fact.claims > 0 && !fact.missing && !fact.unsupported.length && fact.unclear <= limit,
      tooMany ? `${fact.claims} cited claims; the fact check covers at most ${FACT_CHECK.maxClaims}`
        : !fact.claims ? 'No cited claims to check'
        : fact.error && fact.missing ? `Fact check did not complete: ${fact.error}`
        : fact.missing ? `${fact.missing} of ${fact.claims} claims were not checked`
        : fact.unsupported.length ? `Unsupported: ${fact.unsupported.slice(0, 2).map(c => `"${c.text.slice(0, 90)}"${c.note ? ` (${c.note.slice(0, 80)})` : ''}`).join('; ')}${fact.unsupported.length > 2 ? ` and ${fact.unsupported.length - 2} more` : ''}`
        : fact.unclear > limit ? `${fact.unclear} of ${fact.claims} claims unclear (at most ${limit} allowed)`
        : `${fact.supported} of ${fact.claims} claims supported${fact.unclear ? `, ${fact.unclear} unclear` : ''}${fact.checker ? ` · checked by ${fact.checker}` : ''}`);
  }

  if (simulated) add('disclosure', 'Simulated report is labelled as simulated', /simulat/i.test(markdown.slice(0, 600)), 'Sandbox reports must say so at the top');

  const passed = checks.every(c => c.passed);
  return { passed, checks, words: r.words, sources: r.sources.length, citations: r.citations.length, title: r.title, ...(fact ? { factCheck: { ...fact, unsupported: fact.unsupported.slice(0, 5) } } : {}) };
}

/** Stable short fingerprint of a deliverable for audit records (FNV-1a, not a security hash). */
export function fingerprint(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
