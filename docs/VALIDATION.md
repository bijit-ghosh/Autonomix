# Validation results

Validated the local MVP build on December 6, 2026 with Node.js 24.22.3.

| Check | Result |
| --- | --- |
| `npm test` | 17 backend/domain/API and autonomy/replay tests passed |
| `npm run build` | Vite production build passed |
| `npm run test:e2e` | 5 Playwright tests passed against the final production bundle |
| `npm audit --json` | No known dependency vulnerabilities reported |
| Desktop/mobile inspection | Reviewed 1440px desktop and 390px mobile screenshots; no mobile page overflow |
| Production health | `/api/health` returned `status: ok`, `mode: simulation` on port 3000 |

Coverage includes capital reconciliation, atomic allocation rejection, nonnegative balances, spending caps, pause/resume, proposal terminal-state handling, persistence across store recreation, malformed requests, cross-origin rejection, agent creation through the browser, approval/rejection through the browser, policy editing, and mobile navigation/dialogs. A separate 1,000-cycle simulation stress check preserved reconciliation and spending constraints.

Browser checks use an isolated temporary SQLite database, so their mutations do not affect the preview workspace. GitHub Actions is configured but has not been run remotely. Source publication does not deploy a running service; this sandbox has not been publicly deployed.

These checks establish sandbox behavior, not live financial correctness, independent security assurance, complete accessibility compliance, or real-world agent profitability. See [launch readiness](LAUNCH_READINESS.md).

The architecture refinement adds tested domain extraction, clock/ID injection and a standalone tier evaluator. Live grants, external integrations, full runtime replay and adapter conformance suites remain unimplemented.
