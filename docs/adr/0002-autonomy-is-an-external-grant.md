# ADR 0002: Separate autonomy eligibility from capability grants

Status: Accepted design direction; live grant service not implemented.

## Context

Automatic promotion based only on an agent-reported profit rate lets an agent expand its own permissions using incomplete or manipulable evidence. Behavior improvement and permission expansion carry different risks.

## Decision

Compute eligibility from versioned, reconciled external evidence. Issue a scoped, expiring grant through a separate authorized control plane. Automatic issuance is allowed only within a previously authorized transition envelope. Agents and their candidate code cannot modify policy, evaluators, signers or grant authority. A hard breach freezes new effects independently of the agent runtime.

## Consequences

Promotions can remain fast within approved bounds but are not self-authorized. Missing evidence fails closed. Evidence must be attributable to behavior versions and invalidate on relevant changes. Tier labels are summaries, not access-control checks. Current simulation L1/L2 labels do not authorize live capabilities.
