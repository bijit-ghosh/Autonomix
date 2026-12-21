# Validation results

Validated release 1.0.0 on December 21, 2026 with Node.js 24.

| Check | Result |
| --- | --- |
| `npm test` | 49 unit, domain, API, persistence, tamper, recovery and tenant-isolation tests passed |
| `npm run build` | Vite production build passed |
| `npm run test:e2e` | 11 Playwright tests passed against the production bundle (desktop and 390px mobile) |
| `npm audit --omit=dev` | 0 known vulnerabilities |
| Docker image | Built and readiness-checked in CI (`docker` job); no Docker daemon in the authoring container |

Coverage includes: per-asset journal balancing; rebuild of balances from the journal; 300-cycle randomized invariant run; reservation before dispatch and release of unused reservation; duplicate outcome rejection; unknown-outcome holds and reconciliation; breaker freeze on unknown exposure; dispatch re-check on freeze and pause; emergency stop and owner-only release; spend, reserve and tier caps; simulated-day resets; role and actor permissions (agents and the scheduler cannot govern); evidence-gated, one-tier, expiring, revocable, version-bound grants; held-out evaluation, canary and automatic rollback; loss-streak pause; escrow accept/dispute/expiry; reversal rules; deterministic replay; first-run setup; login rate limit; API-key role ceiling; user disablement ending sessions; organization isolation; append-only triggers; tamper detection; crash recovery to unknown; adapter timeout to unknown; cross-origin, malformed and oversized requests; benchmark determinism.

These checks establish simulation-platform behavior, not live financial correctness, independent security assurance or real-world agent profitability. See [launch readiness](LAUNCH_READINESS.md) and [maturity](MATURITY.md).
