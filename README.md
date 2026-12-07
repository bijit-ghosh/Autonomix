<h1 align="center"><img src="docs/assets/hero.svg" alt="Autonomix: an economic control plane for self-sustaining agents. Animation: a spend request passes plan, quote, authorize, reserve, execute and reconcile, while an over-cap request is stopped at the authorize gate. Autonomy tiers T0 to T3 are earned with evidence and an external grant." width="100%"></h1>

<p align="center">
  <a href="https://github.com/bijit-ghosh/Autonomix/actions/workflows/ci.yml"><img src="https://github.com/bijit-ghosh/Autonomix/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <img src="https://img.shields.io/badge/mode-simulation%20only-bf4520" alt="Mode: simulation only">
  <img src="https://img.shields.io/badge/node-%E2%89%A524-2e7d4f" alt="Node 24 or newer">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4f5d75" alt="MIT license"></a>
</p>

<p align="center"><a href="#run">Run it</a> · <a href="docs/diagrams/README.md">Architecture</a> · <a href="docs/ARCHITECTURE_REVIEW.md">Gap analysis</a> · <a href="docs/ROADMAP.md">Roadmap</a> · <a href="SECURITY.md">Security</a></p>

An economic control plane for self-sustaining agents. This first release is a **local simulation sandbox**: it demonstrates treasury accounting, constrained agent operation, and human-reviewed improvement proposals. It does not trade, custody funds, execute model-generated code, or claim autonomous profitability.

## Objective and progression

Autonomix is being designed as a runtime and benchmark for economically accountable agents: deliver useful work, collect settled revenue, pay full operating costs, preserve reserves, and earn narrowly scoped permissions through measured evidence.

The target loop is **observe → plan → quote → authorize/reserve → execute → verify/settle → reconcile → evaluate**. A separate improvement loop evaluates candidate versions before rollout. Permission promotion requires an external grant; an agent cannot promote itself.

The intended tiers are **T0 simulation → T1 micro-budget → T2 live commerce → T3 bounded subagent delegation**. Each transition requires sufficient fresh evidence and authorization; deterioration restricts or freezes activity. The shipped console remains T0. A standalone tested evaluator now models eligibility, promotion, demotion and freeze, but is not wired to live execution.

## Visual guide

Start with [three architecture diagrams](docs/diagrams/README.md): runtime today, target economic cycle, and earned autonomy.

## Documentation

- [Overall objective and success criteria](docs/OBJECTIVE.md)
- [Progressive autonomy and permission gates](docs/PROGRESSIVE_AUTONOMY.md)
- [Economic operating mechanics](docs/ECONOMIC_MECHANICS.md)
- [Benchmark and shock-testing design](docs/BENCHMARKS.md)
- [Architecture decisions](docs/adr/README.md)
- [Architecture and trust boundaries](docs/ARCHITECTURE.md)
- [Architecture review and gap analysis](docs/ARCHITECTURE_REVIEW.md)
- [Security policy](SECURITY.md) and [changelog](CHANGELOG.md)
- [Four product quadrants](docs/PRODUCT_QUADRANTS.md)
- [How it works](docs/HOW_IT_WORKS.md)
- [Repository structure](docs/REPOSITORY_STRUCTURE.md)
- [API reference](docs/API.md)
- [Ten-capability implementation plan](docs/CAPABILITY_PLAN.md)
- [Roadmap](docs/ROADMAP.md)
- [Launch readiness](docs/LAUNCH_READINESS.md)
- [Validation results](docs/VALIDATION.md)
- [Contributing](CONTRIBUTING.md)

## Run

Requires Node.js 24+ and npm.

```sh
npm ci
npm run dev
```

Open http://localhost:3000. The development web server proxies API calls to port 3001.

```sh
npm test
npm run build
npm start
```

Production mode serves the built UI and API together on port 3000. This is a packaging mode, not a statement of production readiness. Do not expose this unauthenticated sandbox to untrusted users.

## Configuration and validation

`HOST` sets the bind address (default `127.0.0.1`; the sandbox has no authentication). `PORT` overrides the server port. `AUTONOMIX_DB_PATH` overrides the SQLite database path (default `data/autonomix.sqlite`). Back up that file with the application stopped; removing it resets the local simulation. Daily spending counters reset at midnight UTC.

Browser checks use a separate temporary database and port 3100:

```sh
npx playwright install chromium
npm run build
npm run test:e2e
```

The runner uses `/usr/bin/chromium` when present, otherwise Playwright's installed Chromium. Set `CHROMIUM_PATH` to override it. GitHub Actions runs the unit/API suite, build, and browser checks on pushes and pull requests.

## Product scope

- Fleet overview and individual agent controls
- Treasury and revenue/expense ledger, using integer cents
- Budget, daily spending, and reserve controls
- Deterministic simulated workloads
- Approval-gated improvement proposals and activity history
- Persistent local economic state

The simulation is an inspectable foundation for integrating real revenue-producing workloads and external execution systems. It is not recursive self-improvement: approving a proposal changes only the bounded simulation behavior implemented by the engine.

See [architecture](docs/ARCHITECTURE.md) and [launch readiness](docs/LAUNCH_READINESS.md) for the implementation and remaining production requirements.

## License

See [LICENSE](LICENSE).

## Financial semantics

Treasury is unallocated cash; agent balances are allocated cash. Moving money to an agent does not create revenue. Total liquid capital equals treasury plus agent balances, and reconciles to initial capital plus recorded revenue minus costs. The activity and ledger views are local operational records, not cryptographic attestations or a double-entry accounting system.

The cap-based runway estimate divides capital above the reserve floor by the configured daily spending ceiling. It is not a forecast of profitability. Each simulation cycle uses deterministic demonstration outcomes; approved proposals apply a fixed 10% revenue uplift and do not rewrite code or grant external permissions.
