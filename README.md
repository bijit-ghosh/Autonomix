<div align="center">

# ⚡ Autonomix

**The economic control plane for accountable AI agents.**
Agents do paid work, pay their own costs and earn wider permissions only from measured evidence, with every cent in a double-entry ledger and every action in a signed audit trail.

[![CI](https://github.com/bijit-ghosh/autonomix/actions/workflows/ci.yml/badge.svg)](https://github.com/bijit-ghosh/autonomix/actions/workflows/ci.yml)
![Version](https://img.shields.io/badge/version-1.5.0-c9ef8a)
![Node](https://img.shields.io/badge/node-%E2%89%A524-339933?logo=node.js&logoColor=white)
![Tests](https://img.shields.io/badge/tests-151%20unit%2FAPI%20%2B%2017%20browser-2e5aa8)
![Coverage](https://img.shields.io/badge/line%20coverage-98.7%25-2e5aa8)
[![CodeQL](https://github.com/bijit-ghosh/autonomix/actions/workflows/codeql.yml/badge.svg)](https://github.com/bijit-ghosh/autonomix/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Quick start](#-quick-start) · [Features](#-what-it-does) · [Architecture](#-architecture) · [Docs](docs/README.md) · [API](docs/API.md) · [OpenAPI](docs/openapi.json) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md)

<img src="docs/images/console-overview.png" alt="Autonomix operator console: capital, profit, runway, open intents, alerts and a balanced ledger" width="900">

</div>

> [!IMPORTANT]
> **Simulated by default.** Out of the box, Autonomix moves no real money, calls no paid API and sends no real email. Each live connection (Claude API, payment provider, email, alert channel, signing key) stays off until a server setting turns it on, and the live writer also needs a workspace owner's permission. See [what is live and what is simulated](#-project-status).

## Contents

- [Why Autonomix](#-why-autonomix)
- [What it does](#-what-it-does)
- [Quick start](#-quick-start)
- [Architecture](#-architecture)
- [Project status](#-project-status)
- [Configuration](#-configuration)
- [Testing](#-testing)
- [Documentation](#-documentation)
- [Contributing](#-contributing) · [License](#-license)

## 💡 Why Autonomix

Giving an AI agent a budget is easy. Knowing what it spent, why, whether it earned it back, and when it should be stopped is not. Autonomix is built around four rules:

| Rule | How it is enforced |
| --- | --- |
| **Money is reserved before it can be spent** | Every paid call reserves its worst-case cost and records a durable intent *before* dispatch. Actual cost settles afterwards; the unused part is released. |
| **Unknown is not the same as failed** | A call whose answer never arrives becomes *unknown*. Its reservation stays held until a person reconciles it from provider evidence. Nothing is retried blindly. |
| **Autonomy is granted, never taken** | Agents start at T0. Owners sign one-tier, version-bound, expiring grants only when evidence passes. Agents cannot change their own policy, signer, evaluator or grants. |
| **History can be checked** | The journal and audit log are hash-chained and append-only. Daily checkpoints are signed with an Ed25519 key that never enters the database, and anyone can verify an export offline. |

## ✨ What it does

| Area | Highlights |
| --- | --- |
| **Ledger & money** | Double-entry journal with integer amounts, balanced per asset; reversals instead of edits; reserve floor; agent, workspace and tier caps; circuit breakers with hysteresis |
| **Research pilot** | One real paid workflow end to end: fixed-price quotes with a margin floor, customer prepayment held as a liability, worst-case reservation, report writing, nine automatic checks, priced human review, and a customer link to pay, read, accept or dispute |
| **Verified reports** | Optional paid add-on: a separate checker judges every cited claim against the passages quoted from its sources (+$20 / $50 / $100 per tier) |
| **Selling** | Public order page for quote requests, four report templates, weekly or monthly retainers, customer emails checked for truthfulness before sending, unit economics by template, tier and channel |
| **Autonomy** | T0 simulation → T1 micro-budget → T2 live commerce → T3 bounded delegation. Simulation evidence can reach T1 at most. Deterioration demotes automatically |
| **Improvement** | Proposals evaluated on held-out data, approval gate, canary rollout, automatic and manual rollback, shock benchmarks across six market scenarios |
| **Operations** | Alerts worked out from the workspace (and sent to a signed webhook), emergency stop, Prometheus metrics, JSON logs, health and readiness checks, backups, migrations, Docker and Render |
| **Access** | Organizations, owner / operator / auditor / viewer roles, API keys, two-factor sign-in with recovery codes, owner-led password and two-factor resets, password reset by email, a sign-in list where people end sessions they don't recognise, every identity change in the audit chain, rate limits, strict security headers |

<table>
<tr>
<td width="58%"><img src="docs/images/research-pilot.png" alt="Research pilot: jobs with Verified badges, order requests waiting for a quote, customer emails"></td>
<td width="42%"><img src="docs/images/order-page.png" alt="Public order page where a prospect picks a report type, depth and the Verified add-on"></td>
</tr>
<tr>
<td align="center"><sub>Research pilot: jobs, order requests, retainers and emails</sub></td>
<td align="center"><sub>Public order page: a prospect asks for a quote</sub></td>
</tr>
</table>

## 🚀 Quick start

**Requirements:** Node.js 24 or later (`.nvmrc` is included) and npm. Docker is optional.

```bash
git clone https://github.com/bijit-ghosh/autonomix.git
```

```bash
cd autonomix && npm ci
```

```bash
npm run dev
```

Open <http://localhost:3000>. The first visit creates the owner account and the workspace. Everything runs in simulation: try **Run cycle**, then the **Research pilot** page to quote, pay for and deliver a report.

<details>
<summary><b>Production build, Docker and Render</b></summary>

```bash
npm run build && npm start
```

Production mode serves the UI and API together on port 3000. With Docker:

```bash
docker compose up -d --build
```

A Render blueprint (`render.yaml`) is included. Finish first-run setup before you share the URL. See [deployment](docs/DEPLOYMENT.md) for HTTPS, proxies, backups, secrets and scaling.
</details>

## 🧭 Architecture

<p align="center"><img src="docs/diagrams/architecture.svg" alt="Autonomix system architecture: people reach an HTTP API in one Node.js process; the runtime records paid work through a pure domain core in SQLite; adapters reach outside services only when configured" width="900"></p>

One Node.js process and one SQLite file. **`core/`** is pure domain logic: no I/O, with the clock and IDs injected. **`adapters/`** hold every integration. **`server/`** composes them and exposes HTTP. Paid work follows reserve → dispatch → save result → record, each step its own transaction, so an adapter call never runs inside a database transaction.

**Interactive versions:** open [`docs/diagrams/architecture.html`](docs/diagrams/architecture.html) (system map, 7-step tour) and [`docs/diagrams/architecture-job.html`](docs/diagrams/architecture-job.html) (a paid job in 8 steps) in a browser. Step with the buttons or arrow keys, and hover a box for a note. Full write-up: [ARCHITECTURE.md](docs/ARCHITECTURE.md).

```text
src/        React 19 console, customer link and order page
server/     HTTP API (app.js), runtime and scheduler (runtime.js), composition (index.js)
core/       Pure domain: engine, ledger, policy, permissions, autonomy, research checks, alerts
adapters/   persistence (SQLite) · research (simulated / Claude) · notify (email, alerts) · identity (2FA, signer) · execution
e2e/        Playwright browser tests            docs/   Guides, reference, decisions and diagrams
```

## 📊 Project status

| | Status |
| --- | --- |
| Platform maturity | **9.8 / 10**: every capability above is implemented and tested ([assessment](docs/MATURITY.md)) |
| Live commercial readiness | **6 / 10**: needs a connected payment provider, live API runs, real customers and legal decisions ([gates](docs/LAUNCH_READINESS.md)) |

| Implemented and on by default | Implemented, off until you configure it | Proposed, not built |
| --- | --- | --- |
| Simulated economy, ledger, intents, autonomy grants, improvement lab, research pilot with simulated writer and payments, order page, alerts in the console, unsigned checkpoints | Claude writer and checker (`AUTONOMIX_RESEARCH_PROVIDER`), payment webhook, real email, alert webhook, checkpoint signing key | A specific payment provider, stored-card retainers, single sign-on, server database for scale-out, public timestamping ([roadmap](docs/ROADMAP.md)) |

## ⚙️ Configuration

All settings are environment variables; `.env.example` lists them with comments. The most important:

| Variable | Purpose | Default |
| --- | --- | --- |
| `PORT`, `AUTONOMIX_DB_PATH` | Port and SQLite file | `3000`, `data/autonomix.sqlite` |
| `AUTONOMIX_SECURE_COOKIES`, `AUTONOMIX_TRUST_PROXY` | Run behind HTTPS and a proxy | `false` |
| `AUTONOMIX_RESEARCH_PROVIDER`, `AUTONOMIX_RESEARCH_MODEL`, `AUTONOMIX_CHECKER_MODEL` | Live Claude writer and fact checker (real spend) | off |
| `AUTONOMIX_PAYMENT_WEBHOOK_SECRET` | Accept signed payment events | simulated payments |
| `AUTONOMIX_EMAIL_API_URL`, `_KEY`, `_FROM`, `AUTONOMIX_PUBLIC_URL` | Real customer email, and password reset by email for staff | simulated email; owners reset passwords |
| `AUTONOMIX_ALERT_WEBHOOK_URL`, `_SECRET` | Send alerts and checkpoints outside the server | console only |
| `AUTONOMIX_CHECKPOINT_KEY` | Ed25519 key from `npm run checkpoint:keygen` | unsigned checkpoints |

Keep keys and secrets in your host's secret manager, never in a file in the repository.

## 🧪 Testing

| Command | What it runs |
| --- | --- |
| `npm test` | 151 unit and API tests (`node:test`), covering ledger invariants, permissions, reconciliation, migrations, account recovery and tamper detection, plus a sweep of every route with every role and malformed input |
| `npm run coverage` | The same tests with a coverage floor (95% lines, 80% branches, 88% functions); CI runs this |
| `npm run lint` | ESLint, including the rule that keeps `core/` free of I/O, clock and randomness |
| `npm run build` | Production UI build (Vite) |
| `npm run test:e2e` | 17 Playwright browser tests on desktop and mobile (run `npx playwright install chromium` first) |
| `npm run check` | Lint, unit tests, build and browser tests |
| `npm run openapi` | Regenerates `docs/openapi.json` from the routes and `docs/API.md`; a test fails if it is stale |
| `npm run evidence:verify -- evidence.json key.pem` | Offline check of an exported audit bundle |

CI runs a dependency audit, lint, the tests with a coverage floor, the build, the browser suite and a container health check on every push and pull request. CodeQL scans the code for security problems, and Dependabot keeps dependencies current.

## 📚 Documentation

| Start here | Go deeper | Operate |
| --- | --- | --- |
| [Documentation index](docs/README.md) | [Architecture](docs/ARCHITECTURE.md) · [Interactive diagrams](docs/diagrams/README.md) | [Deployment](docs/DEPLOYMENT.md) |
| [How it works](docs/HOW_IT_WORKS.md) | [Economic mechanics](docs/ECONOMIC_MECHANICS.md) | [Alerts and checkpoints](docs/ALERTS_AND_CHECKPOINTS.md) |
| [Objective](docs/OBJECTIVE.md) | [Progressive autonomy](docs/PROGRESSIVE_AUTONOMY.md) | [Payments](docs/PAYMENTS.md) · [Customer email](docs/CUSTOMER_EMAIL.md) |
| [Glossary](docs/GLOSSARY.md) · [FAQ](docs/FAQ.md) | [Threat model](docs/THREAT_MODEL.md) · [Decisions](docs/adr/README.md) | [Troubleshooting](docs/TROUBLESHOOTING.md) |
| [Research pilot](docs/PILOT_RESEARCH_REPORTS.md) | [API reference](docs/API.md) | [Maturity](docs/MATURITY.md) · [Launch readiness](docs/LAUNCH_READINESS.md) |

## 🤝 Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) for the rules that keep money safe: integer amounts, balanced journals, reservation before any paid effect, and no live funds connected as a side effect of a change. Please follow the [code of conduct](CODE_OF_CONDUCT.md). For help, see [SUPPORT.md](SUPPORT.md).

**Security:** please report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), not in public issues.

## 📄 License

[MIT](LICENSE) © 2026 Bijit Ghosh. If you use Autonomix in research, see [CITATION.cff](CITATION.cff).

<details>
<summary><b>Financial semantics</b></summary>

Treasury is unallocated cash; agent balances are allocated cash. Moving money to an agent does not create revenue. Total capital is treasury plus agent balances plus reservations and escrow, and it reconciles to initial capital plus recorded revenue minus refunds and costs. The journal is double-entry and balances per asset; corrections post reversals.

A customer's payment is a liability (customer funds held) until they accept the report; only then is it revenue. A refund reverses it in full. The runway figure divides capital above the reserve floor by the daily spending cap; it is not a profit forecast. Simulated cycles use deterministic outcomes, and approved improvement proposals change bounded simulation parameters only. They never rewrite code, policy, the evaluator or grants.
</details>
