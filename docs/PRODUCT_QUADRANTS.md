# Product quadrants

Autonomix groups its product into four areas. These quadrants are an organizing model, not a claim that the current sandbox implements live self-sustaining agents.

| Quadrant | Question | Implemented in 1.0 | Next capability |
| --- | --- | --- | --- |
| Earn — agent operations | Can the agent deliver economically valuable work? | Fleet, intent cycles across six market scenarios, autopilot, escrowed subcontracts | Scoped real workload connectors, customer approval, settlement and refunds |
| Sustain — capital discipline | Can the agent afford the next action? | Double-entry journal, reservations, reserve floor, agent/workspace/tier caps, circuit breakers, unknown-outcome reconciliation | Multi-currency, external statement reconciliation |
| Improve — governed evolution | Does a proposed change deserve promotion? | Held-out evaluation, approval gate, canary, automatic and manual rollback, benchmark lab | Isolated real code/prompt candidates |
| Verify — evidence and control | Can an operator explain and constrain behavior? | Roles, API keys, org isolation, emergency stop, hash-chained audit, exports, metrics | SSO/MFA, external anchoring, truthfulness gate |

```mermaid
flowchart LR
  Earn[Earn: constrained work] --> Sustain[Sustain: account for costs and receipts]
  Sustain --> Improve[Improve: propose and evaluate changes]
  Improve --> Verify[Verify: review evidence and permissions]
  Verify --> Earn
```

Each future integration must identify which quadrant it advances, which policy service authorizes it, what financial liability it creates, and how an operator can stop or reverse it. Asset allocation is an internal bookkeeping concept today; legal ownership and custody remain explicit production design decisions.
