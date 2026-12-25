# Glossary

| Term | Meaning in Autonomix |
| --- | --- |
| **Agent** | A budget-controlled worker with its own balance, version, tier and circuit breaker. In simulation it runs market cycles; in the pilot it produces research reports. |
| **Autonomy tier (T0–T3)** | How much an agent may do: T0 simulation, T1 micro-budget, T2 live commerce, T3 bounded delegation. Raised only by an owner-signed grant. |
| **Recovery code** | One of ten single-use codes shown when two-factor sign-in is turned on; signs a person in once without their authenticator app. |
| **Security record** | An audit record of a sign-in or membership change (two-factor, resets, roles, sessions, API keys). Never contains a secret. |
| **Grant** | An owner's signed permission for one agent version to act at one tier until an expiry. Agents cannot issue, widen or extend their own grants. |
| **Eligibility** | Evidence says an agent *could* be promoted. It is not permission; only a grant is. |
| **Intent** | A durable record of one external effect (a model call, an email). It moves *reserved → dispatched → succeeded / rejected / unknown*. |
| **Reservation** | Money set aside for an intent's worst-case cost before dispatch. Not an expense: actual cost settles from usage, and the rest is released. |
| **Unknown outcome** | The effect may or may not have happened (a timeout, a crash mid-call). The reservation stays held until a person reconciles it from provider evidence. |
| **Reconciliation** | Settling an unknown or pending outcome against the provider's records, then posting the real cost. |
| **Journal** | The double-entry ledger. Every posting balances per asset, uses integer amounts and is append-only; corrections are reversals. |
| **Treasury** | Unallocated workspace cash. Moving it to an agent is an allocation, not revenue. |
| **Reserve floor** | Capital the workspace keeps untouched; spending that would breach it is refused. |
| **Circuit breaker** | Per-agent state (*normal, conserve, restricted, frozen*) driven by cash, refunds and losses, with hysteresis so it does not flap. |
| **Emergency stop (freeze)** | Blocks all new effects in a workspace at once. Reconciliation continues. Only an owner releases it, with a reason. |
| **Customer funds held** | A customer's prepayment. A liability until they accept the report, then revenue. |
| **Margin floor** | The minimum worst-case margin a quote must leave after model cost and review time; quotes below it are refused. |
| **Verified** | A paid add-on: a separate checker judges each cited claim against the passages quoted from its sources. |
| **Customer link** | A private URL for one job, where the customer pays, reads, accepts or disputes. |
| **Order link / order request** | The public page where a prospect asks for a quote, and the waiting request it creates. Nothing is charged or emailed until an operator quotes it. |
| **Retainer** | A series of jobs for one customer on a weekly or monthly schedule; each issue is its own quote and payment. |
| **Alert** | A condition worked out from the workspace (ledger imbalance, freeze, unknown outcomes, overdue review…). Clears by itself. |
| **Checkpoint** | A signed record of the journal and audit chain heads and a balance hash at a point in time. Detects a rewritten history. |
| **Canary** | An approved improvement rolled out to part of the work first, with automatic rollback if it underperforms. |
| **Adapter / port** | A port is the interface the domain expects (writer, mailer, signer); an adapter implements it for one provider or for simulation. |
