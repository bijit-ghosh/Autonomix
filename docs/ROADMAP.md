# Roadmap

This is a capability roadmap, not a delivery-date commitment.

| Milestone | Scope | Exit evidence |
| --- | --- | --- |
| 0 — Local sandbox (implemented) | Console, deterministic economy, caps, persistence, operator review | Domain/API/browser tests and reproducible build |
| 1 — Hosted platform (implemented in 1.0) | Authentication, organizations, roles, API keys, migrations, backups, metrics, containers; ledger, intents, grants, canaries, benchmarks | 49 unit/API + 11 browser tests, tenant isolation and tamper tests, CI container check |
| 2 — Real economic work | One narrowly scoped revenue connector and compute provider, reconciled ledger, retries and idempotency | Realized receipts reconciled against all costs and liabilities |
| 3 — Controlled assets | Explicit legal ownership/custody, isolated signer, allowlists, approval limits, emergency stop | Independent security review and sandbox transaction reconciliation |
| 4 — Evaluated improvement | Versioned candidates, isolated evaluation, held-out benchmarks, canaries, rollback | Reproducible improvement evidence without permission escalation |
| 5 — Sustained autonomy | Long-horizon operation under defined limits and honest communication policy | Auditable survival results including failures, fees and recovery |

Prioritize one verifiable economic loop before expanding the number of integrations. See [launch readiness](LAUNCH_READINESS.md) for the release gates and [product quadrants](PRODUCT_QUADRANTS.md) for ownership of each capability.

## Refined implementation sequence

See [capability plan](CAPABILITY_PLAN.md) for all ten requested subsystems, their dependencies and exact status. [Progressive autonomy](PROGRESSIVE_AUTONOMY.md) defines the permission transitions independently of behavior improvements.
