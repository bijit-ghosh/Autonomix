# Research-report pilot (v1.4)

The first paid workflow from the [objective](OBJECTIVE.md)'s "initial product wedge": accept a scoped research job, quote it, reserve its cost, produce a report, check it, have a person review it, collect payment on acceptance and reconcile the cost. It exists so that one narrow loop can be measured honestly before anything broader.

## What is implemented

| Step | What happens | Where |
| --- | --- | --- |
| Intake | An operator enters the customer, optionally their email, and a brief (question, audience, scope, tier). The brief is validated; a "Sources" section is always required. The server issues a **customer link** for the job. | `core/research.js` `validateBrief`, `createJob` |
| Quote | Fixed list price per tier (Brief $49, Standard $149, Deep dive $399). The worst-case cost is computed from the owner's rate sheet: every allowed request at its token ceiling on the dearer of the primary and fallback models, counted twice (in case a fallback re-runs the request), plus every allowed search. The quote includes one review decision and is refused if the worst case exceeds the per-job cap, or if price minus worst-case cost minus review leaves less than the owner's **minimum margin** (default 25%). | `quoteResearch`, `createJob` |
| Payment | The customer pays through their link (simulated in a sandbox), a payment provider confirms it through the signed webhook ([PAYMENTS.md](PAYMENTS.md)), or an operator records it by hand. The money is booked as `asset:customer-funds:<job>` against `liability:customer-deposits:<job>`. It is **not** revenue and **not** owner capital. A provider retry books nothing twice. | `paymentReceived`, `fundJob` |
| Production | The worst case is reserved from the assigned agent's cash, then dispatch re-checks freeze, pause, breaker, version and tier. The writer runs outside any transaction. Metered usage settles; the unused reservation is released. | `startJob`, `server/runtime.js` `runJob` |
| Checks | Nine automatic checks: required sections, length range, linked sources, citation integrity, **provenance** (every listed source must appear in the writer's retrieval log), **support** (every source backs a statement with a passage quoted from it — the live writer takes these from the API's citations), cited figures, no guarantees, and (sandbox) a simulated-report label. | `verifyReport` |
| Review | With review required (default), a person approves or returns the report. Each decision charges the agent the reviewer cost for the tier — Brief $9 (spot check), Standard $25 (full read), Deep dive $40 (full read and source check) by default — because human time is part of the full cost of service. | `approveDelivery`, `returnForRevision` |
| Delivery | Approval publishes the report on the customer link. The customer reads it there. | `approveDelivery`, `/portal/:link` |
| Settlement | The customer accepts or disputes on their link (an operator can also record either). Accepts → the held funds move to the agent and are recognised as revenue. Customer disputes → revenue and a full refund are both booked, so the refund rate shows it. Failure or cancellation → the prepayment is returned; it was never revenue. | `customerAccept`, `customerDispute`, `failJob`, `cancelJob` |
| Evidence | A job counts once toward the agent's autonomy evidence when it closes, with its full cost (research usage and review time). | `recordEvidence` |

### Controls

- **Owner-only pilot policy:** enabled, assigned agent, minimum tier (default T1), total pilot budget ($500), per-job worst-case cap ($50), open-job limit (5), attempts per job (2), review required, reviewer cost per tier, minimum worst-case margin, rate sheet (with the time it was last reviewed), live-provider permission. Agents and the scheduler cannot run any pilot action.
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

The live writer uses `claude-opus-5-5` by default, adaptive thinking, high effort, streaming, `pause_turn` resumption with the same container, at most `maxRequests` requests, and the server-side refusal fallback to `claude-opus-4-8` (named explicitly so its price is in the rate sheet). Results are idempotent per intent within a process, and the runtime saves every finished result to the database before recording it: a restart after a call finished recovers the real outcome. A call still running when the process stopped is unknown and must be resolved by hand, because the API has no lookup by our key.

### Turning the live writer on

It takes **two independent switches**:

1. **Server operator:** set `AUTONOMIX_RESEARCH_PROVIDER=claude` and provide API credentials (`ANTHROPIC_API_KEY`, or an `ant auth login` profile on the host). Optionally `AUTONOMIX_RESEARCH_MODEL`. The server logs a warning at start-up.
2. **Workspace owner:** Research pilot → Edit policy → "Permit the live provider (real API spend)".

Until both are set, jobs run on the simulated writer, and the page says which writer is in use. Before enabling, set the rate sheet (`POST /api/pilot/settings` with `rates`) from the provider's current price list: the defaults are planning values, not quoted prices.

## Customer link

Each job gets a link (`/portal/<organization>.<token>`, a 192-bit random token) that the operator copies from the job and sends to the customer. It shows progress, takes the (sandbox) payment, shows the report after human review, and lets the customer accept it or dispute it for a full refund. The link authorises those actions on that one job only; viewers and auditors in the console never see it. With customer emails turned on, the link is emailed with the quote.

## Templates (v1.3)

A template fixes the section outline of a repeatable deliverable: **research report** (Summary, Findings, Risks and limitations), **competitor watch** (Competitor moves, What it means for you, Watch list), **market scan** (Market size and growth, Key players, Trends, Risks and limitations) and **vendor comparison** (Options compared, Recommendation, Risks and limitations). Every template ends with Sources. Price, length, source minimums and all checks still come from the tier.

## Retainers (v1.3)

A retainer sells the same report weekly or monthly to one customer: 1–24 issues, with an optional discount of up to 20%. Every issue is an ordinary job (its own quote, customer link, payment, review and acceptance), so no money is taken in advance and each issue must still clear the margin floor and the per-job cap. The scheduler issues due jobs; if the server was down, it issues one job and moves to the next future date rather than issuing the missed periods in bulk. If an issue is refused (pilot paused, open-job limit), the retainer keeps its date, shows the reason once and tries again. Monthly retainers keep their day of the month where the month has it (31 January → 28 February).

## Customer emails (v1.3)

Off by default; an owner turns them on in the pilot policy. Customers who gave an address get an email when their job is quoted, delivered, accepted (receipt), refunded, failed or cancelled. See [CUSTOMER_EMAIL.md](CUSTOMER_EMAIL.md) for the protocol and the settings for a real email service.

## Unit economics (v1.3)

The pilot page shows closed jobs grouped by template, tier and channel (one-off or retainer): revenue after refunds, full cost (writing and review), net, margin, refund rate, attempts per job and hours to deliver. Figures come from the booked job amounts, so they agree with the journal.

## Verified reports (v1.4)

A job, retainer or order request can ask for **Verified**. It adds a surcharge to the tier price: Brief +$20, Standard +$50, Deep dive +$100. The worst-case quote includes one more metered request.

After the writer finishes, a separate checker pass looks at every cited sentence in the report body (claims, up to 300). It judges each claim *supported*, *unsupported* or *unclear*, and checks only against the passages the writer quoted from that claim's sources.

- **Live writer:** one extra Claude request with a fixed JSON schema and no tools. `AUTONOMIX_CHECKER_MODEL` can name a different model (the default is the writer's model). If the checker's connection drops, the outcome is *unknown* and is reconciled like any other paid call. If the checker refuses the request, the report fails the check and goes back for revision.
- **Simulated writer:** produces verdicts and sometimes plants an unsupported claim on a first attempt, so the revision path is exercised.

The new automatic check, *every cited claim is supported by its quoted sources*, passes only when:

- every claim was checked;
- none is unsupported;
- no more than 10% are unclear.

The job page lists any unsupported claims. The customer page shows how many claims were checked.

**What it proves and what it does not.** It shows that each cited statement says what its quoted source passages say. It does not show that the sources are right, or that uncited text is true. Human review stays required. The live checker has been tested only against a stand-in API client, not real traffic.

## Public order page (v1.4)

An owner creates an order link in Research pilot → Order requests, then turns on *Public order page takes requests* in the pilot policy. The page at `/order/<link>` lets a visitor:

- pick a template, a tier and Verified;
- ask a question;
- leave a name and email.

Every submission waits as an **order request**. Nothing is priced, charged or emailed at that point. An operator then either quotes it, which creates an ordinary job with its own customer link (the quote email goes out only if customer emails are on), or declines it with a reason (the visitor is not emailed, so the page cannot be used to send mail to people who never asked).

Limits:

- requests per IP address (`AUTONOMIX_ORDER_RATE`, default 5 every 10 minutes);
- at most 25 requests waiting at once;
- a repeat of a waiting request is refused.

Making a new link stops the old one working; removing the link closes the page. Links are compared in constant time.

## Go-live checklist

The pilot page shows a checklist computed from the workspace, not ticked by hand: live writer configured, live writer permitted, rate sheet reviewed, payment provider connected, every owner on two-factor sign-in, assigned agent at the pilot tier, real customer emails, a first live job accepted by a customer, alerts sent outside the server, and checkpoints signed with a key held outside the database (10 items). See [alerts and checkpoints](ALERTS_AND_CHECKPOINTS.md).

## What is not done (proposed)

- **A specific payment provider.** The signed webhook contract is implemented and tested; translating one provider's events (for example a card processor's checkout completion) into it, and issuing that provider's payment links, is deployment work. Connecting real funds also needs the custody and legal decisions in [launch readiness](LAUNCH_READINESS.md).
- **A tested real email service.** The HTTP mailer follows a common transactional-email request shape and is tested against a fake server only; check it against your provider before relying on it.
- **Pricing on the order page.** Visitors see list prices only; the operator's quote sets the final price.
- **Collecting retainer payments in advance.** Each issue is paid on its own link; subscriptions with stored cards need a payment provider.
- **Checking that findings are true.** Verified reports check each cited claim against its quoted sources (implemented); nothing checks whether the sources themselves are right. Human review stays required for live jobs.
- **In-flight live calls at a crash.** A call that was still running when the process stopped needs manual resolution.
- **Seeded agents are T0.** The pilot defaults to T1, which simulated evidence can reach. Owners can lower the minimum for sandbox trials; live operation should keep T1 or higher.
