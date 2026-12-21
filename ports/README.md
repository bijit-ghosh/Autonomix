# Integration ports (target contracts)

These contracts specify adapters. Executable today: the SQLite persistence adapter and the simulated execution adapter (`adapters/execution/sim-market.js`). No live model, treasury or commerce adapter is implemented. Domain modules do not import provider SDKs.

Every effectful request carries `intentId`, `idempotencyKey`, `agentId`, `agentVersion`, `grantId`, `policyVersion`, `deadline`, `maximumCost` and currency/asset units. The policy gate and reservation service validate these before dispatch. Never accept arbitrary provider parameters that bypass scope restrictions.

| Port | Operations | Required result |
| --- | --- | --- |
| ModelProvider | quote, generate, usage lookup | Output, model identity, metered usage, actual cost and receipt |
| TreasuryRail | quote transfer, submit, lookup, reconcile | Provider reference, settlement status, fees, asset and finality evidence |
| CommerceTool | quote effect, execute, lookup, verify fulfillment | Delivery/acceptance evidence and commitments created |
| SandboxEnv | start bounded job, cancel, inspect | Exit state, resource usage and artifact hashes |
| TelemetrySink | append event, checkpoint | Durable acknowledgement; telemetry loss cannot authorize spending |
| Persistence | get state, dispatch transaction, journal, audit, verify | Atomic mutation plus append-only hash-chained journal/audit rows |

Normalized effect status is `succeeded`, `rejected`, or `unknown`. A network timeout is unknown unless the provider proves rejection. Cancellation is a request, not evidence that execution did not occur. Unknown outcomes retain relevant reservations until reconciliation. Retry with the same idempotency key where supported; otherwise require a lookup/reconciliation strategy before another attempt.

Quotes include expiry and a bounded maximum, not only an expected price. If usage cannot be bounded, the dispatcher needs enforceable resource limits or must reject the operation. Rate changes invalidate expired quotes. Model downshifting must still satisfy task quality and tool-permission requirements.

Future adapter conformance tests must cover duplicate requests, stale quotes, cap enforcement, provider partial success, unknown outcomes, reconciliation, currency precision, cancellation, and revoked grants. `adapters/execution/conformance.js` implements the first executable checks (normalized outcomes, bounded cost, idempotent execute, lookup). Stale quotes, cancellation and currency precision checks remain to be added with the first live adapter.
