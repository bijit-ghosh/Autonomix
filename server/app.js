import express from 'express';
import { resolve, join } from 'node:path';
import { randomUUID, randomBytes, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createStore } from './store.js';
import { createRuntime } from './runtime.js';
import { hasRole } from '../core/permissions.js';
import { runBenchmark } from '../core/evaluation.js';
import { SCENARIOS } from '../core/market.js';

export const VERSION = '1.6.0';
const WEBHOOK_TOLERANCE_SEC = 300;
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
  const cfg = { secureCookies: false, allowSignup: false, metricsToken: '', loginMax: 10, apiMax: 600, orderMax: 5, paymentWebhookSecret: '', ...config };
  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', cfg.trustProxy);
  const loginLimit = rateLimiter({ windowMs: 60_000, max: cfg.loginMax });
  const apiLimit = rateLimiter({ windowMs: 60_000, max: cfg.apiMax });
  const orderLimit = rateLimiter({ windowMs: 10 * 60_000, max: cfg.orderMax });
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
  // The raw body is kept for webhook signature checks.
  app.use(express.json({ limit: '32kb', verify: (req, _res, buf) => { if (req.originalUrl.startsWith('/api/webhooks/')) req.rawBody = buf.toString('utf8'); } }));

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
  // Constant-time comparison of two secrets of any length (both are hashed first, so lengths do not leak).
  const sameSecret = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());
  const sessionInfo = req => ({ userAgent: req.get('user-agent') || null, ip: req.ip || null });
  const by = req => req.principal.email || req.principal.name;
  const wrap = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };

  // ---- public ------------------------------------------------------------------
  app.get('/api/health', (_req, res) => res.json({ status: 'ok', mode: 'simulation', version: VERSION }));
  app.get('/api/ready', (_req, res) => { try { store.ping(); res.json({ status: 'ready', adapter: rt.adapter.name, liveAdapters: false, liveResearchConfigured: Boolean(rt.liveResearchConfigured) }); } catch { res.status(503).json({ status: 'unavailable' }); } });
  const emailReset = () => Boolean(rt.mail.live && rt.mail.publicUrl);
  app.get('/api/auth/status', (req, res) => res.json({ needsSetup: store.needsSetup(), allowSignup: cfg.allowSignup, passwordResetByEmail: emailReset(), user: req.principal || null, org: req.principal ? { id: req.principal.orgId, name: store.org(req.principal.orgId)?.name } : null }));
  app.post('/api/auth/setup', wrap((req, res) => {
    const user = store.setupOwner(req.body || {});
    const session = store.createSession(user.id, sessionInfo(req));
    setCookie(res, session.token, session.expiresAt - Date.now());
    log('info', 'setup_completed', { user: user.id });
    res.status(201).json({ user });
  }));
  app.post('/api/auth/register', wrap((req, res) => {
    if (!cfg.allowSignup) return res.status(403).json({ error: 'Self-service signup is disabled on this deployment.' });
    const user = store.createOrganization(req.body || {});
    const session = store.createSession(user.id, sessionInfo(req));
    setCookie(res, session.token, session.expiresAt - Date.now());
    res.status(201).json({ user });
  }));
  app.post('/api/auth/login', wrap((req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase() : '';
    const r = loginLimit(`${req.ip}|${email}`);
    if (!r.allowed) { res.set('Retry-After', String(r.retryAfter)); return res.status(429).json({ error: 'Too many sign-in attempts. Try again shortly.' }); }
    const result = store.authenticate(req.body?.email, req.body?.password, req.body?.code);
    if (!result) { log('warn', 'login_failed', { ip: req.ip }); return res.status(401).json({ error: 'Email or password is incorrect.' }); }
    if (result.needsCode) {
      if (result.invalid) log('warn', 'login_code_failed', { ip: req.ip });
      return res.status(401).json({ error: result.invalid ? 'That authentication code is not valid.' : 'Enter the code from your authenticator app.', needsCode: true });
    }
    const user = result.user;
    if (result.usedRecoveryCode) log('warn', 'login_recovery_code', { user: user.id, left: user.recoveryCodesLeft });
    const session = store.createSession(user.id, sessionInfo(req));
    setCookie(res, session.token, session.expiresAt - Date.now());
    res.json({ user });
  }));
  // Password reset by email. Offered only when a real email service and the public URL are configured.
  // The answer is the same whether or not the address has an account, so it reveals nothing.
  app.post('/api/auth/forgot', wrap(async (req, res) => {
    if (!emailReset()) return res.status(404).json({ error: 'Password reset by email is not set up on this server. Ask an owner to reset your password.' });
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 200) : '';
    for (const key of [`forgot|${req.ip}`, `forgot|${email}`]) {
      const r = loginLimit(key);
      if (!r.allowed) { res.set('Retry-After', String(r.retryAfter)); return res.status(429).json({ error: 'Too many reset requests. Try again shortly.' }); }
    }
    const reset = email ? store.requestPasswordReset(email) : null;
    if (reset) {
      const link = `${rt.mail.publicUrl.replace(/\/+$/, '')}/reset#${reset.token}`;
      const text = `Hello${reset.name ? ` ${reset.name}` : ''},\n\nSomeone asked to reset the password for ${reset.email} on Autonomix. To choose a new password, open this link within 30 minutes:\n\n${link}\n\nThe link works once. If two-factor sign-in is on, you will still need your authenticator app or a recovery code.\nIf you did not ask for this, ignore this email: your password stays the same.\n`;
      // Not awaited, so the answer takes the same time whether or not an email is sent.
      rt.accountEmail({ id: `reset-${randomUUID()}`, to: reset.email, subject: 'Reset your Autonomix password', text })
        .then(r => { if (r.outcome !== 'sent') log('warn', 'password_reset_mail_not_sent', { outcome: r.outcome }); });
    }
    res.json({ ok: true, message: 'If that email belongs to an account, a reset link is on its way. It works once, for 30 minutes.' });
  }));
  app.post('/api/auth/reset', wrap((req, res) => {
    const r = loginLimit(`reset|${req.ip}`);
    if (!r.allowed) { res.set('Retry-After', String(r.retryAfter)); return res.status(429).json({ error: 'Too many attempts. Try again shortly.' }); }
    const user = store.completePasswordReset(req.body?.token, req.body?.password);
    log('warn', 'password_reset_by_email', { user: user.id });
    res.json({ ok: true, twoFactor: user.twoFactor });
  }));
  app.post('/api/auth/logout', (req, res) => { store.deleteSession(req.sessionToken); res.clearCookie(COOKIE, { path: '/' }); res.json({ ok: true }); });
  app.post('/api/auth/password', need('viewer'), wrap((req, res) => {
    if (req.principal.apiKey) return res.status(403).json({ error: 'API keys have no password.' });
    store.changePassword(req.principal.id, req.body?.current, req.body?.next);
    res.clearCookie(COOKIE, { path: '/' }); res.json({ ok: true });
  }));

  // Two-factor sign-in (authenticator app codes). API keys have no interactive sign-in.
  const interactive = (req, res, next) => req.principal.apiKey ? res.status(403).json({ error: 'API keys cannot change sign-in settings.' }) : next();
  app.post('/api/auth/2fa/setup', need('viewer'), interactive, wrap((req, res) => res.json(store.beginTwoFactor(req.principal.id))));
  app.post('/api/auth/2fa/enable', need('viewer'), interactive, wrap((req, res) => { const r = store.enableTwoFactor(req.principal.id, req.body?.code); log('info', 'two_factor_enabled', { user: r.user.id }); res.json(r); }));
  // Recovery codes: ten single-use codes shown once, for signing in without the authenticator app.
  app.post('/api/auth/2fa/recovery-codes', need('viewer'), interactive, wrap((req, res) => { const r = store.newRecoveryCodes(req.principal.id, req.body?.password); log('warn', 'recovery_codes_created', { user: req.principal.id }); res.json(r); }));
  // A person's own sign-ins: see them, and end the ones they do not recognise.
  app.get('/api/auth/sessions', need('viewer'), interactive, (req, res) => res.json({ sessions: store.listSessions(req.principal.id, req.sessionToken) }));
  app.post('/api/auth/sessions/end-others', need('viewer'), interactive, wrap((req, res) => res.json(store.endSessions(req.principal.id, req.sessionToken))));
  app.post('/api/auth/sessions/:id/end', need('viewer'), interactive, wrap((req, res) => res.json(store.endSessions(req.principal.id, req.sessionToken, req.params.id))));
  app.post('/api/auth/2fa/disable', need('viewer'), interactive, wrap((req, res) => { const user = store.disableTwoFactor(req.principal.id, req.body?.password, req.body?.code); log('warn', 'two_factor_disabled', { user: user.id }); res.json({ user }); }));

  // ---- customer link (public, token-authorised) ------------------------------------
  // A link names one job in one organization and lets its customer pay (sandbox), read the delivered
  // report and accept or dispute it. Nothing else. Tokens are 192-bit random values.
  function portalJob(req) {
    const [orgId, token] = String(req.params.token || '').split('.');
    const notFound = () => Object.assign(new Error('This link is not valid.'), { status: 404 });
    if (!orgId || !token || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw notFound();
    let state;
    try { state = store.raw(orgId); } catch { throw notFound(); }
    const job = (state.jobs || []).find(j => j.portal?.token && j.portal.token.length === token.length && timingSafeEqual(Buffer.from(j.portal.token), Buffer.from(token)));
    if (!job) throw notFound();
    return { orgId, job, state };
  }
  const customerActor = job => ({ kind: 'customer', id: `customer:${job.id}`, jobId: job.id, label: `${job.customer} (customer link)` });
  const simulatedPayments = () => !cfg.paymentWebhookSecret;
  function portalView(orgId, job) {
    const visible = ['delivered', 'completed', 'refunded'].includes(job.status);
    const v = job.report?.verification;
    return {
      organization: store.org(orgId)?.name || 'Autonomix', paymentMode: simulatedPayments() ? 'simulated' : 'provider',
      job: { number: job.number, customer: job.customer, status: job.status, tier: job.brief.tier, question: job.brief.question, audience: job.brief.audience, sections: job.brief.sections,
        price: job.quote.price, createdAt: job.createdAt, payment: job.payment || null, delivery: job.delivery || null,
        report: visible && job.report?.markdown ? { markdown: job.report.markdown, simulated: !job.report.live, fingerprint: job.report.fingerprint, checksPassed: v ? v.checks.filter(c => c.passed).length : 0, checks: v ? v.checks.length : 0 } : null,
        factCheck: Boolean(job.brief.factCheck), verified: visible && v?.factCheck ? { claims: v.factCheck.claims, supported: v.factCheck.supported, unclear: v.factCheck.unclear } : null,
        disputeReason: job.disputeReason || null, template: job.brief.template || 'report', retainer: job.retainer ? { number: job.retainer.number, issue: job.retainer.issue, of: job.retainer.of } : null },
    };
  }
  app.get('/api/portal/:token', wrap((req, res) => { const { orgId, job } = portalJob(req); res.set('Cache-Control', 'no-store'); res.json(portalView(orgId, job)); }));
  app.post('/api/portal/:token/pay', wrap((req, res) => {
    const { orgId, job } = portalJob(req);
    if (!simulatedPayments()) return res.status(409).json({ error: 'This deployment takes payment through its payment provider.' });
    applyPayment({ id: `sim_evt_${job.id}`, data: { reference: `${orgId}.${job.id}`, paymentId: `SIM-PAY-${String(job.number).padStart(4, '0')}`, amount: job.quote.price, currency: 'USD' } }, 'simulated payments');
    res.json(portalView(orgId, store.raw(orgId).jobs.find(j => j.id === job.id)));
  }));
  app.post('/api/portal/:token/accept', wrap((req, res) => {
    const { orgId, job } = portalJob(req);
    store.dispatch(orgId, 'customerAccept', { jobId: job.id }, customerActor(job));
    rt.flushSoon(orgId);
    res.json(portalView(orgId, store.raw(orgId).jobs.find(j => j.id === job.id)));
  }));
  app.post('/api/portal/:token/dispute', wrap((req, res) => {
    const { orgId, job } = portalJob(req);
    store.dispatch(orgId, 'customerDispute', { jobId: job.id, reason: req.body?.reason }, customerActor(job));
    rt.flushSoon(orgId);
    res.json(portalView(orgId, store.raw(orgId).jobs.find(j => j.id === job.id)));
  }));

  // ---- public order page (token-authorised, rate-limited) -----------------------------
  // A visitor sees the workspace's templates and list prices and can ask for a quote. A request prices,
  // charges and emails nothing: an operator reviews it and creates the quote, which is what the customer pays.
  function orderTarget(req) {
    const [orgId, token] = String(req.params.link || '').split('.');
    const notFound = () => Object.assign(new Error('This order page does not exist.'), { status: 404 });
    if (!orgId || !token || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) throw notFound();
    let state;
    try { state = store.raw(orgId); } catch { throw notFound(); }
    const saved = state.orderLink?.token;
    if (!saved || saved.length !== token.length || !timingSafeEqual(Buffer.from(saved), Buffer.from(token))) throw notFound();
    return { orgId, state };
  }
  function orderView(orgId, state) {
    const v = store.get(orgId);
    return { organization: store.org(orgId)?.name || 'Autonomix', accepting: Boolean(state.pilot?.publicOrders && state.pilot?.enabled), simulated: true,
      templates: Object.entries(v.templates).map(([id, t]) => ({ id, label: t.label, description: t.description, sections: t.sections })),
      tiers: Object.entries(v.tiers).map(([id, t]) => ({ id, label: t.label, listPrice: t.price, verifiedSurcharge: v.factCheck.surcharge[id], words: [t.minWords, t.maxWords], minSources: t.minSources, review: t.review, deliveryCycles: t.deliveryCycles })) };
  }
  app.get('/api/order/:link', wrap((req, res) => { const { orgId, state } = orderTarget(req); res.set('Cache-Control', 'no-store'); res.json(orderView(orgId, state)); }));
  app.post('/api/order/:link', wrap((req, res) => {
    const limited = orderLimit(req.ip);
    if (!limited.allowed) return res.status(429).set('Retry-After', String(limited.retryAfter)).json({ error: 'Too many requests from this address. Please try again later.' });
    const { orgId } = orderTarget(req);
    const b = req.body || {};
    const state = store.dispatch(orgId, 'submitInquiry', { customer: b.customer, email: b.email, question: b.question, tier: b.tier, template: b.template, factCheck: b.factCheck === true, scope: b.scope }, { kind: 'public', id: 'order-page', label: 'order page' });
    const q = state.inquiries.find(x => x.id === state.lastInquiry);
    log('info', 'order_request', { orgId, number: q.number });
    res.status(201).json({ ok: true, number: q.number, message: 'Thank you. We will review your request and email you a quote with a payment link.' });
  }));

  // ---- payment provider webhook ------------------------------------------------------
  // Provider-neutral contract: header "Autonomix-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${body}`>"
  // with the shared secret, and a body { id, type: "payment.succeeded", data: { reference: "<orgId>.<jobId>", paymentId, amount, currency: "USD" } }.
  // A translator from a specific provider's events to this contract is deployment work (see docs/PAYMENTS.md).
  function applyPayment(event, provider) {
    const ref = String(event?.data?.reference || '');
    const [orgId, jobId] = ref.split('.');
    if (!orgId || !jobId) throw Object.assign(new Error('Payment reference must be "<organization>.<job>".'), { status: 400 });
    if (event.data.currency !== 'USD') throw Object.assign(new Error('Only USD payments are supported.'), { status: 400 });
    try { store.raw(orgId); } catch { throw Object.assign(new Error('Unknown organization in payment reference.'), { status: 404 }); }
    store.dispatch(orgId, 'paymentReceived', { jobId, paymentRef: String(event.data.paymentId || ''), amount: event.data.amount, provider }, { kind: 'provider', id: 'payments', label: provider });
    const first = typeof event.id === 'string' && event.id ? store.firstWebhookDelivery(provider, event.id.slice(0, 120), orgId) : true;
    log('info', 'payment_received', { orgId, jobId, provider, duplicate: !first });
    return first;
  }
  app.post('/api/webhooks/payments', wrap((req, res) => {
    if (!cfg.paymentWebhookSecret) return res.status(404).json({ error: 'No payment provider is configured on this deployment.' });
    const header = req.get('autonomix-signature') || '';
    const parts = Object.fromEntries(header.split(',').map(p => p.trim().split('=')).filter(p => p.length === 2));
    const t = Number(parts.t);
    if (!Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > WEBHOOK_TOLERANCE_SEC || !/^[0-9a-f]{64}$/.test(parts.v1 || '')) return res.status(401).json({ error: 'Missing or expired signature.' });
    const expected = createHmac('sha256', cfg.paymentWebhookSecret).update(`${t}.${req.rawBody ?? ''}`).digest('hex');
    if (!timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1))) { log('warn', 'webhook_bad_signature', { ip: req.ip }); return res.status(401).json({ error: 'Signature does not match.' }); }
    if (req.body?.type !== 'payment.succeeded') return res.json({ received: true, ignored: true });
    const first = applyPayment(req.body, 'payment provider');
    res.json({ received: true, duplicate: !first });
  }));

  // ---- workspace ---------------------------------------------------------------
  const org = req => req.principal.orgId;
  // Report bodies can be large; the polled state carries only their metadata. Job routes serve the text.
  // Customer link tokens are shown to operators and owners only: a viewer must not be able to act as the customer.
  const linkFor = (req, j) => hasRole(req.principal.role, 'operator') && j.portal?.token ? `${org(req)}.${j.portal.token}` : null;
  const shapeJob = (req, j) => ({ ...j, portal: j.portal ? { createdAt: j.portal.createdAt, link: linkFor(req, j) } : null });
  const slim = (req, state) => ({ ...state, orderLink: state.orderLink && hasRole(req.principal.role, 'operator') ? { link: `${org(req)}.${state.orderLink.token}`, createdAt: state.orderLink.createdAt } : null, jobs: state.jobs.map(j => { const out = shapeJob(req, j); return j.report ? { ...out, report: { ...j.report, markdown: undefined, hasText: Boolean(j.report.markdown) } } : out; }) });
  const view = req => slim(req, store.get(org(req)));
  const jobFull = req => { const job = store.get(org(req)).jobs.find(j => j.id === req.params.id); if (!job) throw Object.assign(new Error('Job not found.'), { status: 404 }); return shapeJob(req, job); };
  // Job events can queue customer messages; they are sent in the background right after the response.
  const act = (role, action, payloadOf = req => req.body || {}) => [need(role), wrap((req, res) => { store.dispatch(org(req), action, payloadOf(req), actor(req)); rt.flushSoon(org(req)); res.json(view(req)); })];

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
  /** What still stands between this workspace and its first live, paid job. Computed, never self-reported. */
  function readiness(req, v) {
    const agent = v.agents.find(a => a.id === v.pilot.agentId);
    const items = [
      ['writer', 'Live report writer configured on the server', Boolean(rt.liveResearchConfigured), 'Set AUTONOMIX_RESEARCH_PROVIDER=claude and provider credentials on the host.'],
      ['permit', 'Owner has permitted the live writer', v.pilot.liveProviderAllowed === true, 'Pilot policy → Permit the live provider.'],
      ['rates', 'Rate sheet reviewed against current provider prices', Boolean(v.pilot.ratesReviewedAt), 'Pilot policy → save the rate sheet after checking the provider price list.'],
      ['payments', 'Payment provider connected (signed webhook)', Boolean(cfg.paymentWebhookSecret), 'Set AUTONOMIX_PAYMENT_WEBHOOK_SECRET and point the provider at /api/webhooks/payments.'],
      ['twofactor', 'Every owner protects sign-in with two-factor', store.ownersWithTwoFactor(org(req)) > 0 && store.listUsers(org(req)).filter(u => u.role === 'owner' && !u.disabled).every(u => u.twoFactor), 'Settings → Two-factor sign-in.'],
      ['email', 'Customer emails sent through a real email service', Boolean(rt.mail.live) && v.pilot.notifyCustomers === true, rt.mail.live ? 'Pilot policy → Email customers automatically.' : 'Set AUTONOMIX_EMAIL_API_URL, AUTONOMIX_EMAIL_API_KEY, AUTONOMIX_EMAIL_FROM and AUTONOMIX_PUBLIC_URL on the host, then turn customer emails on in the pilot policy.'],
      ['agent', 'Assigned agent meets the pilot tier', Boolean(agent) && agent.tier >= v.pilot.minTier, 'Earn and sign an autonomy grant, or adjust the pilot minimum tier.'],
      ['alerts', 'Operational alerts reach an outside channel', rt.alerting.configured, 'Set AUTONOMIX_ALERT_WEBHOOK_URL (and AUTONOMIX_ALERT_WEBHOOK_SECRET) so alerts and checkpoints leave this server.'],
      ['checkpoints', 'Audit checkpoints signed with a key outside the database', Boolean(rt.signing), 'Generate a key with npm run checkpoint:keygen and set AUTONOMIX_CHECKPOINT_KEY.'],
      ['firstLive', 'First live job accepted by a customer', v.jobs.some(j => j.status === 'completed' && j.report?.live), 'Run one Brief job end to end with the live writer.'],
    ].map(([id, label, done, how]) => ({ id, label, done, how }));
    return { items, done: items.filter(i => i.done).length, total: items.length };
  }
  app.get('/api/pilot', need('viewer'), (req, res) => { const v = view(req); res.json({ pilot: v.pilot, provider: rt.research(org(req)), tiers: v.tiers, readiness: readiness(req, v), payments: simulatedPayments() ? 'simulated' : 'provider', mail: rt.mail }); });
  app.post('/api/pilot/settings', ...act('owner', 'pilotSettings'));
  app.get('/api/jobs', need('viewer'), (req, res) => res.json(view(req).jobs));
  app.get('/api/jobs/:id', need('viewer'), wrap((req, res) => res.json(jobFull(req))));
  app.get('/api/jobs/:id/report.md', need('viewer'), wrap((req, res) => {
    const job = jobFull(req);
    if (!job.report?.markdown) throw Object.assign(new Error('No report is stored for this job.'), { status: 404 });
    res.type('text/markdown').attachment(`autonomix-job-${job.number}.md`).send(job.report.markdown);
  }));
  app.post('/api/jobs', ...act('operator', 'createJob', req => ({ ...req.body, portalToken: randomBytes(24).toString('base64url') })));
  app.post('/api/jobs/:id/fund', ...act('operator', 'fundJob', req => ({ ...req.body, jobId: req.params.id })));
  app.post('/api/jobs/:id/produce', need('operator'), wrap(async (req, res) => { await rt.runJob(org(req), req.params.id, actor(req)); res.json(view(req)); }));
  app.post('/api/jobs/:id/approve', ...act('operator', 'approveDelivery', req => ({ jobId: req.params.id })));
  app.post('/api/jobs/:id/revise', ...act('operator', 'returnForRevision', req => ({ ...req.body, jobId: req.params.id })));
  app.post('/api/jobs/:id/accept', ...act('operator', 'customerAccept', req => ({ jobId: req.params.id })));
  app.post('/api/jobs/:id/dispute', ...act('operator', 'customerDispute', req => ({ ...req.body, jobId: req.params.id })));
  app.post('/api/jobs/:id/cancel', ...act('operator', 'cancelJob', req => ({ ...req.body, jobId: req.params.id })));
  // Retainers: recurring jobs for one customer. Each issue is its own quote, payment and delivery.
  app.post('/api/retainers', need('operator'), wrap(async (req, res) => { store.dispatch(org(req), 'createRetainer', req.body || {}, actor(req)); await rt.issueRetainers(org(req), actor(req)); res.status(201).json(view(req)); }));
  app.post('/api/retainers/issue', need('operator'), wrap(async (req, res) => { await rt.issueRetainers(org(req), actor(req)); res.json(view(req)); }));
  app.post('/api/retainers/:id/pause', ...act('operator', 'pauseRetainer', req => ({ retainerId: req.params.id })));
  app.post('/api/retainers/:id/resume', need('operator'), wrap(async (req, res) => { store.dispatch(org(req), 'resumeRetainer', { retainerId: req.params.id }, actor(req)); await rt.issueRetainers(org(req), actor(req)); res.json(view(req)); }));
  app.post('/api/retainers/:id/cancel', ...act('operator', 'cancelRetainer', req => ({ retainerId: req.params.id })));
  // Customer messages: sent automatically; operators settle unknown outcomes and retry failures.
  app.post('/api/messages/send', need('operator'), wrap(async (req, res) => { await rt.flushOutbox(org(req), actor(req)); res.json(view(req)); }));
  app.post('/api/messages/:id/resolve', ...act('operator', 'resolveMessage', req => ({ ...req.body, messageId: req.params.id })));
  // Public order page: the owner creates, rotates or removes its link; operators quote or decline requests.
  app.post('/api/pilot/order-link', ...act('owner', 'setOrderLink', req => ({ token: req.body?.remove === true ? null : randomBytes(24).toString('base64url') })));
  app.post('/api/inquiries/:id/quote', ...act('operator', 'quoteInquiry', req => ({ inquiryId: req.params.id, portalToken: randomBytes(24).toString('base64url') })));
  app.post('/api/inquiries/:id/decline', ...act('operator', 'declineInquiry', req => ({ ...req.body, inquiryId: req.params.id })));
  // Operational alerts: the current list is computed from the workspace; the log shows history and delivery.
  app.get('/api/alerts', need('viewer'), (req, res) => res.json({ current: store.get(org(req)).alerts, history: store.alertHistory(org(req)), delivery: rt.alerting }));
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
  app.get('/api/audit/export.json', need('auditor'), (req, res) => res.attachment('autonomix-evidence.json').json({ exportedAt: new Date().toISOString(), version: VERSION, verification: store.verify(org(req)), checkpoints: store.checkpoints(org(req), 500), publicKey: rt.signing?.publicKey || null, audit: store.auditAll(org(req)), journal: store.journalAll(org(req)) }));
  // Signed checkpoints: heads of both chains, signed with a key the database never holds. Keep or publish them elsewhere.
  app.get('/api/checkpoints', need('auditor'), (req, res) => res.json({ checkpoints: store.checkpoints(org(req)), signing: rt.signing, publishing: rt.alerting }));
  app.post('/api/checkpoints', need('owner'), wrap(async (req, res) => { const created = await rt.checkpoint(org(req), { force: true }); res.status(201).json({ checkpoint: created, checkpoints: store.checkpoints(org(req)), signing: rt.signing, publishing: rt.alerting }); }));

  // ---- administration ------------------------------------------------------------
  app.get('/api/users', need('owner'), (req, res) => res.json(store.listUsers(org(req))));
  app.post('/api/users', need('owner'), wrap((req, res) => res.status(201).json(store.createUser(org(req), req.body || {}, by(req)))));
  app.patch('/api/users/:id', need('owner'), wrap((req, res) => res.json(store.updateUser(org(req), req.params.id, req.body || {}, req.principal.id, by(req)))));
  // Account recovery for members: an owner issues a temporary password, or removes a lost authenticator.
  // API keys cannot do either: both need an interactive owner.
  app.post('/api/users/:id/reset-password', need('owner'), interactive, wrap((req, res) => { const r = store.resetPassword(org(req), req.params.id, req.principal.id, by(req)); log('warn', 'password_reset', { user: req.params.id, by: req.principal.id }); res.json(r); }));
  app.post('/api/users/:id/reset-2fa', need('owner'), interactive, wrap((req, res) => { const user = store.resetTwoFactor(org(req), req.params.id, req.principal.id, by(req)); log('warn', 'two_factor_reset', { user: req.params.id, by: req.principal.id }); res.json({ user }); }));
  app.get('/api/api-keys', need('owner'), (req, res) => res.json(store.listApiKeys(org(req))));
  app.post('/api/api-keys', need('owner'), wrap((req, res) => res.status(201).json(store.createApiKey(org(req), req.body || {}, by(req)))));
  app.post('/api/api-keys/:id/revoke', need('owner'), wrap((req, res) => { store.revokeApiKey(org(req), req.params.id, by(req)); res.json({ ok: true }); }));
  app.get('/api/backup', need('owner'), wrap((req, res) => {
    const dir = mkdtempSync(join(tmpdir(), 'autonomix-backup-'));
    const file = join(dir, 'backup.sqlite');
    store.backup(file);
    res.download(file, `autonomix-backup-${new Date().toISOString().slice(0, 10)}.sqlite`, () => rmSync(dir, { recursive: true, force: true }));
  }));
  app.get('/api/metrics', (req, res) => {
    const bearer = (req.get('authorization') || '').replace(/^Bearer /, '');
    if (!(cfg.metricsToken && sameSecret(bearer, cfg.metricsToken)) && !(req.principal && hasRole(req.principal.role, 'auditor'))) {
      // Signed in without the role is 403; not signed in (or a wrong token) is 401.
      return res.status(req.principal ? 403 : 401).json({ error: 'Metrics require an auditor session or the metrics token.' });
    }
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
