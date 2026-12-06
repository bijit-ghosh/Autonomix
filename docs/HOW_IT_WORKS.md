# How Autonomix works

## Operator walkthrough

1. Start the app and open Overview. The initial workspace includes three seeded agents and simulated financial history.
2. Create an agent with a name, strategy, initial budget, and daily spending limit. The server rejects invalid inputs, duplicate names, unaffordable allocations, and allocations below the treasury reserve floor.
3. Run a simulation. Every active agent attempts one deterministic task. The engine checks cash, individual daily spend, workspace daily spend, and reserve coverage before recording an expense. It then credits simulated revenue.
4. Pause an agent to prevent its next execution. Resume restores eligibility; neither action bypasses spending policy.
5. Inspect Treasury to see ledger entries and edit reserve/daily caps. Counters reset at midnight UTC. Lowering a cap below spending already incurred blocks new spending; it does not reverse history.
6. Review an improvement proposal. Approval increments the associated agent version and enables a fixed 10% simulated revenue uplift. Rejection leaves behavior unchanged. Reviewed proposals cannot be approved again.
7. Inspect Activity for operations and policy blocks. Refreshing or restarting the server retains state in SQLite.

## Request and persistence flow

```mermaid
sequenceDiagram
  actor Operator
  participant UI as React console
  participant API as Express API
  participant Store as SQLite store
  participant Engine as Economic engine
  Operator->>UI: Run simulation
  UI->>API: POST /api/simulate
  API->>Store: dispatch(simulate)
  Store->>Store: BEGIN IMMEDIATE and read state
  Store->>Engine: mutate(state, action)
  Engine->>Engine: Check policies and record outcomes
  Engine-->>Store: New state or domain error
  alt Success
    Store->>Store: Write snapshot and COMMIT
    Store-->>UI: Updated state and summary
  else Rejected
    Store->>Store: ROLLBACK
    API-->>UI: Error response
  end
```

## Financial model

All amounts are integer USD cents. Treasury is unallocated capital. Agent balances are allocated capital, including their recorded profit or loss.

```text
total capital = treasury balance + sum(agent balances)
net P&L       = sum(revenue) - sum(costs)
total capital = initial capital + net P&L
```

An allocation moves capital internally without increasing total capital. Expenses must be affordable before simulated receipts arrive. The runway number uses capital above reserve divided by the configured daily spending ceiling; it is not a revenue forecast.

## Boundaries

There is no background autonomous scheduler: the operator triggers each cycle. Strategy labels do not invoke different models or external services. There are no private keys, blockchain transactions, model calls, customer messages, autonomous deployments, or code rewriting. Local records are mutable database state, not independently verifiable attestations. The API has no authentication; cross-origin rejection is a limited browser control, not an identity system.
