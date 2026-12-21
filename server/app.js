import express from 'express';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createStore } from './store.js';
import { createRuntime } from './runtime.js';
import { hasRole } from '../core/permissions.js';
import { runBenchmark } from '../core/evaluation.js';
import { SCENARIOS } from '../core/market.js';

export const VERSION = '1.1.0';
const COOKIE = 'ax_session';

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}

function rateLimiter({ windowMs, max }) {
  const hits = new Map();
  return key => {
    const nowMs = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.reset <= nowMs) { entry = { count: 0, reset: nowMs + windowMs }; hits.set(key, entry); }
    entry.count++;
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset <= nowMs) hits.delete(k);
    return { allowed: entry.count <= max, retryAfter: Math.ceil((entry.reset - nowMs) / 1000) };
  };
}

const csvCell = v => { const s = v === null || v === undefined ? '' : String(v); return /^[=+\-@\t\r]/.test(s) ? `"'${s.replaceAll('"', '""')}"` : /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };

export function createApp({ store = createStore(':memory:'), runtime, serveStatic = false, log = () => {}, config = {} } = {}) {
  const rt = runtime || createRuntime({ store, log });
  const cfg = { secureCookies: false, allowSignup: false, metricsToken: '', loginMax: 10, apiMax: 600, ...config };
  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', cfg.trustProxy);
  const loginLimit = rateLimiter({ windowMs: 60_000, max: cfg.loginMax });
  const apiLimit = rateLimiter({ windowMs: 60_000, max: cfg.apiMax });
  const requestStats = { total: 0, errors: 0, byStatus: {} };

  // Request identity, structured logs and security headers.
  app.use((req, res, next) => {
    const started = process.hrtime.bigint();
    req.id = req.get('x-request-id')?.slice(0, 64) || randomUUID();
    res.set('X-Request-Id', req.id);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (cfg.secureCookies) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.on('finish', () => {
      requestStats.total++; requestStats.byStatus[res.statusCode] = (requestStats.byStatus[res.statusCode] || 0) + 1;
      if (res.statusCode >= 500) requestStats.errors++;
      if (req.path.startsWith('/api')) log('info', 'request', { id: req.id, method: req.method, path: req.path, status: res.statusCode, ms: Number(process.hrtime.bigint() - started) / 1e6, user: req.principal?.id });
    });
    next();
  });
  app.use('/api', (req, res, next) => {
    if (req.path === '/health' || req.path === '/ready') return next();
    const r = apiLimit(req.ip);
    if (!r.allowed) { res.set('Retry-After', String(r.retryAfter)); return res.status(429).json({ error: 'Too many requests. Slow down and retry.' }); }
    next();
  });
  app.use(express.json({ limit: '32kb' }));

  // Browser writes must be same-origin. API-key clients send no Origin header.
  app.use('/api', (req, res, next) => {
    const origin = req.get('origin');
    if (req.method !== 'GET' && req.method !== 'HEAD' && origin) {
      let allowed = false;
      try { const url = new URL(origin); allowed = ['http:', 'https:'].includes(url.protocol) && url.host === req.get('host'); } catch { /* opaque origin */ }
      if (!allowed) return res.status(403).json({ error: 'Cross-origin writes are not allowed.' });
    }
    next();
  });

  // Authentication: session cookie or bearer API key.
  app.use('/api', (req, _res, next) => {
    const auth = req.get('authorization') || '';
    if (auth.startsWith('Bearer axk_')) req.principal = store.apiKeyPrincipal(auth.slice(7));
    else { req.sessionToken = parseCookies(req.get('cookie'))[COOKIE]; req.principal = store.sessionUser(req.sessionToken); }
    next();
  });
  const need = role => (req, res, next) => {
    if (!req.principal) return res.status(401).json({ error: 'Sign in to continue.' });
    if (!hasRole(req.principal.role, role)) return res.status(403).json({ error: `This action requires the ${role} role.` });
    next();
  };
  const actor = req => ({ kind: 'user', id: req.principal.id, role: req.principal.role, label: req.principal.email || req.principal.name });
  const setCookie = (res, token, maxAgeMs) => res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: cfg.secureCookies, path: '/', maxAge: maxAgeMs });
  const wrap = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };

  // ---- public ------------------------------------------------------------------
  app.get('/api/health', (_req, res) => res.json({ status: 'ok', mode: 'simulation', version: VERSION }));
  app.get('/api/ready', (_req, res) => { try { store.ping(); res.json({ status: 'ready', adapter: rt.adapter.name, liveAdapters: false, liveResearchConfigured: Boolean(rt.liveResearchConfigured) }); } catch { res.status(503).json({ status: 'unavailable' }); } });
  app.get('/api/auth/status', (req, res) => res.json({ needsSetup: store.needsSetup(), allowSignup: cfg.allowSignup, user: req.principal || null, org: req.principal ? { id: req.principal.orgId, name: store.org(req.principal.orgId)?.name } : null }));
  app.post('/api/auth/setup', wrap((req, res) => {
    const user = store.setupOwner(req.body || {});
    const session = store.createSession(user.id);
    setCookie(res, session.token, session.expiresAt - Date.now());
    log('info', 'setup_completed', { user: user.id });
    res.status(201).json({ user });
  }));
  app.post('/api/auth/register', wrap((req, res) => {
    if (!cfg.allowSignup) return res.status(403).json({ error: 'Self-service signup is disabled on this deployment.' });
    const user = store.createOrganization(req.body || {});
    const session = store.createSession(user.id);
    setCookie(res, session.token, session.expiresAt - Date.now());
    res.status(201).json({ user });
  }));
  app.post('/api/auth/login', wrap((req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase() : '';
    const r = loginLimit(`${req.ip}|${email}`);
    if (!r.allowed) { res.set('Retry-After', String(r.retryAfter)); return res.status(429).json({ error: 'Too many sign-in attempts. Try again shortly.' }); }
    const user = store.authenticate(req.body?.email, req.body?.password);
    if (!user) { log('warn', 'login_failed', { ip: req.ip }); return res.status(401).json({ error: 'Email or password is incorrect.' }); }
    const session = store.createSession(user.id);
    setCookie(res, session.token, session.expiresAt - Date.now());
    res.json({ user });
  }));
  app.post('/api/auth/logout', (req, res) => { store.deleteSession(req.sessionToken); res.clearCookie(COOKIE, { path: '/' }); res.json({ ok: true }); });
  app.post('/api/auth/password', need('viewer'), wrap((req, res) => {
    if (req.principal.apiKey) return res.status(403).json({ error: 'API keys have no password.' });
    store.changePassword(req.principal.id, req.body?.current, req.body?.next);
    res.clearCookie(COOKIE, { path: '/' }); res.json({ ok: true });
  }));

  // ---- workspace ---------------------------------------------------------------
  const org = req => req.principal.orgId;
  // Report bodies can be large; the polled state carries only their metadata. Job routes serve the text.
  const slim = state => ({ ...state, jobs: state.jobs.map(j => j.report ? { ...j, report: { ...j.report, markdown: undefined, hasText: Boolean(j.report.markdown) } } : j) });
  const view = req => slim(store.get(org(req)));
  const jobFull = req => { const job = store.get(org(req)).jobs.find(j => j.id === req.params.id); if (!job) throw Object.assign(new Error('Job not found.'), { status: 404 }); return job; };
  const act = (role, action, payloadOf = req => req.body || {}) => [need(role), wrap((req, res) => { store.dispatch(org(req), action, payloadOf(req), actor(req)); res.json(view(req)); })];

  app.get('/api/state', need('viewer'), (req, res) => res.json(view(req)));
  app.get('/api/scenarios', need('viewer'), (_req, res) => res.json(Object.entries(SCENARIOS).map(([id, s]) => ({ id, ...s }))));
  app.post('/api/agents', ...act('owner', 'create'));
  app.post('/api/agents/:id/pause', ...act('operator', 'pause', req => ({ id: req.params.id })));
  app.post('/api/agents/:id/resume', ...act('operator', 'resume', req => ({ id: req.params.id })));
  app.post('/api/agents/:id/allocate', ...act('owner', 'allocate', req => ({ ...req.body, agentId: req.params.id })));
  app.post('/api/agents/:id/withdraw', ...act('owner', 'withdraw', req => ({ ...req.body, agentId: req.params.id })));
  app.post('/api/agents/:id/adjust', ...act('owner', 'adjust', req => ({ ...req.body, agentId: req.params.id })));
  app.post('/api/agents/:id/rollback', ...act('operator', 'rollback', req => ({ agentId: req.params.id })));
  app.get('/api/agents/:id/autonomy', need('viewer'), wrap((req, res) => res.json(store.get(org(req)).agents.find(a => a.id === req.params.id)?.autonomy || (() => { throw Object.assign(new Error('Agent not found.'), { status: 404 }); })())));
  app.post('/api/agents/:id/grants', ...act('owner', 'issueGrant', req => ({ ...req.body, agentId: req.params.id })));
  app.post('/api/grants/:id/revoke', ...act('owner', 'revokeGrant', req => ({ ...req.body, grantId: req.params.id })));
  app.post('/api/simulate', need('operator'), wrap(async (req, res) => {
    const scenario = req.body?.scenario;
    if (scenario !== undefined && (typeof scenario !== 'string' || !Object.hasOwn(SCENARIOS, scenario))) return res.status(400).json({ error: `Scenario must be one of: ${Object.keys(SCENARIOS).join(', ')}.` });
    const cycles = req.body?.cycles === undefined ? 1 : req.body.cycles;
    if (!Number.isInteger(cycles) || cycles < 1 || cycles > 50) return res.status(400).json({ error: 'Cycles must be an integer from 1 to 50.' });
    let state;
    for (let i = 0; i < cycles; i++) state = await rt.runCycle(org(req), { scenario, actor: actor(req) });
    res.json(state);
  }));
  app.post('/api/reconcile', need('operator'), wrap(async (req, res) => res.json(await rt.reconcile(org(req), actor(req)))));
  app.post('/api/proposals', ...act('operator', 'propose'));
  app.post('/api/proposals/:id/evaluate', ...act('operator', 'evaluateProposal', req => ({ id: req.params.id })));
  app.post('/api/proposals/:id/approve', ...act('operator', 'approve', req => ({ id: req.params.id })));
  app.post('/api/proposals/:id/reject', ...act('operator', 'reject', req => ({ id: req.params.id })));
  app.post('/api/settings', ...act('owner', 'settings'));
  app.post('/api/freeze', ...act('operator', 'freeze'));
  app.post('/api/unfreeze', ...act('owner', 'unfreeze'));
  app.post('/api/treasury/fund', ...act('owner', 'fund'));
  app.post('/api/journal/:entryId/reverse', ...act('owner', 'reverse', req => ({ entryId: req.params.entryId })));
  app.post('/api/contracts', ...act('owner', 'createContract'));
  app.post('/api/contracts/:id/accept', ...act('owner', 'acceptContract', req => ({ id: req.params.id })));
  app.post('/api/contracts/:id/dispute', ...act('owner', 'disputeContract', req => ({ id: req.params.id })));
  // ---- research-report pilot -------------------------------------------------------
  app.get('/api/pilot', need('viewer'), (req, res) => { const v = view(req); res.json({ pilot: v.pilot, provider: rt.research(org(req)), tiers: v.tiers }); });
  app.post('/api/pilot/settings', ...act('owner', 'pilotSettings'));
  app.get('/api/jobs', need('viewer'), (req, res) => res.json(view(req).jobs));
  app.get('/api/jobs/:id', need('viewer'), wrap((req, res) => res.json(jobFull(req))));
  app.get('/api/jobs/:id/report.md', need('viewer'), wrap((req, res) => {
    const job = jobFull(req);
    if (!job.report?.markdown) throw Object.assign(new Error('No report is stored for this job.'), { status: 404 });
    res.type('text/markdown').attachment(`autonomix-job-${job.number}.md`).send(job.report.markdown);
  }));
  app.post('/api/jobs', ...act('operator', 'createJob'));
  app.post('/api/jobs/:id/fund', ...act('operator', 'fundJob', req => ({ ...req.body, jobId: req.params.id })));
  app.post('/api/jobs/:id/produce', need('operator'), wrap(async (req, res) => { await rt.runJob(org(req), req.params.id, actor(req)); res.json(view(req)); }));
  app.post('/api/jobs/:id/approve', ...act('operator', 'approveDelivery', req => ({ jobId: req.params.id })));
  app.post('/api/jobs/:id/revise', ...act('operator', 'returnForRevision', req => ({ ...req.body, jobId: req.params.id })));
  app.post('/api/jobs/:id/accept', ...act('operator', 'customerAccept', req => ({ jobId: req.params.id })));
  app.post('/api/jobs/:id/dispute', ...act('operator', 'customerDispute', req => ({ ...req.body, jobId: req.params.id })));
  app.post('/api/jobs/:id/cancel', ...act('operator', 'cancelJob', req => ({ ...req.body, jobId: req.params.id })));
  app.post('/api/intents/:id/resolve', ...act('owner', 'resolveUnknown', req => ({ ...req.body, intentId: req.params.id })));

  app.post('/api/benchmarks', need('operator'), wrap((req, res) => {
    const { shock = 'normal', cycles = 120, seeds = 5 } = req.body || {};
    const agents = store.get(org(req)).agents;
    res.json(runBenchmark({ agents, shock, cycles, seeds }));
  }));

  // ---- ledger and audit ----------------------------------------------------------
  const page = req => ({ limit: Math.min(500, Math.max(1, Number.parseInt(req.query.limit, 10) || 100)), offset: Math.max(0, Number.parseInt(req.query.offset, 10) || 0) });
  app.get('/api/journal', need('viewer'), (req, res) => res.json(store.journal(org(req), { ...page(req), agentId: typeof req.query.agentId === 'string' ? req.query.agentId : undefined })));
  app.get('/api/journal/export.csv', need('auditor'), (req, res) => {
    const rows = [['seq', 'entry_id', 'at', 'kind', 'agent_id', 'ref', 'account', 'asset', 'debit', 'credit', 'memo', 'hash']];
    for (const e of store.journalAll(org(req))) for (const l of e.lines) rows.push([e.seq, e.id, e.at, e.kind, e.agentId, e.ref, l.account, l.asset, l.amount > 0 ? l.amount : '', l.amount < 0 ? -l.amount : '', e.memo, e.hash]);
    res.type('text/csv').attachment('autonomix-journal.csv').send(rows.map(r => r.map(csvCell).join(',')).join('\n'));
  });
  app.get('/api/audit', need('auditor'), (req, res) => res.json(store.audit(org(req), page(req))));
  app.get('/api/audit/verify', need('auditor'), (req, res) => res.json(store.verify(org(req))));
  app.get('/api/audit/export.json', need('auditor'), (req, res) => res.attachment('autonomix-evidence.json').json({ exportedAt: new Date().toISOString(), version: VERSION, verification: store.verify(org(req)), audit: store.auditAll(org(req)), journal: store.journalAll(org(req)) }));

  // ---- administration ------------------------------------------------------------
  app.get('/api/users', need('owner'), (req, res) => res.json(store.listUsers(org(req))));
  app.post('/api/users', need('owner'), wrap((req, res) => res.status(201).json(store.createUser(org(req), req.body || {}))));
  app.patch('/api/users/:id', need('owner'), wrap((req, res) => res.json(store.updateUser(org(req), req.params.id, req.body || {}, req.principal.id))));
  app.get('/api/api-keys', need('owner'), (req, res) => res.json(store.listApiKeys(org(req))));
  app.post('/api/api-keys', need('owner'), wrap((req, res) => res.status(201).json(store.createApiKey(org(req), req.body || {}, req.principal.email))));
  app.post('/api/api-keys/:id/revoke', need('owner'), wrap((req, res) => { store.revokeApiKey(org(req), req.params.id); res.json({ ok: true }); }));
  app.get('/api/backup', need('owner'), wrap((req, res) => {
    const dir = mkdtempSync(join(tmpdir(), 'autonomix-backup-'));
    const file = join(dir, 'backup.sqlite');
    store.backup(file);
    res.download(file, `autonomix-backup-${new Date().toISOString().slice(0, 10)}.sqlite`, () => rmSync(dir, { recursive: true, force: true }));
  }));
  app.get('/api/metrics', (req, res) => {
    const bearer = (req.get('authorization') || '').replace(/^Bearer /, '');
    if (!(cfg.metricsToken && bearer === cfg.metricsToken) && !(req.principal && hasRole(req.principal.role, 'auditor'))) return res.status(401).json({ error: 'Metrics require an auditor session or the metrics token.' });
    const lines = [
      '# TYPE autonomix_http_requests_total counter', `autonomix_http_requests_total ${requestStats.total}`,
      '# TYPE autonomix_http_errors_total counter', `autonomix_http_errors_total ${requestStats.errors}`,
      '# TYPE autonomix_cycles_total counter', `autonomix_cycles_total ${rt.stats.cycles}`,
      '# TYPE autonomix_intents_dispatched_total counter', `autonomix_intents_dispatched_total ${rt.stats.intentsDispatched}`,
      '# TYPE autonomix_intent_outcomes_total counter', ...Object.entries(rt.stats.outcomes).map(([k, v]) => `autonomix_intent_outcomes_total{outcome="${k}"} ${v}`),
      '# TYPE autonomix_reconciled_total counter', `autonomix_reconciled_total ${rt.stats.reconciled}`,
      '# TYPE autonomix_adapter_errors_total counter', `autonomix_adapter_errors_total ${rt.stats.adapterErrors}`,
      '# TYPE autonomix_autopilot_runs_total counter', `autonomix_autopilot_runs_total ${rt.stats.autopilotRuns}`,
    ];
    for (const orgId of store.orgIds()) {
      const s = store.get(orgId);
      lines.push(`autonomix_capital_cents{org="${orgId}"} ${s.summary.totalBalance}`, `autonomix_unknown_exposure_cents{org="${orgId}"} ${s.summary.unknownExposure}`, `autonomix_frozen{org="${orgId}"} ${s.frozen.active ? 1 : 0}`, `autonomix_ledger_balanced{org="${orgId}"} ${s.summary.ledgerBalanced ? 1 : 0}`);
    }
    res.type('text/plain; version=0.0.4').send(lines.join('\n') + '\n');
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found.' }));
  if (serveStatic) {
    app.use(express.static(resolve('dist'), { index: false, maxAge: '1h', setHeaders: (res, path) => { if (path.includes('/assets/')) res.set('Cache-Control', 'public, max-age=31536000, immutable'); } }));
    app.get('/{*path}', (_req, res) => res.sendFile(resolve('dist/index.html')));
  }
  app.use((error, req, res, _next) => {
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    if (status >= 500) log('error', 'unhandled_error', { id: req.id, error: error.message, stack: error.stack });
    res.status(status).json({ error: status < 500 ? (error.type === 'entity.parse.failed' ? 'Malformed JSON body.' : error.message) : 'An unexpected server error occurred.', ...(error.details ? { details: error.details } : {}), requestId: req.id });
  });
  return app;
}
