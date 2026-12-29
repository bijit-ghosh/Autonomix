# Contributing to Autonomix

Thanks for helping. Autonomix moves money (simulated by default) and grants permissions, so a few rules matter more here than in most projects. This page covers setup, the rules, and how to get a change merged.

## Set up

```bash
nvm use            # Node.js 24, from .nvmrc
npm ci
npm run dev        # console on :3000, API on :3001
```

Read [repository structure](docs/REPOSITORY_STRUCTURE.md), [architecture](docs/ARCHITECTURE.md) (or step through the [interactive diagrams](docs/diagrams/README.md)) and [how it works](docs/HOW_IT_WORKS.md) first. [AGENTS.md](AGENTS.md) holds the binding rules for every contributor, human or AI.

## Where code goes

| Change | Put it in | Never |
| --- | --- | --- |
| A business rule, price, limit or check | `core/` (pure; inject clock and IDs) | Import SDKs, `fs`, HTTP, databases or `Date.now()` into `core/` |
| A provider integration | `adapters/<kind>/`, behind a port, with a simulated twin | Call a provider from a route or from `core/` |
| An HTTP route | `server/app.js`, role-checked, calling one store action | Change money outside a store action |
| Scheduling or an external call | `server/runtime.js`: reserve → dispatch → save → record | Call an adapter inside a database transaction |
| UI | `src/` | Hide or soften the simulation labels |

## The money and permission rules

- Amounts are integers (cents). Every journal entry balances per asset. Fix mistakes with reversals, never by editing rows.
- Every external effect needs policy authorization. A paid effect needs a durable reservation **before** dispatch; record actual cost from usage, not from the reservation.
- An outcome you cannot confirm is *unknown*: hold the reservation and reconcile. A database rollback does not undo a payment, a model call or an email.
- Agents cannot change their own policy, signer, evaluator or grants. Eligibility is not authorization.
- Label every feature as **implemented** or **proposed**. Never connect live funds as a side effect of a change.

## Before you open a pull request

```bash
npm run lint
```

```bash
npm run coverage
```

```bash
npm run build
```

```bash
npx playwright install chromium && npm run test:e2e
```

- Add tests for new rules, especially the rejection paths: a refused quote, a breached cap, a forged webhook, a role that must not pass.
- Keep existing API behaviour, or document the change in [API.md](docs/API.md) and the [changelog](CHANGELOG.md). Every route needs a row in `API.md`; then run `npm run openapi`.
- Coverage must stay above the floor (95% lines, 80% branches, 88% functions).
- Schema changes go in a new numbered migration in `sqlite-store.js`, with an upgrade test from the previous version.
- Update the docs your change makes untrue. Architecture diagrams use the pinned diagram-design skill (see AGENTS.md).
- Never commit credentials, private keys, `.env` files, databases, `dist/`, `node_modules/` or customer data.

## Pull requests

Use a feature branch. Fill in the pull request template: what changes, its money and permission impact, and how you validated it. CI must pass (audit, unit and API tests, build, browser tests, container health check). Keep commits reviewable, and do not force-push shared history.

## Reporting

Bugs and ideas go in issues (use the forms). Security problems go to a private advisory; see [SECURITY.md](SECURITY.md). Everyone follows the [code of conduct](CODE_OF_CONDUCT.md).
