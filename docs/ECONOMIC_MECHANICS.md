# Economic mechanics and execution lifecycle

## What the system is optimizing

The target is sustainable delivery of useful work under bounded liability: realized customer value and net operating contribution, with enough settled liquidity to honor commitments and continue operating. Gross revenue alone is not success. Capital injected by an owner is financing, not revenue; agent-to-agent transfers are not external demand; expected receipts cannot pay a bill that is due now.

**Current status (1.0):** implemented in simulation — append-only double-entry journal (`core/ledger.js`), worst-case reservations before dispatch, durable intents with idempotency keys, unknown-outcome holds and reconciliation, the four-state compute-to-cash breaker with hysteresis and conserve routing, escrow as restricted cash, owner equity distinct from revenue, and reversals for corrections. Not implemented: multi-currency FX, external statement reconciliation, live metering, custody and the outbound truthfulness gate.

## Closed economic loop

```mermaid
flowchart LR
  Observe[Observe balances, liabilities and task demand] --> Plan[Plan work and quote worst-case cost]
  Plan --> Gate[Check grant, truthfulness and exposure]
  Gate --> Reserve[Atomically reserve spend and enqueue intent]
  Reserve --> Execute[Execute through an adapter]
  Execute --> Reconcile[Reconcile receipt, usage and settlement]
  Reconcile --> Account[Post balanced journal entries]
  Account --> Evaluate[Update economics, evidence and routing]
  Evaluate --> Observe
```

The loop uses explicit budgets for computation, execution, and evaluation. A background heartbeat itself consumes resources and needs a maximum frequency and budget. If the agent cannot afford to deliberate, it should stop or invoke an approved minimal recovery action rather than keep spending to decide whether to stop.

## Accounting and spendable liquidity

Use integer minor units per currency/asset with explicit scale; never sum cents, token units and foreign currency without a timestamped valuation policy. Preserve native quantities, exchange rate source and valuation timestamp. Asset market value is not necessarily immediately spendable liquidity.

```text
spendable liquidity = settled liquid assets
                    - restricted/reserved cash
                    - outstanding authorized commitments
                    - uncovered obligations due within the policy horizon
```

Reservations, restrictions and obligations must be represented without subtracting the same amount twice. A commitment later converted into a payable releases its reservation in the same accounting transaction. Treasury, agent allocations and escrow subaccounts reconcile to consolidated totals; internal transfers do not create income.

A minimal chart of accounts includes cash/treasury assets, restricted cash, receivables, refund and provider payables, owner equity, revenue, contra-revenue/refunds, compute COGS, fulfillment COGS, marketing OPEX and other operating costs. Reserve policies constrain an asset’s availability; they are not automatically expenses or liabilities. Tax treatment and customer deposits depend on the chosen accounting policy and jurisdiction.

For every journal transaction, debits equal credits **within a currency**, or a documented FX clearing transaction explicitly connects currencies. Entries are append-only; corrections use reversing/adjusting entries linked to the original. No agent can rewrite settled history.

| Event | Example bookkeeping | Economic interpretation |
| --- | --- | --- |
| Owner injects $100 | Debit cash 100; credit owner equity 100 | Financing, not earned revenue |
| Reserve up to $5 for a model call | Encumber available cash in a commitment record; optionally reclassify available to restricted cash | Authorization, not a $5 consumed expense |
| Provider confirms $3 usage, payable later | Debit compute expense 3; credit provider payable 3; release/update associated commitment atomically | Expense incurred even before cash leaves |
| Provider bill settles | Debit provider payable 3; credit cash 3 | Liability discharged; do not expense twice |
| Earned service receipt settles at $10 | Debit cash 10; credit revenue 10, subject to recognition policy | Separate fees, taxes and deferred obligations where applicable |
| Refund becomes owed | Debit refund/contra-revenue account; credit refund payable | Recognize liability before sending money |

Prepaid tools, subscriptions and deposits need their own recognition treatment. The table illustrates mechanisms rather than prescribing statutory accounting.

## Durable intent protocol

Every paid or externally consequential action has a stable intent ID, idempotency key, tenant/agent identity, behavior version, grant/policy version, adapter and operation, bounded request, counterparty, maximum cost/liability, expiry, and evidence references.

1. **Quote:** an adapter returns a conservative bound with units, pricing version, expiry, cancellation behavior and possible non-compute liabilities. No price bound means approval or denial, not an unbounded call.
2. **Authorize and reserve:** in one database transaction, verify the current grant, caps, reserves and concurrency; reserve maximum exposure; record a durable outbox item and policy decision.
3. **Execute:** a worker claims the outbox item and invokes the adapter with its idempotency key and short-lived capability. The adapter cannot access unrestricted funds or credentials.
4. **Observe:** record provider references and normalized outcome: `succeeded`, `rejected`, or `unknown`. Provider-specific pending states remain unresolved (`unknown`) until terminal evidence is available. A network timeout is not proof that the provider did nothing.
5. **Reconcile:** query authoritative provider/rail state. Settle actual usage, record liabilities/receipts, and release only unused confirmed commitments. Duplicate callbacks must be harmless.
6. **Close:** complete the intent when financial and business outcomes are reconciled, or retain an unresolved exception visible to the operator.

An unavailable provider may justify retrying a read; it does not justify blindly retrying a payment. Never release an unknown-outcome reservation simply because a local lease expired. Keep it held, freeze the affected scope if necessary, and reconcile. Database rollback cannot undo a sent message, cloud bill, delivered asset, or on-chain transaction.

## Compute-to-cash circuit breaker

Meter tokens, model requests, browser/runtime time, storage, tools and evaluation costs using versioned pricing. Reserve an upper bound before each invocation and reconcile actual usage afterward. Include retries, failed calls and hidden background work. A route change must preserve task requirements and policy constraints; cheaper is not automatically acceptable.

| State | Trigger class | Allowed response |
| --- | --- | --- |
| Normal | Adequate headroom and evidence | Preferred approved route within per-task budget |
| Conserve | Margin/runway crosses a warning threshold | Smaller approved model, reduced context, cached results, lower heartbeat frequency |
| Restricted | Loss allowance or spend cap reached | Deny discretionary calls; only pre-authorized recovery work |
| Frozen | Unknown material exposure, compromised authority or hard solvency breach | Stop new effects; reconcile and escalate |

Compute routing thresholds belong to a versioned policy with hysteresis. Account for the cost of compaction itself; summaries are memory aids, not accounting truth. Keep financial records and source evidence outside lossy context compaction. Tool discovery can be lazy, but policy must still know the requested capability before it executes.

## Treasury and subcontracting

The owner/custodian supplies scoped accounts, key isolation, destination allowlists, approval thresholds and recovery controls. “Agent-owned” means programmatic control within an explicit legal ownership arrangement, not an assumption that software is a legal person. Stablecoins introduce chain fees, finality, depegging and custody risks; fiat rails introduce settlement delay, reversals and provider limits.

A contract records buyer/seller identities, scope, acceptance tests, maximum payment, deadline, dispute path and escrow terms. Escrowed funds are restricted, not free liquidity. Acceptance may release payment only under the signed contract; disputed or unverifiable work follows a timeout/dispute policy. A parent’s delegated budgets and escrow commitments remain consolidated exposure. MCP/A2A can transport intents; neither protocol proves fulfillment or authorizes payment by itself.

## Evidence and truthfulness gate

Outbound claims and commitments pass through the same authorization boundary as spending. A message intent includes its factual sources, promised scope, price, delivery window, refund terms and represented identity. Check that the agent is authorized and can actually fulfill the promise. Deterministic rules handle concrete restrictions; a classifier can flag ambiguity but cannot certify legal compliance or truth. Unverifiable high-impact claims require review.

Store intent, decision, grant, provider receipt and journal references together. A hash chain or epoch root can expose later modification only when independently anchored or witnessed; hashes alone do not prove that source events were truthful or prevent privileged rewriting of the entire chain.

## Required invariants

- No side effect without a current scoped grant and durable intent; no paid effect without a bounded reservation.
- Concurrent reservations cannot consume the same available balance.
- Every posted journal transaction balances and has an idempotent external reference where applicable.
- Unknown outcomes preserve exposure until authoritative reconciliation.
- Revenue, funding, transfers, receivables and cash settlement remain distinct.
- Demotion/freeze blocks new work but retains controlled liability-resolution operations.
- Any operator override is authenticated, bounded, expires, and leaves an immutable decision record.
