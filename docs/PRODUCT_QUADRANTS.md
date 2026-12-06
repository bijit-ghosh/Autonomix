# Product quadrants

Autonomix groups its product into four areas. These quadrants are an organizing model, not a claim that the current sandbox implements live self-sustaining agents.

| Quadrant | Question | Implemented now | Next capability |
| --- | --- | --- | --- |
| Earn — agent operations | Can the agent deliver economically valuable work? | Fleet creation, deterministic work cycles, pause/resume, simulated revenue and costs | Scoped real workload connectors, customer approval, settlement and refunds |
| Sustain — capital discipline | Can the agent afford the next action? | Integer-cent accounting, agent allocation, reserve floor, agent/workspace daily caps, P&L | Double-entry ledger, commitments, reconciliation, adverse-outcome and solvency policies |
| Improve — governed evolution | Does a proposed change deserve promotion? | Operator approval/rejection, version increments, fixed simulation uplift | Versioned candidates, held-out evaluations, canaries, rollback and permission separation |
| Verify — evidence and control | Can an operator explain and constrain behavior? | Activity history, ledger views, server-side enforcement, automated checks | Identity, tenant isolation, tamper-evident evidence, provenance, independent emergency stop |

```mermaid
flowchart LR
  Earn[Earn: constrained work] --> Sustain[Sustain: account for costs and receipts]
  Sustain --> Improve[Improve: propose and evaluate changes]
  Improve --> Verify[Verify: review evidence and permissions]
  Verify --> Earn
```

Each future integration must identify which quadrant it advances, which policy service authorizes it, what financial liability it creates, and how an operator can stop or reverse it. Asset allocation is an internal bookkeeping concept today; legal ownership and custody remain explicit production design decisions.
