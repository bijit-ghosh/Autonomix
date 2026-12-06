# Progressive autonomy

## Objective and definition

Autonomix should let an agent earn a larger, explicitly bounded operating envelope through demonstrated competence and financial discipline. Autonomy means permission to perform a particular class of action without case-by-case operator approval. It does not mean ownership of its governing policy, unrestricted spending, or the right to evaluate itself.

An agent has separate **behavior version**, **permission grant**, and **economic health** records. Improving a prompt or model does not expand permissions. Depositing additional capital does not prove competence. Passing a simulation does not prove live commercial reliability.

**Current status:** the shipped console executes only operator-triggered simulation. Its `autonomy` display of L1/L2 is a legacy simulation label associated with a seeded improvement approval; it is not a live Tier 1/Tier 2 grant. All current console agents are Tier 0 for external capabilities. The proposed mechanism below must not be inferred from that label.

## Tiers are ceilings, not blanket permissions

| Tier | Operating envelope | Admission evidence | Still prohibited without a separate grant |
| --- | --- | --- | --- |
| T0 — Simulation | Synthetic tasks, mock money, recorded tool fixtures | Valid manifest and reproducible baseline | Live spending, customer commitments, real asset movement |
| T1 — Micro-budget | Allowlisted paid tools or limited pilot work under a small total loss budget | Sandbox evaluation; identity/custody setup; operator-approved pilot budget and connectors | Open-ended commerce, new counterparties, delegating funds |
| T2 — Live commerce | Approved commercial workflow, counterparties and fulfillment/refund policy | Sufficient live settled outcomes across a rolling window; reliable delivery, refunds, solvency and communications evidence | Hiring arbitrary agents, broad treasury reallocation, new markets without review |
| T3 — Bounded delegation | Approved subcontracting and escrow within the parent grant | T2 track record plus contract verification, dispute handling and aggregate exposure tests | Children granting themselves permissions or escaping the parent budget; modification of policy/evaluator/signer |

Each grant binds an agent identity and version to action kinds, tool adapters, counterparties, transaction and daily ceilings, maximum outstanding commitments, deadline, permitted data, and an expiry time. A tier is only a convenient bundle of those capabilities. The policy gate checks the actual grant for every action.

A child receives the intersection of the parent’s delegable scope and its own grant. Parent and child commitments count against the same group exposure ceiling; delegation cannot multiply a budget.

## Permission state machine

```mermaid
stateDiagram-v2
  [*] --> T0
  T0 --> Eligible: Sandbox gates satisfied
  Active --> Eligible: Rolling gates for next tier satisfied
  Eligible --> Active: Authorized grant issued for exactly one next tier
  Eligible --> Active: Eligibility expires; retain previous grant only
  Active --> Restricted: Soft health or evidence breach
  Restricted --> Active: Recovery window passed and grant reauthorized
  Active --> Frozen: Hard breach or operator freeze
  Restricted --> Frozen: Hard breach
  Frozen --> Restricted: Incident resolved and explicit recovery approval
```

`Eligible` is a recommendation, not an execution permission. The control plane may issue a promotion automatically only if an operator has already authorized that exact transition, policy version, scope, risk budget, and expiry. Otherwise, the operator signs the new grant. The agent cannot authorize its own transition. Do not skip tiers.

Evaluate promotion when a closed evidence window is available and re-evaluate permission at every side effect. Serialize grant changes with spend authorization to prevent a job queued under an old grant from executing after freeze or expiry.

## Evidence contract

A promotion report should contain the agent identity and behavior version, current grant and policy hashes, evaluation window, evidence source, cutoff time, sample counts, metrics, unresolved exceptions, and decision reasons. Only reconciled, attributable outcomes count. Test funds, owner injections, internal transfers, and related-party circulation must not masquerade as customer revenue.

| Gate | Measurement | Fail-closed condition |
| --- | --- | --- |
| Solvency | Settled spendable assets minus protected reserves, outstanding commitments and due obligations | Negative headroom; unknown material balances or obligations |
| Unit economics | Net realized operating contribution after compute, tools, fulfillment, fees, refunds and other attributable costs | Costs missing or period does not cover the workflow’s settlement/refund lag |
| Delivery | Independently accepted fulfilled orders / eligible due orders | Missing denominator, incomplete verification, or insufficient delivered samples |
| Refunds and disputes | Refunded settled orders / eligible settled orders; disputed amount tracked separately | Open refund window, threshold breach, unobserved outcomes |
| Communication | Proportion of audited external claims supported by provenance and authorized commitments | Serious identity or promise violation; missing required review |
| Reliability | Deadline adherence, provider reconciliation, rollback/recovery exercises | Unresolved unknown execution or payment outcomes |
| Evidence freshness | Age of data and duration under current agent version/policy | Stale data; incompatible version; insufficient observation window |

A zero-denominator rate is **unknown**, not 0%. A high success rate from two orders is not sufficient evidence. Keep sample minimums, observation durations, denominator definitions, and allowed missingness in versioned policy; use uncertainty bounds where applicable. Changing a model, tool scope, or business vertical invalidates relevant evidence or requires a narrower canary grant.

An initial policy can propose small pilots and conservative limits, but no universal dollar cap or refund threshold is claimed to be safe. Choose these from the specific business’s worst-case liability, settlement delay, expected order volume, and operator risk tolerance. Document those choices before enabling live adapters.

## Restriction, demotion, and freeze

**Immediate freeze:** operator kill switch; signer/key compromise; unreconciled material transaction; attempted forbidden capability; inability to establish available cash; or a hard solvency/reserve breach. Deny new external intents and revoke queued authorizations. Preserve a separate tightly scoped recovery path for required refunds, reconciliation and orderly closure. Freeze cannot undo transactions already accepted by an external system.

**Restriction or demotion:** deteriorating margin, refund/delivery threshold breaches, stale evidence, repeated tool failures, or exhausted loss allowance. Reduce action scope, tighten cost caps, and require approval where policy specifies. A lower tier must not evade a stricter existing liability limit. Persist the reason, triggering evidence, old/new grants, and policy version.

**Recovery:** reconcile external state; account for all liabilities; resolve incident causes; demonstrate the required clean observation window; and obtain a new authorized grant. A restarted process, a capital injection, or a successful next task does not automatically clear a freeze. Use distinct promotion and recovery thresholds plus minimum dwell times to prevent repeated tier oscillation.

## Relationship to recursive improvement

The improvement loop produces a candidate behavior version, evaluates it in isolation against held-out economic and communication tests, compares it to a fixed baseline, and requests deployment. It may change permitted strategy, model routing, prompts, or tools within a grant. It cannot alter the evaluator, accounting rules, signer policy, or grant issuance authority.

Candidate promotion and autonomy promotion are separate decisions. A candidate can improve return on compute and still retain the same tier. A regression triggers rollback of the behavior version and a review of its permission evidence; rolling back code cannot roll back external commitments.

## Acceptance criteria

Before enabling a live tier, tests must establish that missing/stale evidence denies promotion; hard breaches freeze; a promotion recommendation alone grants nothing; grants cannot skip tiers or exceed operator authorization; expired/revoked grants cannot execute; duplicate requests do not widen permissions; children remain inside aggregate parent limits; and recovery requires explicit approval. Every decision must have machine-readable reasons and replayable inputs.

## Implemented evaluator and remaining enforcement

`core/autonomy.js` implements a pure `evaluateAutonomy` helper. It accepts caller-supplied time, current tier, versioned policy, evidence and optional authorization. It returns `hold`, `eligible`, `promote`, `demote` or `freeze`, with eligible/authorized tier recommendations and reasons. It checks sample/window minimums, margin, refunds, runway, evidence freshness, policy/version matching, critical flags and a one-tier promotion authorization.

This is a decision prototype, not a security boundary. `authorization.verified` and `currentTier` are trusted inputs, not authenticated by this function. It does not validate agent identity, maintain sticky freeze state, verify existing grant expiry, enforce scopes, perform statistically robust scoring, or implement recovery dwell times. The control plane must add those capabilities before any live adapter uses its output. In particular, clearing a freeze flag and calling the helper again is not an authorized recovery workflow.

Tests cover the implemented subset; the broader acceptance criteria above remain release requirements. The current proposal-approval endpoint never calls this evaluator and never grants live permissions.
