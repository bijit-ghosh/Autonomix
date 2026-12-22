# Maturity assessment (v1.3, 2026-12-22)

Two different questions get two different scores.

1. **Platform maturity:** how complete and verified each capability is for its stated scope (simulation plus one opt-in live workflow). Code and tests can move this.
2. **Live commercial readiness:** whether real customers can pay real money for live work today. This is gated by things code cannot settle: measured live usage, a connected payment provider, and the legal, custody and security decisions in [launch readiness](LAUNCH_READINESS.md). `AGENTS.md` forbids connecting live funds as a side effect of engineering work, so this score stays below 10 until those are done.

## Platform maturity

| Capability | v0.1 | v1.1 | v1.2 | v1.3 | Evidence | What remains |
| --- | --- | --- | --- | --- | --- | --- |
| Double-entry ledger | 2 | 10 | 10 | 10 | Balanced per-asset postings, reversals, rebuild = cached balances, append-only triggers, invariant tests | Multi-currency; bank statement matching |
| Reservations and durable intents | 0 | 10 | 10 | 10 | Reserve before dispatch, re-check at dispatch, idempotent recording; v1.2 saves every finished provider result before recording it | — |
| Unknown-outcome reconciliation | 0 | 10 | 10 | 10 | Timeouts → unknown, exposure held; v1.2 recovers a finished call after a crash from the saved result (tested) | Provider-specific settlement windows |
| Compute-to-cash circuit breaker | 1 | 10 | 10 | 10 | Four states with hysteresis, tested thresholds | Metered real pricing over time |
| Progressive autonomy | 3 | 10 | 10 | 10 | Owner-signed, one-tier, version-bound, expiring, revocable grants | Live evidence (T2+ correctly unreachable in simulation) |
| Governed improvement | 2 | 10 | 10 | 10 | Held-out evaluation, approval gate, canary, rollback | Real code/prompt candidates in isolated sandboxes |
| Identity, roles, tenancy | 0 | 9 | 10 | 10 | Sessions, scrypt, RBAC, API keys, org isolation; v1.2 two-factor sign-in (RFC 6238 codes, single use, tested against reference values) | Single sign-on (SAML/OIDC) for large enterprises |
| Audit and evidence | 2 | 10 | 10 | 10 | Hash-chained journal and audit, tamper detection, exports | External anchoring of head hashes |
| Truthfulness gate | 0 | 6 | 7 | 8 | Nine checks before delivery including provenance and quoted support for every source; human review; v1.3 applies a gate to every automated customer email (amounts must match the job, no guarantees, no secrets) | Fact checking of findings |
| Research pilot (first paid workflow) | — | 8 | 9 | 9 | v1.2: tier-priced review, margin guard, customer link (pay, read, accept, dispute), signed payment webhook with retry safety, go-live checklist; browser-tested end to end | A specific payment provider connected; a measured live cohort |
| Growth features (templates, retainers, customer email, unit economics) | — | — | — | 9 | v1.3: four templates; weekly/monthly retainers with margin guard and no back-fill; customer emails with the durable send protocol (unknown never resent) and crash recovery; unit economics by template, tier and channel; browser-tested | The HTTP mailer is tested against a fake server, not a real provider; no stored-card subscriptions |
| Operations | 2 | 9 | 9 | 9 | Container, Render blueprint, health/readiness, metrics, logs, backups, migrations (v1.1 → v1.2 upgrade tested), graceful shutdown; sandbox-validated image | Managed database to run more than one server; external alerting |
| Test coverage | 5 | 10 | 10 | 10 | 100 unit/API + 14 browser tests; CI with dependency audit and container build | — |

**Platform overall: 9.6 / 10** (unchanged rounding: v1.3 added a new capability at 9 and raised the truthfulness gate to 8). The remaining points are fact checking, single sign-on, horizontal scale, anchoring and a real email provider check — all known, none blocking a small live pilot.

## Live commercial readiness: 6 / 10

| Gate | Status |
| --- | --- |
| Product can take a job from quote to cash with full accounting | Done (simulated money) |
| Pricing leaves margin after review | Done: Brief margin moved from about 49% to about 80% in the sandbox run; quotes below the minimum margin are refused |
| Customer self-service for payment, delivery and acceptance | Done (customer link) |
| Owner accounts protected with two-factor | Available; each owner must turn it on |
| Customer communication automated | Done (simulated mailer); a real email service needs four server settings and an owner's opt-in |
| A real payment provider connected | Not done: the webhook contract is ready; a provider translator and account are needed |
| Live writer exercised against the real API | Not done: tested against a mocked API only |
| First live jobs accepted by real customers, with measured margin and refund rate | Not done |
| Legal owner of funds, custodian, jurisdiction, independent security review | Not done (business decisions) |

Reaching 10 requires the last four rows. Code alone cannot complete them, and claiming otherwise would mislead.
