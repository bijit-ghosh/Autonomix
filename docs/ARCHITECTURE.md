# Runtime architecture

[Visual guide: three compact diagrams](diagrams/README.md).

Autonomix separates business decisions from provider integrations and from the authority to spend or act. Its target is an extensible runtime and benchmark for economically accountable agents; the currently shipped app is a local simulation. [The objective](OBJECTIVE.md) defines what self-sustaining means.

## Implementation status

| Layer | Present in this repository | Target, not yet implemented |
| --- | --- | --- |
| Console/API | React console, Express actions, simulated P&L and policy editing, in-process operator emergency stop | Authenticated tenants, streaming telemetry, out-of-band emergency stop |
| Domain | Provider-independent simulation rules; standalone autonomy evaluator | Durable SSA scheduler, normalized double-entry journal, production policy grants |
| Persistence | SQLite adapter, transactional JSON state snapshot | Immutable postings, outbox, migrations, tenant isolation and recovery |
| Ports | Documented integration contracts | Production SDK adapters and shared executable conformance suites |
| Autonomy | Pure evaluator with tests; current runtime stays simulation-only | Trusted evidence ingestion and enforcement of authenticated, expiring grants |
| Improvements | Fixed simulated uplift after operator review | Isolated candidate evaluation, canary rollout and rollback |

A directory or interface specification is not a working integration. The console's legacy `autonomy` field denotes a sandbox improvement level, not the T0–T3 permission system.

## Target control and execution planes

```mermaid
flowchart TB
  Operator[Operator / organization] --> Control[Control API: identity, roles, grants, freeze]
  Control --> Policies[Versioned policy and autonomy authority]
  Observe[Events, obligations and reconciled balances] --> Planner[SSA planner and model router]
  Planner --> Intent[Typed action intent + bounded quote]
  Intent --> Gate[Policy gate and truthfulness checks]
  Policies --> Gate
  Gate --> Reserve[Ledger reservation + durable intent/outbox]
  Reserve --> Dispatch[Execution dispatcher]
  Dispatch --> Ports[Model / treasury / commerce / sandbox ports]
  Ports --> Adapters[Provider adapters and isolated signer]
  Adapters --> External[External systems]
  External --> Reconcile[Receipts, usage, fulfillment and reconciliation]
  Reconcile --> Ledger[Double-entry ledger]
  Ledger --> Observe
  Reconcile --> Evidence[Audit evidence + benchmark metrics]
  Evidence --> Evaluate[Independent improvement and autonomy evaluation]
  Evaluate --> Control
```

The planner proposes actions; it does not possess signing keys or mutate permissions. A separate policy authority validates identity, scope, spend, destination, grant freshness and business commitments. Even a zero-cost message can create a liability, so every external effect needs policy authorization, not just paid tools.

## Current executable dependency direction

```mermaid
flowchart LR
  UI[src: React console] --> API[server/app.js]
  API --> Compat[server/store.js compatibility export]
  Compat --> SQLite[adapters/persistence/sqlite-store.js]
  SQLite --> Core[core/economy.js]
  SQLite --> DB[(SQLite snapshot)]
  Tests[Core tests] --> Autonomy[core/autonomy.js]
```

`server/index.js` composes the runtime. `server/economy.js` and `server/store.js` retain compatibility exports while domain and persistence implementations move to their own modules. The standalone autonomy evaluator is not connected to external tools or the proposal approval endpoint. Business rules must not import HTTP frameworks, storage clients, model SDKs or payment SDKs; clocks and ID generation are provided at the runtime boundary.

## Data ownership and authority

| Record | Owner | Mutation rules |
| --- | --- | --- |
| Agent manifest and version | Control plane | Reviewed, versioned changes; active version pinned per run |
| Journal and reservations | Ledger service | Balanced append-only postings; corrections use reversal entries |
| Capability grant | Policy authority | Issuer, scope, amount, expiry and evidence version; agents cannot expand it |
| Tool intent / receipt | Dispatcher and adapter | Stable idempotency key; persisted status; unknown outcomes reconciled |
| Candidate and evaluation | Improvement service | Immutable candidate identity; held-out evaluations isolated from candidate |
| Memory checkpoint | Runtime | Sensitive data encrypted/redacted; reference economic facts rather than rewriting them |
| Evidence root | Audit service | Hash-linked records plus independently retained checkpoints |

These are target responsibilities. Today one SQLite row holds the mutable sandbox state; it is neither a double-entry journal nor tamper-proof evidence.

## Action lifecycle and failure mechanics

1. A planner emits a typed intent with agent/version, purpose, counterparty, permission scope and maximum cost.
2. The gate verifies the current grant and commitments; the router selects only an allowed model/runtime whose bounded cost fits spendable cash.
3. A local transaction reserves maximum cost and records a durable execution intent. Reservation is not expense recognition.
4. The dispatcher rechecks freeze/grant state immediately before dispatch. Provider credentials stay outside agent memory.
5. Execution returns success, definitive rejection or unknown outcome. The same idempotency key is used for retries.
6. Reconciliation records actual usage, liabilities and settlement, then releases only demonstrably unused funds. A timeout cannot justify releasing all money or creating a new payment.
7. Independent metrics update evidence, detect insolvency or fraud, and may freeze/demote the agent. Promotion requires a separately authorized grant.

A database rollback cannot reverse an email, completed inference call or blockchain transfer. Delivery guarantees are at-least-once dispatch with deduplication/reconciliation where supported; do not claim universal exactly-once execution.

## Interfaces and deployment

See [ports](../ports/README.md) for normalized provider outcomes. Keep adapter-specific errors behind that contract. Read-only queries, cost-bearing model calls, commerce effects and treasury transfers require distinct permission scopes.

The initial composition remains one Node process with SQLite, plus Vite in development. Production evolution should separate workers, policy authority, ledger and signer by actual trust boundaries; deploying many services before those boundaries are validated adds operational risk without stronger guarantees. Workers must not have unrestricted network access that bypasses the gate.

## Replay, memory and evidence

Recorded replay injects a virtual clock, deterministic IDs and recorded tool outputs. It never resends external effects. A counterfactual run against a different model or prompt is a new evaluation with a new run ID, not the same historical run. Hash chains reveal changes relative to a trusted checkpoint; they do not prove the truth of customer claims or prevent an operator from rewriting an unanchored history.

Context compaction may summarize narrative memory, but must preserve references to obligations, receipts, policies and grants in authoritative stores. Compaction quality is evaluated on decision fidelity as well as token savings.

## Extension rules

A new adapter must implement a port and pass conformance checks for identity, quote bounds, cancellation, duplicate intent, unknown outcome and reconciliation. A new benchmark pack should supply manifests, shocks and scoring configuration without changing domain logic. These harnesses are planned; the current CI tests the shipped SQLite adapter and sandbox behaviors, plus the new core policy rules.

See the [architecture review](ARCHITECTURE_REVIEW.md) for the gap analysis against comparable systems.

Read [economic mechanics](ECONOMIC_MECHANICS.md), [progressive autonomy](PROGRESSIVE_AUTONOMY.md), [roadmap](ROADMAP.md), and [architecture decisions](adr/README.md) before implementing a live integration.
