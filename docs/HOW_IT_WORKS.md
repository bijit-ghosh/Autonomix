# How Autonomix works

## Operator walkthrough

1. **Set up.** The first visit creates the owner account and an organization workspace with three seeded agents. Owners invite operators, auditors and viewers in Settings, and create API keys for integrations.
2. **Create an agent** with a strategy, budget and daily limit. The allocation is a journal transfer from treasury; the reserve floor applies. New agents start at Tier 0.
3. **Run cycles** (Operations, or the header buttons). For each active agent the engine quotes a bounded worst-case cost, checks tier cap, agent cash, agent and workspace daily limits and the reserve floor, then **reserves** that amount. The runtime re-checks freeze, pause, breaker, version and grant state immediately before dispatch, calls the execution adapter outside any database transaction, and records the outcome: actual usage is expensed, unused reservation released, revenue and refunds posted.
4. **Unknown outcomes** (provider timeout, crash mid-dispatch) stay reserved. Reconciliation looks them up; above the exposure limit the agent's breaker freezes.
5. **Circuit breakers** move each agent between normal, conserve (cheaper routing), restricted (no new work, cool-down) and frozen, with hysteresis. Three consecutive losses pause the agent and lower its tier.
6. **Improve.** Proposals come from operators or trailing analytics. Evaluate runs the candidate against the baseline on held-out seeds under four market conditions. Only passing candidates can be approved; approval deploys a 6-cycle canary that rolls back automatically on regression.
7. **Earn autonomy.** The Autonomy page shows evidence and the evaluator's decision. When an agent is eligible, an owner signs a grant for exactly the next tier. Grants expire, can be revoked and are revoked when behavior changes.
8. **Verify.** Treasury shows the chart of accounts and trial balance; Audit recomputes the hash chains and rebuilds balances from the journal, and exports evidence. The emergency stop freezes the workspace; only an owner can release it, with a recorded reason.

## Cycle sequence

```mermaid
sequenceDiagram
  participant API as API / scheduler
  participant Store as SQLite store (tx)
  participant Engine as core/engine
  participant Adapter as Execution adapter
  API->>Store: plan (tx): quote, check caps, reserve worst case
  loop each intent
    API->>Store: dispatch (tx): re-check freeze/pause/breaker/grant
    API->>Adapter: execute(intent) — no open transaction
    Adapter-->>API: succeeded | rejected | unknown (timeout ⇒ unknown)
    API->>Store: record (tx): expense usage, release unused, post revenue/refund
  end
  API->>Store: reconcile unknowns, closeCycle (breakers, canaries, grants, proposals)
```

## Financial model

All amounts are integer USD cents in a double-entry journal (debits positive, credits negative, each entry sums to zero).

```text
total capital = treasury + agent cash + reserved + escrow
              = contributed capital + revenue − refunds − costs
```

Owner capital is equity, not revenue. Allocations, withdrawals and escrow releases are internal transfers. Corrections are reversals. Runway = (capital − reserved − reserve floor) ÷ workspace daily cap.

## Boundaries

The execution adapter is a deterministic simulated market. There are no private keys, payments, model calls, customer messages or code deployment. Approval changes bounded price/compute/quality parameters only.
