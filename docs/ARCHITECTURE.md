# Runtime architecture

[Visual guide: three compact diagrams](diagrams/README.md).

Autonomix separates business decisions from provider integrations and from the authority to spend or act. Its target is an extensible runtime and benchmark for economically accountable agents; the currently shipped app is a local simulation. [The objective](OBJECTIVE.md) defines what self-sustaining means.

## Implementation status

| Layer | Implemented in 1.0 | Target, not yet implemented |
| --- | --- | --- |
| Console/API | Authenticated React console and API, roles, API keys, organizations, rate limits, CSP, emergency stop, metrics | SSO/MFA, streaming telemetry |
| Domain | `core/engine.js`: journal postings, durable intents, breakers, grants, canaries, escrow; pure evaluator and market model | Truthfulness gate for outbound claims |
| Persistence | Migrated SQLite schema: users, sessions, keys, per-org snapshots, append-only hash-chained journal and audit; v1.4 signed checkpoints and alert log | Server database for horizontal scale; a public timestamping service |
| Execution | Async runtime with reserve → dispatch → adapter → record transactions, timeouts to unknown, crash recovery, autopilot | Live provider adapters |
| Ports | Simulated market adapter plus executable conformance checks (`adapters/execution/conformance.js`) | Production SDK adapters |
| Autonomy | Evaluator wired to owner-signed, version-bound, expiring grants with automatic demotion; T2+ requires live evidence | Live evidence ingestion |
| Improvements | Held-out evaluation, canary, automatic and manual rollback | Isolated real code/prompt candidates |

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
  API --> Runtime[server/runtime.js]
  API --> Store[adapters/persistence/sqlite-store.js]
  Runtime --> Store
  Runtime --> Adapter[adapters/execution/sim-market.js]
  Store --> Engine[core/engine.js]
  Engine --> Ledger[core/ledger.js]
  Engine --> Market[core/market.js]
  Engine --> Eval[core/evaluation.js]
  Engine --> Autonomy[core/autonomy.js]
  Engine --> Perms[core/permissions.js]
  Store --> DB[(SQLite: journal, audit, workspaces, identities)]
```

`server/index.js` composes the runtime. `core/` imports nothing outside `core/`; clocks and IDs are injected. The runtime wraps the reservation, dispatch and outcome recording in separate transactions so the adapter call happens outside any database transaction. `server/economy.js`, `server/store.js` and `core/economy.js` remain compatibility exports.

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

In 1.0 the journal and audit records are append-only rows (enforced by triggers) with hash chains; the per-organization snapshot is a cache that verification rebuilds from the journal. Grants are issued by owners in the control plane; candidates are evaluated by `core/evaluation.js`, which agents cannot modify. Hash chains detect modification relative to a trusted head; since v1.4, daily checkpoints signed with a key held outside the database (and optionally posted to an outside webhook) detect wholesale rewrites; see [alerts and checkpoints](ALERTS_AND_CHECKPOINTS.md).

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

A new adapter must implement a port and pass conformance checks for identity, quote bounds, cancellation, duplicate intent, unknown outcome and reconciliation. A new benchmark pack should supply manifests, shocks and scoring configuration without changing domain logic. The adapter conformance check and shock benchmark are implemented; CI runs unit, API, browser and container checks.

Read [economic mechanics](ECONOMIC_MECHANICS.md), [progressive autonomy](PROGRESSIVE_AUTONOMY.md), [roadmap](ROADMAP.md), and [architecture decisions](adr/README.md) before implementing a live integration.
