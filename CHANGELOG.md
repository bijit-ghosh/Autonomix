# Changelog

## Unreleased

### Added
- Downturn simulation scenario: revenue cut to 20 percent, expenses doubled; three consecutive loss-making cycles pause an agent and lower its autonomy label.
- Operator emergency stop (`POST /api/freeze`, `POST /api/unfreeze`) with console control.
- Security headers and `Cache-Control: no-store` on API responses.
- `SECURITY.md`, issue and pull request templates, Dependabot configuration, `npm audit` in CI.
- Architecture review, gap analysis and status diagram.
- Animated README hero (dark-mode aware, honors reduced motion) and status badges.

### Changed
- The server binds to `127.0.0.1` by default; set `HOST` to change it.
- The Vite dev proxy now forwards the original Host, so writes work under `npm run dev`.

### Fixed
- `evaluateAutonomy(null)` threw a TypeError; it now returns a freeze decision.

## 0.1.0
- Local simulation sandbox: console, deterministic economy, spend caps, SQLite persistence, operator-reviewed improvements, standalone autonomy evaluator.
