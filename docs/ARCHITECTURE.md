# Autonomix architecture

Autonomix starts as an economic-agent sandbox: a control console for simulated revenue, operating costs, treasury allocation, and human-reviewed improvements. It does not hold cryptocurrency, send payments, call a model, or execute autonomous commercial work.

## Components

- **React console:** displays agents, economic results, treasury activity, improvement proposals, and audit events. Changes go through the API rather than being local visual effects.
- **Node API:** owns the economic state and validates mutations. Monetary amounts use integer cents so solvency decisions do not depend on floating-point dollars.
- **Persistence:** Node’s built-in SQLite stores the complete sandbox state as one JSON document. Mutations run in `BEGIN IMMEDIATE` transactions; validation failures roll back. The default database is `data/autonomix.sqlite`, configurable with `AUTONOMIX_DB_PATH`. This is a single-application sandbox store, not a normalized, immutable financial ledger.
- **Simulation:** operator-triggered cycles deduct modeled compute costs before adding deterministic modeled service revenue. Agent and workspace daily caps reset at midnight UTC. Allocation transfers cash from the unallocated treasury to an agent without changing total portfolio value. Outcomes are demonstrations of controls, not evidence of actual revenue or model capability.
- **Improvement review:** seeded proposals can be approved or rejected once. Approval increments the agent version and applies a fixed 10% modeled revenue uplift per version. No generated code or prompts are executed. This is a controlled improvement workflow, not an unrestricted recursive self-modification engine.

## Control boundaries

The server is the authority for spending decisions. Client-side form validation improves usability but is not a security boundary. Pausing, spending limits, reserve requirements, and proposal approval must be checked when an action is executed, not merely when it is requested.

An agent's simulated allocation is not legal ownership of an asset. No private keys or live funds belong in this sandbox. A production asset system needs an explicit owner, custody model, transaction policy, signer isolation, and recoverability.

Audit events explain sandbox actions. They are operational history; they are not yet independently verifiable attestations or a tamper-evident financial audit trail.

## Production direction

Split execution from policy enforcement. Workers should submit typed intents to a policy service; only approved intents should reach constrained connectors or a signer. A transactional ledger should atomically reserve funds, authorize expenses, settle outcomes, and release unused commitments. External calls need idempotency keys and reconciliation because timeouts do not establish whether a payment or job succeeded.

Every deployed agent version should identify its code, prompt, model, tools, evaluation results, and approved permissions. Candidate improvements should run in an isolated environment against held-out evaluations, economic budgets, and communication policies. Promotion requires explicit criteria, staged rollout, and a tested rollback path. A candidate must never modify its own authorization or evaluation rules.

See [launch readiness](LAUNCH_READINESS.md) for the release gates.

## Current implementation map

```mermaid
flowchart TD
  Browser[React console: src/App.jsx] -->|JSON requests| API[Express routes: server/app.js]
  API --> Store[SQLite transaction: server/store.js]
  Store --> Engine[Pure state transitions: server/economy.js]
  Engine --> Policy[Cash, reserve and daily spending checks]
  Engine --> Results[Ledger, events, proposals and agent state]
  Results --> Store
  Store --> DB[(SQLite state snapshot)]
  Store -->|Computed summaries| API
  API --> Browser
```

Development runs Vite on port 3000 and proxies `/api` to the Node server on 3001. Production packaging serves `dist/` and the API from the same Node process, default port 3000. `server/index.js` owns lifecycle and closes the database on termination. Browser tests start a separate production server on 3100 with a temporary database.

SQLite serializes state mutations with `BEGIN IMMEDIATE`. The engine clones the prior state, applies a validated action, and returns a replacement snapshot. Failed mutations roll back. This provides atomic local state updates but not an immutable double-entry ledger, multi-tenant authorization, or external payment reconciliation.
