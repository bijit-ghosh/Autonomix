# Autonomix contributor rules

Read README.md, docs/OBJECTIVE.md, docs/ARCHITECTURE.md and docs/PROGRESSIVE_AUTONOMY.md before changing runtime semantics.

## Boundaries

- `core/` is provider-independent domain logic. Do not import SDKs, databases, HTTP clients, filesystem or process APIs. Inject clock and ID sources. Do not use network or wall-clock globals in domain decisions.
- `adapters/` implements integrations; `server/` composes the application and exposes HTTP. Existing compatibility exports preserve callers.
- Every future external effect must pass policy authorization. Paid effects require a durable reservation before dispatch; actual expense is recorded from usage/settlement, not from reservation alone.
- Agents cannot change their own policy, signer, evaluator or grants. Eligibility is not authorization. Simulation results never establish live commercial competence.
- Preserve integer asset units, capital reconciliation and atomic rejection. Future journals must balance per asset; corrections use reversals.
- Unknown external outcomes require reconciliation. Never pretend a database rollback undoes a payment or message.
- Label implemented features and proposed designs explicitly. Never connect live funds as a side effect of a documentation or simulation change.

## Validation

Run `npm test`, `npm run build`, and `npm run test:e2e` for runtime changes. Browser tests require installed Chromium (`npx playwright install chromium`). Add meaningful tests for economic or permission rules and retain existing API behavior during migrations. Do not commit databases, credentials, build outputs or node_modules.

Commit and push validated milestones within the user's authorized scope. Preserve shared history; use feature branches for subsequent independent work.
