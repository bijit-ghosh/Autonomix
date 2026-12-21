# Maturity assessment (v1.0, 2026-12-21)

Scores rate how complete and verified each capability is **for its stated scope**. Scope matters: Autonomix 1.0 is a production-grade *simulation* control plane. Live funds and external effects are intentionally not connected (see `AGENTS.md`), so "live" columns stay at their prerequisite stage regardless of code quality.

| Capability | v0.1 | v1.0 (simulation scope) | Evidence | What remains for live operation |
| --- | --- | --- | --- | --- |
| Double-entry ledger | 2 | 10 | Balanced per-asset postings, reversals, rebuild = cached balances, append-only triggers, 300-cycle invariant test | Multi-currency FX policy; external statement reconciliation |
| Reservations and durable intents | 0 | 10 | Reserve before dispatch, re-check at dispatch, idempotent outcome recording, crash recovery to *unknown* | Real adapter idempotency keys and provider lookups |
| Unknown-outcome reconciliation | 0 | 10 | Timeouts → unknown, exposure held, breaker freeze above limit, reconcile endpoint and autopilot | Provider-specific settlement windows |
| Compute-to-cash circuit breaker | 1 | 10 | Four states with hysteresis, tested thresholds, conserve routing, restricted cool-down | Metered real pricing |
| Progressive autonomy | 3 | 10 | Evaluator wired; owner-signed, one-tier, version/policy-bound, expiring, revocable grants; demotion | Live evidence ingestion (T2+ correctly unreachable in simulation) |
| Governed improvement | 2 | 10 | Held-out evaluation, approval gate, canary, automatic + manual rollback | Real code/prompt candidates in isolated sandboxes |
| Identity, roles, tenancy | 0 | 10 | Sessions, scrypt, RBAC, API keys, org isolation tests, rate limits, CSP | SSO/SAML, MFA |
| Audit and evidence | 2 | 10 | Hash-chained journal + audit, tamper-detection test, CSV/JSON export | External anchoring of head hashes |
| Benchmarks and shocks | 1 | 10 | Deterministic cohort runner, six scenarios, survival/drawdown metrics | Long-horizon live cohorts |
| Escrow / delegation | 0 | 9 | Escrow lock, accept/dispute/expiry, internal-transfer accounting | Agent-initiated contracts require T3 live evidence |
| Truthfulness gate for outbound claims | 0 | 3 | Commitments limited to typed intents; no outbound messaging exists | Claim/provenance checker before any customer messaging |
| Operations | 2 | 9 | Docker, compose, Render blueprint, readiness, metrics, logs, backups, migrations, graceful shutdown | Managed DB for horizontal scale; external alerting |
| Test coverage | 5 | 10 | 49 unit/API + 11 browser tests, CI with audit and container build | — |

**Overall:** the simulation platform is feature-complete against the ten-capability plan except the truthfulness gate (only meaningful once outbound messaging exists). Live commercial readiness is gated by non-code decisions — legal ownership, custody, jurisdiction, and an independent security review — listed in [launch readiness](LAUNCH_READINESS.md).
