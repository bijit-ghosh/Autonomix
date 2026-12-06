# Launch readiness

## What this version establishes

The first build demonstrates a persisted sandbox for economic-agent operations: agent configuration, modeled revenue and costs, treasury visibility, pause/resume controls, and operator-reviewed improvement proposals. All balances and workload results are simulated. A successful simulation does not establish that an agent can earn revenue, survive economically, or improve itself in production.

## Before a hosted multi-user beta

- Add authentication, organization membership, role-based permissions, and tenant isolation to every read and mutation. Require stronger authorization for budgets and approvals.
- Evolve the transactional SQLite snapshot into a normalized multi-tenant data model with migrations, backups, restoration drills, and per-tenant data retention/deletion policies. Validate the database topology for the intended deployment.
- Add request limits, secure session handling, appropriate CSRF protection, deployment origin policy, and structured security logging.
- Define deployment configuration, secret management, HTTPS, health/readiness checks, monitoring, alerts, and incident response. Test restart and interrupted-write recovery.
- Extend automated coverage across API contracts, browser workflows, accessibility, mobile layouts, concurrent mutations, and recovery paths. Run dependency and security checks in CI.
- Clearly present simulation mode and data provenance throughout onboarding and exports. Explain what an approval permits and what it cannot do.

## Before connecting real workloads or funds

- Implement real revenue and compute connectors with scoped credentials, sandbox accounts, idempotency, explicit timeouts, retries, and reconciliation. Record gross revenue, fees, refunds, liabilities, and settled cash separately.
- Build a double-entry transactional ledger with immutable entries, reservations for in-flight spending, reconciliation against external statements, and operator-visible discrepancies.
- Choose the legal ownership and custody model. Isolate signers and secrets from agents; enforce per-transaction and aggregate caps, destination allowlists, reserve policies, human approval thresholds, and an emergency stop outside the agent runtime.
- Model correlated failures, delayed receipts, unexpected bills, fees, chargebacks, and negative unit economics. Never count expected revenue as spendable settled cash.
- Establish jurisdiction-appropriate legal, tax, accounting, privacy, and financial-services requirements for the actual product and customers.
- Define honest external communication requirements: identity, authorization, provenance, factual verification, and a human escalation path. Test these before allowing agents to contact customers or make commitments.

## Before claiming recursive self-improvement or verifiable autonomy

- Isolate candidate execution from production permissions, funds, secrets, and evaluation infrastructure.
- Version code, prompts, model configuration, tool permissions, and datasets. Evaluate economic performance and safety against held-out benchmarks and adversarial cases.
- Use explicit promotion criteria, independent review for permission escalation, staged deployment, spending-limited canaries, and tested rollback. Prevent agents from changing their own governing policies.
- Produce tamper-evident, reproducible execution evidence and clearly define what that evidence proves. A mutable activity feed alone does not establish verifiability.
- Demonstrate long-horizon survival with reconciled realized revenue and all operating costs before making self-sustaining claims.

## Release decision

This build is suitable for local product evaluation with simulated balances. Public production readiness requires closing the relevant gates above and independently validating the deployed configuration. Do not fund it or entrust it with unattended external execution in its current form.
