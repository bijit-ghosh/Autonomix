# Maturity assessment (v1.6, 2026-12-27)

Two different questions get two different scores.

1. **Platform maturity:** how complete and verified each capability is for its stated scope (simulation plus one opt-in live workflow). Code and tests can move this.
2. **Live commercial readiness:** whether real customers can pay real money for live work today. This is gated by things code cannot settle: measured live usage, a connected payment provider, and the legal, custody and security decisions in [launch readiness](LAUNCH_READINESS.md). `AGENTS.md` forbids connecting live funds as a side effect of engineering work, so this score stays below 10 until those are done.

## Platform maturity

| Capability | v0.1 | v1.1 | v1.2 | v1.3 | v1.4 | v1.5 | Evidence | What remains |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Double-entry ledger | 2 | 10 | 10 | 10 | 10 | 10 | Balanced per-asset postings, reversals, rebuild = cached balances, append-only triggers, invariant tests | Multi-currency; bank statement matching |
| Reservations and durable intents | 0 | 10 | 10 | 10 | 10 | 10 | Reserve before dispatch, re-check at dispatch, idempotent recording; v1.2 saves every finished provider result before recording it | — |
| Unknown-outcome reconciliation | 0 | 10 | 10 | 10 | 10 | 10 | Timeouts → unknown, exposure held; v1.2 recovers a finished call after a crash from the saved result (tested) | Provider-specific settlement windows |
| Compute-to-cash circuit breaker | 1 | 10 | 10 | 10 | 10 | 10 | Four states with hysteresis, tested thresholds | Metered real pricing over time |
| Progressive autonomy | 3 | 10 | 10 | 10 | 10 | 10 | Owner-signed, one-tier, version-bound, expiring, revocable grants | Live evidence (T2+ correctly unreachable in simulation) |
| Governed improvement | 2 | 10 | 10 | 10 | 10 | 10 | Held-out evaluation, approval gate, canary, rollback | Real code/prompt candidates in isolated sandboxes |
| Identity, roles, tenancy | 0 | 9 | 10 | 10 | 10 | 10 | Sessions, scrypt, RBAC, API keys, org isolation; v1.2 two-factor sign-in (RFC 6238 codes, single use, tested against reference values); v1.5 recovery codes, owner-led password and two-factor resets, per-person session list with sign-out, and every identity change in the hash-chained audit log; v1.6 password reset by email (single-use, 30-minute links stored as hashes; same answer for unknown addresses; two-factor stays on) | Single sign-on (SAML/OIDC) for large enterprises |
| Audit and evidence | 2 | 10 | 10 | 10 | 10 | 10 | Hash-chained journal and audit, tamper detection, exports; v1.4 daily Ed25519-signed checkpoints (key outside the database, append-only, published by webhook) and an offline checker that catches a rebuilt history (tested with a forged export) | A public timestamping service or transparency log, so the operator cannot quietly withhold checkpoints |
| Truthfulness gate | 0 | 6 | 7 | 8 | 8 | 9 | Nine checks before delivery including provenance and quoted support for every source; human review; v1.3 gate on every customer email; v1.4 optional claim-by-claim fact check of every cited sentence against its quoted sources, by a separate checker pass | Checking the sources themselves; the live checker exercised on real traffic |
| Research pilot (first paid workflow) | — | 8 | 9 | 9 | 9 | 9 | v1.2: tier-priced review, margin guard, customer link (pay, read, accept, dispute), signed payment webhook with retry safety, go-live checklist; browser-tested end to end; v1.4 adds a public order page with operator-reviewed quotes | A specific payment provider connected; a measured live cohort |
| Growth features (templates, retainers, customer email, unit economics) | — | — | — | 9 | 9 | 9 | v1.3: four templates; weekly/monthly retainers with margin guard and no back-fill; customer emails with the durable send protocol (unknown never resent) and crash recovery; unit economics by template, tier and channel; browser-tested | The HTTP mailer is tested against a fake server, not a real provider; no stored-card subscriptions |
| Trust features (verified reports, order page, alerts, checkpoints) | — | — | — | — | — | 9 | v1.4: Verified surcharge per tier, worst case includes the checker call, unknown checker outcomes reconciled; order page with rate limits, a 25-request cap, constant-time link checks and no email before an operator quotes; ten-item go-live checklist; browser-tested | The live checker and the alert webhook are tested against stand-ins, not real providers |
| Operations | 2 | 9 | 9 | 9 | 9 | 9 | Container, Render blueprint, health/readiness, metrics, logs, backups, migrations (v1.3 → v1.4 upgrade tested), graceful shutdown; v1.4 alerts computed from state and sent to a signed webhook with retries | Managed database to run more than one server |
| Test coverage | 5 | 10 | 10 | 10 | 10 | 10 | 151 unit/API + 17 browser tests; CI fails below 95% line, 80% branch and 88% function coverage (now 98.7 / 86.0 / 95.7); v1.6 sweep calls all 93 operations with real, unknown and malformed input (over 700 requests, no server error allowed) and checks each route's role for all four roles; automated database upgrade test; dependency audit and container build | — |
| Engineering quality | — | — | — | — | — | 9 | v1.5: ESLint in CI, including a rule that keeps `core/` free of I/O, clock and randomness; CodeQL security scanning; Dependabot; an OpenAPI 3.1 file generated from the routes and checked in CI, so a route missing from the docs or a role the docs get wrong fails the build | Typed request and response schemas in the OpenAPI file |

**Platform overall: 9.8 / 10.** v1.6 added password reset by email and a sweep of every route; the sweep found one wrong status code (a signed-in viewer got 401 instead of 403 from metrics), now fixed. v1.5 closed account recovery (a lost authenticator no longer locks anyone out), put every identity change in the audit chain, hardened the offline evidence checker (withheld records and malformed checkpoints are now caught and named) and added the checks a mature repository runs on every change: lint, a coverage floor, CodeQL and a drift-checked API spec. v1.4 raised the truthfulness gate to 9, closed external alerting and signed anchoring of the audit heads, and added a trust capability at 9. What remains is known and does not block a small live pilot: checking sources themselves, single sign-on, a server database for horizontal scale, a public timestamping service, and checks against real email, alert and payment providers.

## Live commercial readiness: 6 / 10

| Gate | Status |
| --- | --- |
| Product can take a job from quote to cash with full accounting | Done (simulated money) |
| Pricing leaves margin after review | Done: Brief margin moved from about 49% to about 80% in the sandbox run; quotes below the minimum margin are refused |
| Customer self-service for payment, delivery and acceptance | Done (customer link) |
| New customers can ask for work without the operator in the loop | Done (order page, v1.4); an operator still quotes each request |
| Problems reach someone outside the console | Available (v1.4 alert webhook); needs an incident channel configured |
| Owner accounts protected with two-factor | Available; each owner must turn it on |
| Customer communication automated | Done (simulated mailer); a real email service needs four server settings and an owner's opt-in |
| A real payment provider connected | Not done: the webhook contract is ready; a provider translator and account are needed |
| Live writer exercised against the real API | Not done: tested against a mocked API only |
| First live jobs accepted by real customers, with measured margin and refund rate | Not done |
| Legal owner of funds, custodian, jurisdiction, independent security review | Not done (business decisions) |

Reaching 10 requires the last four rows. Code alone cannot complete them, and claiming otherwise would mislead.
