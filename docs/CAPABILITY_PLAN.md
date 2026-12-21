# Capability plan from the design brief

The ten capabilities in the design brief are retained below, with refined mechanics, dependencies and implementation status. No competitive superiority is assumed without comparable benchmark evidence.

| Capability | Refined mechanism | Prerequisite / acceptance evidence | Current status |
| --- | --- | --- | --- |
| Compute-to-cash breaker and router | Bound token/tool/runtime cost before dispatch; meter actual usage; downshift only within quality and permission constraints; throttle or stop when headroom fails | Quotes, reservations, usage reconciliation; tests for rate hikes and partial execution | Implemented (simulation): bounded quotes, reservations, four-state breaker with hysteresis, conserve routing |
| Double-entry ledger | Append balanced per-asset postings, separate liabilities and reservations, reverse errors, retain externally anchored epoch hashes | Reconciliation and migration tests; hashes alone do not prove source truth | Implemented: append-only balanced journal, reversals, hash chain, rebuild verification |
| Crypto/fiat vaults | Isolated signer, allowlists, caps, reserve liabilities, explicit legal owner, expiring grants and high-risk approval | Idempotency, finality, reorg/refund handling, security review | No live adapter (intentional); adapter port and conformance check exist |
| Progressive autonomy | Version-bound evidence, sufficient samples, rolling gates, independent grants, freeze/demotion/recovery | Tests for stale evidence and escalation; grant authentication and runtime checks | Implemented in control plane: owner-signed, version-bound, expiring grants; demotion; T2+ needs live evidence |
| Agent contracting and escrow | Typed deliverables, capped parent/child exposure, locked escrow, acceptance evidence, disputes and deadlines | Settlement ledger, identities and verification before marketplace growth | Implemented (operator-initiated simulation): escrow lock, accept/dispute/expiry |
| Truthfulness and fulfillment gate | Check claims against provenance, identity, stock/capacity, delivery obligations and approved terms; escalate uncertainty | Audited false-accept/false-reject rates; domain-specific rules | Design only; no outbound messaging exists |
| Replay and checkpointing | Record tool outputs, injected clock/IDs, versioned state; offline replay never resends effects | Restore tests and sensitive-data controls; counterfactual runs get new IDs | Deterministic engine replay test; hash-chained journal/audit; runtime recorder pending |
| Long-horizon benchmark | Versioned cohorts, adverse shocks, disclosed accounting, censoring-aware survival and comparable cost basis | Scenario runner, scorer contracts and reproducible reports | Implemented: deterministic shock cohort runner and held-out candidate evaluation |
| Context compaction | Summarize narrative memory; retrieve authoritative obligations/receipts on demand; track quality loss and token savings | Decision-fidelity regressions and data-retention policy | Design only |
| Operator telemetry and intervention | Stream reconciled metrics and pending obligations; external freeze; audited capital injection and constrained override | Identity, durable events, revocation recheck and incident recovery | Implemented: emergency stop, metrics, audit, autopilot, roles; streaming pending |

## Build sequence

1. **Foundation:** preserve core boundaries; introduce validated manifests and executable adapter contracts. Implemented: core extraction, adapter conformance checks. Manifest loading remains future work.
2. **Accounting before integration:** normalized double-entry journal, reservations, durable intents, idempotency and unknown-outcome reconciliation.
3. **One economic loop:** a scoped model/tool connector plus a narrowly defined commerce workflow with verified delivery and settled receipts.
4. **T1 pilot:** authenticated grants, isolated execution, bounded loss, operator freeze and independent evidence ingestion.
5. **T2 and benchmark:** live delivery/refund windows, shock harness, truthful-claim verification, cohort metrics and rollout evaluation.
6. **T3 delegation:** child budgets, escrow, independent acceptance and disputes after the underlying ledger and grant model are proven.

The progression is dependency-driven, not a promise that every subsystem can be implemented by swapping configuration. Testnet, simulation and live environments have different failure and finality semantics even when they share domain interfaces.
