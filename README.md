# Autonomix

An economic control plane for self-sustaining agents. **Version 1.0** is a production-grade *simulation* platform: a double-entry ledger, a durable reserve-before-dispatch execution protocol, earned and revocable autonomy grants, evaluated improvements with canary rollback, circuit breakers, multi-tenant access control and a tamper-evident audit trail. It does not connect live funds, trade, custody assets or send external messages.

## Objective and progression

Autonomix is being designed as a runtime and benchmark for economically accountable agents: deliver useful work, collect settled revenue, pay full operating costs, preserve reserves, and earn narrowly scoped permissions through measured evidence.

The target loop is **observe → plan → quote → authorize/reserve → execute → verify/settle → reconcile → evaluate**. A separate improvement loop evaluates candidate versions before rollout. Permission promotion requires an external grant; an agent cannot promote itself.

The intended tiers are **T0 simulation → T1 micro-budget → T2 live commerce → T3 bounded subagent delegation**. Each transition requires sufficient fresh evidence and authorization; deterioration restricts or freezes activity. In 1.0 the evaluator is wired to the control plane: owners sign one-tier, version-bound, expiring grants only when evidence passes; agents are demoted automatically when it fails. Simulation evidence can earn at most T1 — T2 and above require live settled evidence by design.

## Visual guide

Start with [three architecture diagrams](docs/diagrams/README.md): runtime today, target economic cycle, and earned autonomy.

## Documentation

- [Overall objective and success criteria](docs/OBJECTIVE.md)
- [Progressive autonomy and permission gates](docs/PROGRESSIVE_AUTONOMY.md)
- [Economic operating mechanics](docs/ECONOMIC_MECHANICS.md)
- [Benchmark and shock-testing design](docs/BENCHMARKS.md)
- [Architecture decisions](docs/adr/README.md)
- [Architecture and trust boundaries](docs/ARCHITECTURE.md)
- [Four product quadrants](docs/PRODUCT_QUADRANTS.md)
- [How it works](docs/HOW_IT_WORKS.md)
- [Repository structure](docs/REPOSITORY_STRUCTURE.md)
- [API reference](docs/API.md)
- [Research-report pilot](docs/PILOT_RESEARCH_REPORTS.md)
- [Payments](docs/PAYMENTS.md)
- [Alerts and signed checkpoints](docs/ALERTS_AND_CHECKPOINTS.md)
- [Ten-capability implementation plan](docs/CAPABILITY_PLAN.md)
- [Roadmap](docs/ROADMAP.md)
- [Launch readiness](docs/LAUNCH_READINESS.md)
- [Validation results](docs/VALIDATION.md)
- [Deployment](docs/DEPLOYMENT.md)
- [Maturity assessment](docs/MATURITY.md)
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)

## Run

Requires Node.js 24+ and npm.

```sh
npm ci
npm run dev
```

Open http://localhost:3000. The first visit creates the owner account and workspace. The development web server proxies API calls to port 3001.

```sh
npm test
npm run build
npm start
```

Production mode serves the built UI and API together on port 3000. For containers use `docker compose up -d --build`; see [deployment](docs/DEPLOYMENT.md). Complete first-run setup before exposing the URL.

## Configuration and validation

`PORT` overrides the server port. `AUTONOMIX_DB_PATH` overrides the SQLite database path (default `data/autonomix.sqlite`). See `.env.example` for cookies, proxy trust, signup, metrics token, autopilot and rate limits. Owners can download a consistent backup from the Audit page. Daily spending counters reset at each simulated day.

Browser checks use a separate temporary database and port 3100:

```sh
npx playwright install chromium
npm run build
npm run test:e2e
```

The runner uses `/usr/bin/chromium` when present, otherwise Playwright's installed Chromium. Set `CHROMIUM_PATH` to override it. GitHub Actions runs the unit/API suite, build, and browser checks on pushes and pull requests.

## Product scope (implemented)

- **Earn:** agent fleet, six market scenarios, intent cycles, autopilot scheduler, escrowed subcontracts
- **Research pilot (v1.2):** one paid workflow end to end: quote with a margin guard, customer prepayment held as a liability, worst-case reservation, report production, nine automatic checks including source provenance and quoted support, human review priced per tier, and a customer link where the customer pays, reads, accepts or disputes. Payments are simulated until a provider is connected through the signed webhook ([payments](docs/PAYMENTS.md)); a live Claude writer is off until the server operator and the workspace owner both enable it ([details](docs/PILOT_RESEARCH_REPORTS.md))
- **Grow (v1.3):** job templates (research report, competitor watch, market scan, vendor comparison), weekly or monthly retainers that issue one quoted job per period, automatic customer emails checked for truthfulness before sending (simulated unless a real email service is configured, [details](docs/CUSTOMER_EMAIL.md)), and unit economics by template, tier and channel
- **Trust (v1.4):** *Verified* reports, where a separate checker pass checks every cited claim against its quoted sources for a per-tier surcharge; a public order page where prospects ask for quotes that an operator reviews; alerts computed from the workspace and optionally sent to a signed webhook; daily Ed25519-signed audit checkpoints and an offline checker for evidence exports ([details](docs/ALERTS_AND_CHECKPOINTS.md))
- **Two-factor sign-in (v1.2):** authenticator-app codes for any user; the go-live checklist expects every owner to use it
- **Sustain:** double-entry journal, reservations, reserve floor, agent/workspace/tier caps, circuit breakers, reconciliation of unknown outcomes
- **Improve:** analytics- and operator-generated proposals, held-out evaluation, canary deployment, automatic and manual rollback, benchmark lab
- **Verify:** owner/operator/auditor/viewer roles, API keys, organization isolation, emergency stop, hash-chained audit, evidence exports, Prometheus metrics

Approving a proposal changes bounded simulation parameters (price, compute route, quality); it is not recursive self-improvement and never changes policy, evaluator or grants.

See [architecture](docs/ARCHITECTURE.md) and [launch readiness](docs/LAUNCH_READINESS.md) for the implementation and remaining production requirements.

## License

See [LICENSE](LICENSE).

## Financial semantics

Treasury is unallocated cash; agent balances are allocated cash. Moving money to an agent does not create revenue. Total liquid capital equals treasury plus agent balances, and reconciles to initial capital plus recorded revenue minus costs. The activity and ledger views are local operational records, not cryptographic attestations or a double-entry accounting system.

The cap-based runway estimate divides capital above the reserve floor by the configured daily spending ceiling. It is not a forecast of profitability. Each simulation cycle uses deterministic demonstration outcomes; approved proposals apply a fixed 10% revenue uplift and do not rewrite code or grant external permissions.
