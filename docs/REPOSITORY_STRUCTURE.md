# Repository structure

```text
Autonomix/
├── src/                          React 19 UI
│   ├── main.jsx                  Entry: console, customer link (/portal) or order page (/order)
│   ├── App.jsx                   Auth gate: first-run setup, sign-in (with 2FA), signup
│   ├── Workspace.jsx             Shell, navigation, global actions and modals
│   ├── views.jsx                 Overview, Agents, Operations, Treasury, Lab, Autonomy, Benchmarks, Audit, Settings
│   ├── pilot.jsx                 Research pilot: jobs, order requests, retainers, emails, unit economics
│   ├── portal.jsx / order.jsx    Customer link and public order page
│   ├── ui.jsx / api.js           Shared components, API client and formatters
│   └── styles.css                Responsive visual system
├── core/                         Pure domain (no I/O; clock and IDs injected)
│   ├── engine.js                 Journal postings, intents, breakers, grants, canaries, escrow, pilot, retainers
│   ├── ledger.js                 Double-entry primitives and canonical hashing input
│   ├── research.js               Quotes, margin floor, report checks, Verified claim check
│   ├── notify.js                 Customer emails built from job facts, truthfulness check
│   ├── alerts.js                 Alerts worked out from workspace state
│   ├── market.js / evaluation.js Simulated market, breakers, held-out evaluation, shock benchmark
│   ├── autonomy.js               Pure tier evaluator
│   ├── permissions.js            Role and actor authorization matrix
│   └── cycle.js / economy.js     Synchronous orchestration and compatibility facade
├── adapters/
│   ├── persistence/              SQLite store: identities, sessions, keys, workspaces, chains, checkpoints, migrations v1–v4
│   ├── research/                 Simulated writer and Claude writer + fact checker
│   ├── notify/                   Simulated and HTTPS mailers, signed alert webhook
│   ├── identity/                 Authenticator codes (TOTP), Ed25519 checkpoint signer
│   └── execution/                Simulated market adapter and conformance checks
├── server/
│   ├── index.js                  Composition, configuration, logging, scheduler
│   ├── app.js                    HTTP routes, auth, roles, security headers, webhooks, metrics, exports
│   ├── runtime.js                Intent runtime, reconciliation, recovery, autopilot, alerts, checkpoints
│   ├── checkpoint-verify.js      Offline evidence verifier
│   └── *.test.js                 API, persistence, pilot, trust, identity, evidence, OpenAPI and compatibility tests
├── scripts/                      checkpoint-keygen, verify-evidence, build-openapi
├── e2e/product.spec.js           Browser workflows (desktop and mobile)
├── docs/                         Guides, reference, ADRs, diagrams (docs/README.md is the index)
├── .github/                      CI, CodeQL, issue and PR templates, Dependabot
├── eslint.config.js              Lint rules, including the core/ purity rule
├── Dockerfile, docker-compose.yml, render.yaml   Deployment
└── AGENTS.md                     Contributor boundaries and economic invariants
```

`data/` (runtime SQLite), `dist/` (built UI), `node_modules/`, environment secrets, and test artifacts are ignored by Git. The application does not automatically load `.env`; export variables before starting Node.

## Development boundaries

Keep financial decisions in `core/engine.js`, not in UI components or routes. Route handlers translate requests; the store wraps changes in a transaction. Test rejection paths as well as successful operations. Add meaningful economic invariants for new financial behavior and browser coverage for new operator workflows.

Horizontal scaling requires moving persistence to a server database; the store interface (`dispatch`, `journal`, `audit`, `verify`) is the seam for that migration.
