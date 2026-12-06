# ADR 0001: Reserve exposure before external execution

Status: Accepted design direction; not yet implemented for live effects.

## Context

An external tool may charge money even if a request times out. Recording an estimated cost as a final expense before execution misstates P&L; recording nothing until a receipt arrives allows concurrent overspending.

## Decision

Atomically authorize a typed intent, reserve its maximum exposure, and enqueue it in a durable outbox before execution. Post actual balanced accounting entries as usage/obligations become known. Retain unknown-outcome commitments until reconciliation. Use provider idempotency keys and stable intent identifiers.

## Consequences

Available liquidity includes in-flight work, while recognized expense remains tied to incurred costs. Workers and reconcilers become necessary components. A failed local transaction cannot roll back an external effect; uncertain outcomes require recovery, not blind retries. Provider integrations without bounded cost or adequate reconciliation require tighter limits or human approval.
