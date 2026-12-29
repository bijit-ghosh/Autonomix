# Changelog

## 1.6.0 — 2026-12-27

Password reset by email, and a test that calls every route every way. Database migration v6 runs automatically.

### Password reset by email
- *Forgot your password?* on the sign-in page emails a link to choose a new password. It appears only when a real email service is configured (the same settings as customer email); otherwise owners reset passwords from Settings → People, as before.
- The link works once, for 30 minutes. Only a hash of it is stored, and a newer request, a password change, an owner reset or disabling the member retires it.
- The answer is identical whether or not the address has an account, the email is sent without making the answer wait, and requests are rate limited per address and per sender.
- The token travels in the link's `#` fragment, which browsers never send to a server, and the page removes it from the address bar as soon as it has read it.
- Using the link signs the person out everywhere. Two-factor sign-in stays on, so control of someone's inbox is not enough to get into their account.
- Requests and completed resets are `security` records in the hash-chained audit log; the token never is.

### Every route, every way in
- New `server/sweep.test.js` reads the OpenAPI file and calls all 93 operations as the owner, with real and unknown ids and with empty, malformed and oversized bodies: over 700 requests, none may return a server error. It then checks that every non-public route refuses a caller with no session, and that each route admits or refuses each of the four roles exactly as documented.
- **Fixed:** the sweep found that `GET /api/metrics` answered a signed-in viewer with 401 (not signed in) instead of 403 (not allowed).

### Tests
- 151 unit and API tests (from 138) and 17 browser tests (from 16). Coverage: 98.7% lines, 86.0% branches, 95.7% functions.
- The reset flow was also run end to end in a browser against the real HTTP email adapter and a local stand-in email API.

## 1.5.0 — 2026-12-25

Account recovery, an audited identity trail, a stronger evidence checker, and the engineering checks a mature repository runs on every change. Database migration v5 runs automatically; earlier databases upgrade in place (tested).

### Account recovery and sessions
- **Recovery codes:** turning on two-factor sign-in shows ten single-use codes once. Each signs you in once in place of an authenticator code. A new set needs your password and retires the old one. Codes are stored as hashes.
- **Owner-led resets:** an owner can issue a member a temporary password, or remove a lost authenticator. Both sign the person out everywhere. Neither works on yourself, and API keys cannot do either.
- **Where you're signed in:** each person sees their sessions (device, address, when signed in, last active) and can end any other session, or all of them at once.

### Audit
- Every identity change is now a `security` record in the hash-chained audit log: members added, role changes, disabling and enabling, password changes and resets, two-factor on, off and reset, recovery codes created and used, sessions ended, API keys created and revoked. Before 1.5 these went to the process log only. Only the identity store can write these records, from a fixed list with fixed fields, so no secret can be recorded.

### Evidence checker
- `npm run evidence:verify` now names withheld records ("signed 12 entries but the export has 11"). It checks that checkpoint 1 links to the genesis and that sequence numbers are consecutive. It fails cleanly on malformed checkpoints and on files that are not evidence exports, instead of crashing. Branch coverage went from 44% to 93%.

### Security fix
- The metrics token is now compared in constant time.

### Engineering
- ESLint in CI, with a rule that fails the build if `core/` imports anything outside `core/`, or reads the clock, randomness, the network or the process.
- A coverage floor in CI: 95% lines, 80% branches, 88% functions. Today: 98.5%, 84.5%, 91.7%.
- CodeQL security scanning on every pull request and weekly.
- `docs/openapi.json` (OpenAPI 3.1, 91 operations) is generated from the routes and roles in `server/app.js` and the descriptions in `docs/API.md`. A test fails if the file is stale, if a route is undocumented, or if the docs name a different role from the one the server checks.
- Dependency updates: Vite 8, @vitejs/plugin-react 6, concurrently 10, Playwright 1.66, lucide-react 1.x, GitHub Actions v7.
- Removed unused imports and variables across the UI and tests.

### Documentation and repository

- **Interactive architecture.** `docs/diagrams/architecture.html` is a 7-step tour of the system map with a component reference table (where each part lives, the rules it keeps, what tests it). `architecture-job.html` walks through a paid research job in 8 steps, with failure handling. Both work by keyboard, show the complete figure without JavaScript or motion, and have static SVG copies. The stale v0.1 `runtime.html` is retired.
- **README rewritten:** screenshots, badges, quick start, feature and status tables, configuration, testing and a documentation map. Corrected the claim that the ledger is not double-entry.
- **New docs:** documentation index, glossary, FAQ, troubleshooting, threat model; architecture and repository structure updated to 1.4.
- **Community files:** SECURITY, CODE_OF_CONDUCT, SUPPORT, CITATION, issue forms, pull request template, Dependabot, `.editorconfig`, `.nvmrc`, an expanded CONTRIBUTING.

## 1.4.0 — 2026-12-23

Makes the research pilot easier to trust and easier to buy from: an optional fact check that customers pay for, a public order page, alerts that leave the console, and signed audit checkpoints that a rewritten history cannot fake. Everything stays simulated by default. Each outside connection (alert webhook, signing key, checker model) is off until a server setting turns it on.

### Verified reports
- New **Verified** option on jobs, retainers and order requests, with a surcharge per tier (Brief +$20, Standard +$50, Deep dive +$100). The worst-case quote includes the extra checker request, so the margin floor still holds.
- A separate checker pass judges each cited sentence (up to 300) against only the passages quoted from its sources: supported, unsupported or unclear. A new automatic check passes only if every claim was checked, none is unsupported and no more than 10% are unclear. Otherwise the report goes back for revision, with the unsupported claims in the note.
- Live writer: one extra request with a fixed JSON schema and no tools (`AUTONOMIX_CHECKER_MODEL` can choose the model). A dropped connection is an *unknown* outcome, reconciled like any paid call. A refusal fails the check. Tested with a stand-in API client only.
- The job page shows the fact-check summary and any unsupported claims; the customer page shows how many claims were checked.

### Public order page
- `/order/<link>`: visitors pick a template, tier and Verified, ask a question and leave an email. Each submission becomes an **order request**: nothing is priced, charged or emailed until an operator quotes it (as an ordinary job with its own customer link) or declines it.
- Owner-controlled link (create, replace, remove) plus a *Public order page* switch in the pilot policy. Per-IP rate limit (`AUTONOMIX_ORDER_RATE`), at most 25 waiting requests, repeat requests refused, links compared in constant time.

### Alerts
- Computed from the workspace, never ticked by hand: ledger out of balance, emergency stop, unknown outcomes, pilot budget overrun or at 80%, restricted or frozen agents, customer emails needing a decision, reviews waiting over 24 hours, blocked retainer issues and waiting order requests. They clear by themselves.
- Shown on Overview. With `AUTONOMIX_ALERT_WEBHOOK_URL`, opened and cleared alerts are posted (HTTPS only) with an idempotency key and, with a secret set, an HMAC signature. Failed sends are retried and logged.

### Signed audit checkpoints
- Daily checkpoints of both chain heads and a balance hash, each linked to the previous one and stored append-only. They are signed with an Ed25519 key from `AUTONOMIX_CHECKPOINT_KEY` (made by `npm run checkpoint:keygen`; never stored in the database) and posted to the alert webhook. Owners can write one on demand.
- Evidence exports include checkpoints and the public key. `npm run evidence:verify -- evidence.json key.pem` checks an export offline and catches a history rebuilt from scratch (tested with a forged export).

### Product
- Go-live checklist: 10 items (adds external alerts and signed checkpoints).
- Database migration v4 (checkpoints, checkpoint publications, alert log); a v1.3 database upgrades in place (tested).
- 21 new unit/API tests (121 in all) and a browser test for the order page, Verified reports and checkpoints (15 in all).

## 1.3.0 — 2026-12-22

Adds the features most likely to grow revenue from the research pilot: repeatable products, recurring revenue, automatic customer communication and the numbers to price by. Everything stays simulated by default; real email needs server settings plus an owner's opt-in.

### Products and recurring revenue
- **Job templates:** research report, competitor watch, market scan and vendor comparison. A template sets the section outline; the tier still sets price, length, sources and checks.
- **Retainers:** a weekly or monthly series of jobs for one customer (1–24 issues, optional discount up to 20%). Each issue is its own quote, customer link, payment and acceptance, and must clear the margin floor. The scheduler issues due jobs; missed periods are never issued in bulk; a refused issue (for example the open-job limit) waits and is logged once. Pause, resume and cancel.
- Monthly recurring value on the pilot page.

### Customer emails
- Quote, delivery, receipt, refund, failure and cancellation emails to customers who gave an address, once the owner turns them on (off by default).
- Messages are built only from the job's own figures and pass a truthfulness check (amounts must match the job, no guarantees, no secrets) before they are queued. The customer-link secret is filled in only at send time and never stored in a message.
- Send protocol like other external effects: authorise and mark sending, call the mailer, save the result, record it. A crash mid-send or an unanswered request leaves the message *unknown* and it is never resent automatically; a person confirms, resends or drops it. Refusals retry up to three times. At most eight messages per job.
- Simulated mailer by default; an HTTP mailer (JSON `{from, to, subject, text}`, bearer key, idempotency key) is built only when `AUTONOMIX_EMAIL_API_URL`, `AUTONOMIX_EMAIL_API_KEY`, `AUTONOMIX_EMAIL_FROM` and `AUTONOMIX_PUBLIC_URL` are all set.

### Analytics
- Unit economics of closed jobs by template, tier and channel (one-off or retainer): revenue, cost, net, margin, refund rate, attempts per job and hours to deliver.

### Product
- Go-live checklist gains "customer emails sent through a real email service" (8 items).
- 16 new unit/API tests (100 in all) and a browser test for retainers and emails (14 in all).

## 1.2.0 — 2026-12-21

Turns the research pilot from an operator console into a customer-facing workflow, and closes the gaps found in the v1.1 review. Payments stay simulated until a provider is connected; no live funds.

### Pricing
- Review cost per tier (Brief $9 spot check, Standard $25, Deep dive $40), included in every quote's margin.
- Minimum worst-case margin (default 25%): quotes below it are refused.
- The pilot records when the owner last reviewed the rate sheet.

### Customer link, payments and delivery
- Each job gets a private customer link: progress, payment (simulated in a sandbox), the reviewed report, and accept or dispute for a full refund. A link can act only on its own job; viewers never see it.
- Signed payment webhook (`/api/webhooks/payments`, HMAC with a timestamp): funds the job once, acknowledges retries, refuses wrong amounts and late payments. A payment-provider identity can only confirm payments.

### Reliability and quality
- Every finished provider result is saved before it is recorded; a crash in between now recovers the real outcome instead of leaving it unknown.
- New check: every source must back a statement with a passage quoted from it (from the API's citations for the live writer).

### Security
- Two-factor sign-in with authenticator apps (RFC 6238), single-use codes, required at login once enabled.

### Product
- Go-live checklist on the pilot page, computed from the workspace.
- Database migration v3; v1.1 databases upgrade in place (a deliberate v1.1 review cost is kept).
- 12 new unit/API tests and a browser test for the customer flow.

## 1.1.0 — 2026-12-21

Research-report pilot: the first paid workflow from the objective's product wedge. Payments are recorded, never collected; the live writer is off by default.

### Pilot
- Research jobs: brief validation, fixed tier prices, worst-case quotes from an owner-set rate sheet, per-job and total pilot budgets, open-job and attempt limits.
- Customer prepayments are held as liabilities (`liability:customer-deposits`) and are excluded from owner capital until acceptance; disputes book revenue and a full refund; failures and cancellations return the prepayment.
- Eight automatic delivery checks, including provenance (every cited source must appear in the writer's retrieval log), cited figures and no guarantees.
- Human review before delivery, with reviewer time charged to the agent as `expense:human-review`.
- Cost overruns are booked separately and pause the pilot; unknown outcomes stay reserved and can be resolved by an owner with provider evidence.

### Writers
- Simulated writer (default): deterministic, labelled reports with planted defects to exercise revision.
- Live Claude writer (opt-in): web search, adaptive thinking, streaming, pause-turn resumption, refusal fallback, metered per-attempt cost. Requires `AUTONOMIX_RESEARCH_PROVIDER=claude`, credentials, and the owner's permission.

### Console and API
- Research pilot page with job table, next-step actions, check results, history and report preview/download; `/api/pilot`, `/api/jobs/*`, `/api/intents/:id/resolve`.
- 23 new tests (domain, writers, API) and a browser test for the full job flow.

## 1.0.0 — 2026-12-21

Platform release. Everything remains simulation-only; no live funds or external effects.

### Accounting
- Append-only double-entry journal with per-asset balancing, reversals, chart of accounts and trial balance; balances are rebuilt from the journal during verification.
- Hash-chained journal and audit tables guarded by SQLite append-only triggers; tamper detection and JSON/CSV evidence export.
- Capital injections are equity, allocations are internal transfers, escrow is restricted cash.

### Execution
- Durable intent protocol: quote → reserve worst-case cost → re-check authority at dispatch → execute through an adapter → record → reconcile.
- Unknown outcomes (including adapter timeouts and crashes mid-dispatch) keep exposure reserved until reconciled; nothing is blindly retried.
- Asynchronous runtime with per-organization serialization, startup recovery and a server-side autopilot.
- Six market scenarios: normal, downturn, cost spike, price war, provider outage, refund wave.

### Control
- Authentication (scrypt passwords, HttpOnly sessions), roles (owner/operator/auditor/viewer), API keys, organization isolation, rate limiting, security headers, CSP.
- Autonomy grants wired to the evaluator: owner-signed, one tier at a time, version- and policy-bound, expiring, revocable, auto-demoted.
- Per-agent circuit breakers (normal/conserve/restricted/frozen) with hysteresis; tier-based per-task cost caps; workspace emergency stop.

### Improvement
- Held-out candidate evaluation across seeds and shocks; approval only after passing; 6-cycle canary with automatic rollback; manual rollback.
- Analytics-generated proposals; benchmark lab for fleet shock testing.
- Operator-initiated escrowed subcontracts (simulation of T3 delegation).

### Operations
- Dockerfile, docker-compose, Render blueprint, readiness checks, Prometheus metrics, JSON logs, backups, schema migrations, graceful shutdown.
- 49 unit/API tests and 11 browser tests; CI adds dependency audit and container build.

### Breaking
- All API routes except health/readiness/auth now require authentication.
- The legacy `autonomy` label is replaced by `tier`; approving a proposal no longer raises it.
- A v1 database's snapshot is archived unchanged; the first organization starts from a fresh journaled workspace.
