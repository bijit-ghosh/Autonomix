# Runtime architecture

<p align="center"><img src="diagrams/architecture.svg" alt="Autonomix 1.4 system map: people, one Node.js process with a pure domain core and SQLite store, and outside services that stay off until configured" width="900"></p>

**Interactive:** open [the system map](diagrams/architecture.html) (a 7-step tour with a component reference table) and [a paid job, step by step](diagrams/architecture-job.html) (an 8-step sequence with failure handling) in a browser. Use the buttons or the arrow keys, and hover a box for a note. GitHub shows HTML as source, so download or clone the repository to step through them. More views are in the [diagram guide](diagrams/README.md).

Autonomix separates business decisions from provider integrations and from the authority to spend or act. One paid workflow (the research pilot) runs end to end, simulated by default and live with a server setting plus an owner's permission. [The objective](OBJECTIVE.md) defines what self-sustaining means.

## Implementation status (1.4)

| Layer | Implemented | Target, not yet implemented |
| --- | --- | --- |
| Console/API | React console and API: organizations, roles, API keys, two-factor sign-in with recovery codes, owner-led resets, session management, identity changes in the audit chain, rate limits, CSP, emergency stop, metrics, alerts; customer link and public order page | Single sign-on, streaming telemetry |
| Domain | `core/engine.js`: journal postings, durable intents, breakers, grants, canaries, escrow; `core/research.js`: quotes, margin floor, nine automatic checks, the Verified claim check; truthfulness check on customer emails; `core/alerts.js` | Truthfulness checks for outbound channels beyond email |
| Persistence | Migrated SQLite schema (v1–v5): users, sessions with device details, keys, recovery codes (hashed), per-org snapshots, append-only hash-chained journal and audit, signed checkpoints, alert delivery log | Server database for horizontal scale; a public timestamping service |
| Execution | Async runtime: reserve → dispatch → save result → record in separate transactions, timeouts to unknown, crash recovery, autopilot, retainers, alert and checkpoint schedule | Workers in separate processes |
| Adapters | Simulated and Claude research writers; simulated and HTTPS mailers; HMAC alert webhook; Ed25519 checkpoint signer; authenticator codes; simulated market with conformance checks | A specific payment provider SDK; an isolated hardware signer |
| Autonomy | Evaluator wired to owner-signed, version-bound, expiring grants with automatic demotion; T2+ requires live evidence | Live evidence ingestion for T2/T3 |
| Improvements | Held-out evaluation, canary, automatic and manual rollback | Isolated real code or prompt candidates |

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
  Index[server/index.js: composition] --> API[server/app.js]
  Index --> Runtime[server/runtime.js]
  Index -. injects .-> Ports[adapters: research writers · notify · checkpoint signer · sim market]
  UI[src: console, customer link, order page] --> API
  API --> Runtime
  API --> Store[adapters/persistence/sqlite-store.js]
  Runtime --> Store
  Runtime --> Ports
  Store --> TOTP[adapters/identity/totp.js]
  Store --> Engine[core/engine.js]
  Engine --> Ledger[core/ledger.js]
  Engine --> Research[core/research.js]
  Engine --> Notify[core/notify.js]
  Engine --> Alerts[core/alerts.js]
  Engine --> Eval[core/evaluation.js · market.js]
  Engine --> Autonomy[core/autonomy.js]
  Engine --> Perms[core/permissions.js]
  Store --> DB[(SQLite: journal, audit, checkpoints, workspaces, identities)]
  Verify[server/checkpoint-verify.js] --> Ledger
```

Arrows point from caller to callee. Nothing in `core/` points outward.

`server/index.js` composes the runtime. `core/` imports nothing outside `core/`; clocks and IDs are injected. ESLint enforces this in CI (`eslint.config.js`). The runtime wraps the reservation, dispatch and outcome recording in separate transactions so the adapter call happens outside any database transaction. `server/economy.js`, `server/store.js` and `core/economy.js` remain compatibility exports.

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

The journal and audit records are append-only rows (enforced by triggers) with hash chains; the per-organization snapshot is a cache that verification rebuilds from the journal. Grants are issued by owners in the control plane; candidates are evaluated by `core/evaluation.js`, which agents cannot modify. Hash chains detect modification relative to a trusted head; since v1.4, daily checkpoints signed with a key held outside the database (and optionally posted to an outside webhook) detect wholesale rewrites; see [alerts and checkpoints](ALERTS_AND_CHECKPOINTS.md).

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
