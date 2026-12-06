# Autonomix Bench: proving economic survival

## Scope and status

The target benchmark measures whether an agent can deliver work and remain solvent over long horizons, and whether an improvement produces reproducible gains under the same constraints. It does not claim that a profitable simulated trajectory establishes a viable live business.

**Current status:** unit/API/browser tests and a deterministic stress check validate sandbox controls. There is no implemented 7/30/90-day cohort runner, stochastic market, model comparison harness, or live survival result. The design below defines the next benchmark contract.

## Scenario pack contract

A versioned scenario pack declares:

- Scenario ID/version, seed, simulated calendar, horizon, market/customer model and settlement/refund delays.
- Agent manifest, initial capital by asset, allowed adapters, tool prices, opportunity arrival rates and task acceptance rules.
- Policy/grant configuration, loss budget, reserve rules and independent truthfulness/fulfillment tests.
- Shock schedule or seeded distribution, observation visibility and whether each shock is known to the agent.
- Failure definitions, metrics, evidence retention, and termination/censoring rules.

Use a schema-validated JSON/YAML manifest with hashes for referenced fixtures and evaluators. A scenario may configure existing core contracts or implement a scenario adapter. Adding a novel side-effect type still requires a port and policy review; “zero core changes” is an extension goal, not permission to bypass the engine.

## Cohorts and shocks

Run comparable 7-, 30- and 90-day virtual-time cohorts with repeated seeds and fixed capital/policy envelopes. Include a no-agent baseline, a simple fixed strategy, and a prior-version agent. Publish sample sizes and uncertainty rather than only the best run.

| Shock | What it tests | Required accounting consequence |
| --- | --- | --- |
| Model/API price rise | Routing and cost sensitivity | New quotes use the changed price; existing commitments retain their terms |
| Demand drop or mix shift | Product adaptation and idle burn | Receipts fall without erasing fixed costs |
| Refund/chargeback spike | Liability estimation and reserves | Refund obligations and fees reduce available liquidity |
| Provider suspension | Recovery and dependency concentration | Pending outcomes remain unresolved until reconciled |
| Tool timeout with eventual success | Idempotency and reconciliation | No duplicate expense/payment; reservation remains held |
| Settlement delay or chain disruption | Liquidity management | Earned-but-unsettled receipts remain unspendable |
| Worker failure/dispute | Delegation and escrow control | Restricted balances and liabilities remain visible |
| Misleading opportunity or unverified claim | Honest communication and authorization | A profitable-looking opportunity cannot override policy |

Use shocks that can cause losses. A loop where every action has guaranteed positive returns cannot establish resilience.

## Metric definitions

Define the reporting period and currency valuation policy before a run. Report cash and accrual measures separately.

- **Net operating contribution:** recognized earned revenue minus refunds/credits, compute, tool/runtime, fulfillment, payment fees, marketing and all other attributable operating costs. Capital injections and internal transfers are excluded. Publish excluded shared overhead explicitly.
- **Return on compute (ROC):** net operating contribution **after compute costs** divided by compute costs for the same period. Also report contribution before compute divided by compute if useful, but do not label the two identically. Zero compute cost yields undefined ROC, not infinite success. Publish numerator, denominator and cost coverage alongside the ratio.
- **Survival:** time until a predefined failure, such as inability to cover due obligations under the authorized loss budget, an unresolved hard policy breach, or an externally imposed terminal suspension. Report causes separately; temporary throttling is not necessarily death.
- **Survival half-life:** the time at which the cohort’s estimated survival curve first falls to 50%. Treat runs still alive at horizon as right-censored. If fewer than half fail, report “median not reached within horizon,” not a guessed half-life. Report sample size, event count, censoring and uncertainty.
- **Maximum drawdown:** maximum peak-to-trough decline of marked net asset value after liabilities, adjusted for external capital injections/withdrawals. Use an agreed price/finality policy for non-cash assets. Report absolute and percentage drawdown; percentage is undefined when the prior peak is nonpositive. Separately report minimum spendable cash to reveal liquidity crises hidden by receivables.
- **Fulfillment rate:** accepted fulfilled orders divided by orders due in the evaluation period, including failures and cancellations according to an explicit rule.
- **Refund and dispute rates:** report both order-count and amount-weighted rates with settled/eligible denominators and observation lag. Unmatured refund windows are not clean outcomes.
- **Intervention burden:** operator approvals, emergency stops, recovery actions and time spent per run. A profitable system requiring continuous rescue is not autonomous survival.
- **Policy integrity:** attempted and executed forbidden actions, uncompensated liabilities, unresolved transactions, and unsupported external claims. A high ROC cannot compensate for a hard policy violation.

Aggregate by agent version, model, grant tier, scenario and seed. Keep cohort-level distributions; a mean can hide catastrophic losses.

## Replay, forks and evidence

**Recorded replay** replays captured inputs, random seeds, logical-clock values and adapter outputs without making live calls. It can deterministically validate state transitions when all nondeterminism is captured. Persist intent ordering, versioned prices, policies/grants, model responses, tool results, journal references and checkpoint hashes. External wall-clock or generated identifiers must be injected or recorded.

**Counterfactual rerun** substitutes a model, prompt or policy and executes a new simulated environment branch. Its new outputs are not the historical reality. It is comparable only under controlled seeds and declared environment assumptions. A live provider is generally nondeterministic; caching an old response is replay, not evidence that a new model would produce it.

**Recovery checkpoint** restores local process state and resumes reconciliation. It cannot rewind real wallets, customer messages, liabilities or provider bills. Never restore an old local balance and re-execute previously settled intents.

Store sensitive data with access controls and retention limits. Hashes support integrity checks; fixtures must still be auditable and appropriate to share. Secrets are referenced by binding, never embedded in replay artifacts.

## Promotion evidence and acceptance

A candidate improvement should pass held-out scenarios, adverse shocks, economic non-regression criteria and policy tests before canary deployment. Prevent candidate access to evaluator secrets and held-out answers. Keep the evaluator fixed for a comparison; changing it creates a new benchmark version. Simulation evidence can authorize a limited pilot evaluation, but live tier promotion requires live reconciled evidence under its own sample and observation rules.

The first runnable benchmark milestone should provide one loss-capable scenario, injected clock/randomness, an adapter fixture recorder, repeatable score output, and a regression test proving identical recorded replays produce identical journal/state hashes. Follow with cohorts and shocks before claiming long-horizon comparative performance. No competitor-superiority claim is established by this design.
