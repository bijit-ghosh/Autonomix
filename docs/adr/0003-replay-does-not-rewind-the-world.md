# ADR 0003: Distinguish recorded replay, counterfactual evaluation and recovery

Status: Accepted design direction; replay harness not implemented.

## Context

Restoring a historical wallet snapshot and repeating a payment can spend twice. Replacing a model changes outputs and therefore cannot reproduce the same historical execution deterministically.

## Decision

Recorded replay uses captured adapter results and injected nondeterminism with no live side effects. Counterfactual evaluation creates a new simulated branch with a separately identified model/policy/environment. Production checkpoint recovery resumes durable intents and authoritative reconciliation rather than replaying settled actions.

## Consequences

Evidence can support reproducible core state transitions without claiming determinism of external services. Replay artifacts require versioning, redaction and retention controls. Debugging improves, but no interface offers a literal undo of payments, messages or legal obligations.
