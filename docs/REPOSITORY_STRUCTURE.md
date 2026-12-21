# Repository structure

```text
Autonomix/
├── src/
│   ├── main.jsx              React entry point
│   ├── App.jsx               Auth gate: first-run setup, sign-in, signup
│   ├── Workspace.jsx         Shell, navigation, global actions and modals
│   ├── views.jsx             Overview, Agents, Operations, Treasury, Lab, Autonomy, Benchmarks, Audit, Settings
│   ├── ui.jsx / api.js       Shared components, form modal, API client and formatters
│   └── styles.css            Responsive visual system
├── core/                     Provider-independent domain (no I/O)
│   ├── engine.js             Workspace engine: journal postings, intents, breakers, grants, canaries, escrow
│   ├── ledger.js             Double-entry primitives and canonical hashing input
│   ├── market.js             Deterministic simulated market and breaker state machine
│   ├── evaluation.js         Held-out candidate evaluation and shock benchmark
│   ├── autonomy.js           Pure tier evaluator
│   ├── permissions.js        Role/actor authorization matrix
│   ├── cycle.js              Synchronous cycle orchestration (tests, benchmarks)
│   └── economy.js            Compatibility facade
├── adapters/
│   ├── persistence/sqlite-store.js  Identities, sessions, keys, workspaces, hash-chained journal/audit, migrations
│   └── execution/            Simulated market adapter and conformance checks
├── server/
│   ├── index.js              Process lifecycle, configuration, logging, scheduler
│   ├── app.js                HTTP routes, auth, roles, security headers, metrics, exports
│   ├── runtime.js            Async intent runtime, reconciliation, recovery, autopilot
│   └── *.test.js             API, persistence and compatibility tests
├── e2e/product.spec.js       Browser workflows (desktop and mobile)
├── docs/                     Architecture, mechanics, API, deployment, maturity, readiness
├── Dockerfile, docker-compose.yml, render.yaml   Deployment
├── .github/workflows/ci.yml  Tests, audit, build, browser tests, container check
└── AGENTS.md                 Contributor boundaries and economic invariants
```

`data/` (runtime SQLite), `dist/` (built UI), `node_modules/`, environment secrets, and test artifacts are ignored by Git. The application does not automatically load `.env`; export variables before starting Node.

## Development boundaries

Keep financial decisions in `core/engine.js`, not in UI components or routes. Route handlers translate requests; the store wraps changes in a transaction. Test rejection paths as well as successful operations. Add meaningful economic invariants for new financial behavior and browser coverage for new operator workflows.

Horizontal scaling requires moving persistence to a server database; the store interface (`dispatch`, `journal`, `audit`, `verify`) is the seam for that migration.
