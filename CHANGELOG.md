# Changelog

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
