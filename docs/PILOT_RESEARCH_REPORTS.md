# Research-report pilot (v1.1)

The first paid workflow from the [objective](OBJECTIVE.md)'s "initial product wedge": accept a scoped research job, quote it, reserve its cost, produce a report, check it, have a person review it, collect payment on acceptance and reconcile the cost. It exists so that one narrow loop can be measured honestly before anything broader.

## What is implemented

| Step | What happens | Where |
| --- | --- | --- |
| Intake | An operator enters the customer and a brief (question, audience, scope, tier). The brief is validated; a "Sources" section is always required. | `core/research.js` `validateBrief` |
| Quote | Fixed list price per tier (Brief $49, Standard $149, Deep dive $399). The worst-case cost is computed from the owner's rate sheet: every allowed request at its token ceiling on the dearer of the primary and fallback models, counted twice (in case a fallback re-runs the request), plus every allowed search. The quote is refused if that exceeds the pilot's per-job cap. | `quoteResearch` |
| Payment | The operator records the customer's payment reference. The money is booked as `asset:customer-funds:<job>` against `liability:customer-deposits:<job>`. It is **not** revenue and **not** owner capital. | `fundJob` |
| Production | The worst case is reserved from the assigned agent's cash, then dispatch re-checks freeze, pause, breaker, version and tier. The writer runs outside any transaction. Metered usage settles; the unused reservation is released. | `startJob`, `server/runtime.js` `runJob` |
| Checks | Eight automatic checks: required sections, length range, linked sources, citation integrity, **provenance** (every listed source must appear in the writer's retrieval log), cited figures, no guarantees, and (sandbox) a simulated-report label. | `verifyReport` |
| Review | With review required (default), a person approves or returns the report. Each decision charges the agent the owner-set reviewer cost (default $25), because human time is part of the full cost of service. | `approveDelivery`, `returnForRevision` |
| Settlement | Customer accepts → the held funds move to the agent and are recognised as revenue. Customer disputes → revenue and a full refund are both booked, so the refund rate shows it. Failure or cancellation → the prepayment is returned; it was never revenue. | `customerAccept`, `customerDispute`, `failJob`, `cancelJob` |
| Evidence | A job counts once toward the agent's autonomy evidence when it closes, with its full cost (research usage and review time). | `recordEvidence` |

### Controls

- **Owner-only pilot policy:** enabled, assigned agent, minimum tier (default T1), total pilot budget ($500), per-job worst-case cap ($50), open-job limit (5), attempts per job (2), review required, reviewer cost, rate sheet, live-provider permission. Agents and the scheduler cannot run any pilot action.
- **Budget:** committed = research spend so far + open reservations; production is refused if a new reservation would exceed the pilot budget. All existing limits still apply (agent cash and daily limit, workspace daily limit, tier cap, reserve floor, freeze, breakers).
- **Unknown outcomes:** a dropped connection or provider 5xx is recorded as *unknown*; the reservation stays held. The runtime's reconcile pass asks the writer; if it has no record, an owner resolves it by hand with a provider evidence reference (request id or invoice line). No deliverable is invented.
- **Overruns:** if metered usage exceeds the reservation (for example, web results larger than the rate sheet assumed), the excess is booked as its own `overrun` entry, paid from agent cash then treasury, and **the pilot pauses itself** until an owner reviews the rate sheet.

## The two writers

| | Simulated writer (default) | Live writer (opt-in) |
| --- | --- | --- |
| Code | `adapters/research/sim-writer.js` | `adapters/research/claude-writer.js` |
| External calls | None | Claude API with the web search tool |
| Output | Deterministic placeholder report, labelled as simulated, sources on `example.org` | Researched Markdown report with sources the search actually returned |
| Cost | Simulated usage priced by the rate sheet | Metered from the API's reported usage (`usage.iterations` per attempt, cache reads and writes, searches) |
| Failure modes | ~3% unknown, ~18% of first drafts carry a planted defect so revision is exercised | Refusal, truncation, request budget exhausted → rejected; connection loss or 5xx → unknown |

The live writer uses `claude-opus-5-5` by default, adaptive thinking, high effort, streaming, `pause_turn` resumption with the same container, at most `maxRequests` requests, and the server-side refusal fallback to `claude-opus-4-8` (named explicitly so its price is in the rate sheet). Results are idempotent per intent within a process; after a restart an interrupted call is unknown and must be resolved by hand, because the API has no lookup by our key.

### Turning the live writer on

It takes **two independent switches**:

1. **Server operator:** set `AUTONOMIX_RESEARCH_PROVIDER=claude` and provide API credentials (`ANTHROPIC_API_KEY`, or an `ant auth login` profile on the host). Optionally `AUTONOMIX_RESEARCH_MODEL`. The server logs a warning at start-up.
2. **Workspace owner:** Research pilot → Edit policy → "Permit the live provider (real API spend)".

Until both are set, jobs run on the simulated writer, and the page says which writer is in use. Before enabling, set the rate sheet (`POST /api/pilot/settings` with `rates`) from the provider's current price list: the defaults are planning values, not quoted prices.

## What is not done (proposed)

- **Payment collection.** Payments are recorded by reference; nothing is charged. A payment connector needs the custody and legal decisions in [launch readiness](LAUNCH_READINESS.md).
- **Delivery to the customer.** Reports are downloaded (`/api/jobs/:id/report.md`) and sent by a person. Automated delivery would need the truthfulness gate to cover outbound messages.
- **Fact checking.** Automatic checks prove structure and provenance, not truth. Human review stays required for live jobs.
- **Durable provider lookups.** An interrupted live call after a restart needs manual resolution.
- **Seeded agents are T0.** The pilot defaults to T1, which simulated evidence can reach. Owners can lower the minimum for sandbox trials; live operation should keep T1 or higher.
