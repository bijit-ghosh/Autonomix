# Repository structure

```text
Autonomix/
├── src/
│   ├── main.jsx              React entry point
│   ├── App.jsx               Console views, forms and API interactions
│   └── styles.css            Responsive visual system
├── core/                     Provider-independent economy and autonomy evaluator
├── ports/                    Target integration contract documentation
├── adapters/persistence/     Executable SQLite adapter
├── policies/                 Versioned-policy design and current limits
├── benchmarks/               Scenario-pack design (runner not yet built)
├── AGENTS.md                 Contributor boundaries and economic invariants
├── .agent/                   Agent orientation
├── server/
│   ├── index.js              Server lifecycle, environment configuration
│   ├── app.js                HTTP routes, input handling and static serving
│   ├── economy.js            Compatibility exports for core/economy.js
│   ├── store.js              Compatibility export for the SQLite adapter
│   ├── economy.test.js       Financial invariants and persistence tests
│   └── app.test.js           HTTP contract and rejection tests
├── e2e/product.spec.js        Browser workflows and API integration checks
├── docs/                     Architecture, workflows, API, roadmap and readiness
├── .github/workflows/ci.yml   Build and automated validation
├── .env.example              Optional server configuration reference
├── index.html                Browser document
├── package.json              Dependencies and commands
├── package-lock.json         Reproducible dependency resolution
├── playwright.config.js      Isolated browser-test server and database
└── vite.config.js            Frontend build and development API proxy
```

`data/` (runtime SQLite), `dist/` (built UI), `node_modules/`, environment secrets, and test artifacts are ignored by Git. The application does not automatically load `.env`; export variables before starting Node.

## Development boundaries

Keep financial decisions in `core/economy.js`, not in UI components. Route handlers translate requests; the store wraps changes in a transaction. Test rejection paths as well as successful operations. Add meaningful economic invariants for new financial behavior and browser coverage for new operator workflows.

The current UI lives in a single component module. Split it into feature modules as new workflows justify the separation. Production storage should move from the single state snapshot to normalized, migrated records and an immutable accounting ledger before multi-tenant or live-money operation.
