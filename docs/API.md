# HTTP API (v1.0)

All routes are under `/api`. Money fields are integer USD cents. Mutations return the full presented workspace state unless noted. Errors return `{ "error": "message", "requestId": "…" }` (plus `details` for refused grants) with an appropriate status: 400 invalid input, 401 unauthenticated, 403 forbidden role or cross-origin write, 404 unknown resource, 409 invalid state transition, 413 oversized body (32 KiB limit), 423 workspace frozen, 429 rate limited.

## Authentication

Browser sessions use an `HttpOnly`, `SameSite=Strict` cookie (`Secure` when `AUTONOMIX_SECURE_COOKIES=true`). Integrations send `Authorization: Bearer axk_…` API keys. Cross-origin browser writes are rejected. Roles are ordered **viewer < auditor < operator < owner**; API keys can be at most operator.

| Method | Path | Role | Purpose |
| --- | --- | --- | --- |
| GET | `/health` | public | Liveness, version, `mode: simulation` |
| GET | `/ready` | public | Database readiness; adapter name; `liveAdapters: false` |
| GET | `/auth/status` | public | `needsSetup`, signup flag, current user and organization |
| POST | `/auth/setup` | public, once | `{email, password, name?, orgName?}` creates the first owner + workspace |
| POST | `/auth/register` | public if `AUTONOMIX_ALLOW_SIGNUP=true` | New organization (tenant) and owner |
| POST | `/auth/login` | public, rate limited | `{email, password}` |
| POST | `/auth/logout` | any | Ends the session |
| POST | `/auth/password` | any user | `{current, next}`; ends all sessions |

## Workspace and operations

| Method | Path | Role | Body / purpose |
| --- | --- | --- | --- |
| GET | `/state` | viewer | Agents (with autonomy report), treasury, accounts, ledger tail, intents, grants, proposals, contracts, events, summary |
| GET | `/scenarios` | viewer | Market scenarios |
| POST | `/agents` | owner | `{name, strategy, budget, dailyLimit}` |
| POST | `/agents/:id/pause` · `/resume` | operator | Pause or resume |
| POST | `/agents/:id/allocate` · `/withdraw` | owner | `{amount}` treasury ↔ agent transfer |
| POST | `/agents/:id/adjust` | owner | `{amount, memo}` reversible manual correction |
| POST | `/agents/:id/rollback` | operator | Restore the previous behavior version (as a new version) |
| GET | `/agents/:id/autonomy` | viewer | Evaluator report: decision, eligible/authorized tier, evidence, reasons |
| POST | `/agents/:id/grants` | owner | `{toTier, expiresInDays?}`; refused (409 with `details.report`) unless the evaluator returns `promote` |
| POST | `/grants/:id/revoke` | owner | `{reason?}` |
| POST | `/simulate` | operator | `{scenario?, cycles? (1–50)}` runs full intent cycles |
| POST | `/reconcile` | operator | Looks up every unknown outcome with the adapter |
| POST | `/proposals` | operator | `{agentId, title, description?, priceFactor?, costFactor?, qualityDelta?}` |
| POST | `/proposals/:id/evaluate` · `/approve` · `/reject` | operator | Approval requires a passing evaluation; deploys a canary |
| POST | `/settings` | owner | Any of `{reserveFloor, dailySpendLimit, maxUnknownExposure, cyclesPerDay, autopilotEnabled, autopilotIntervalSec}` |
| POST | `/freeze` | operator | `{reason?}` emergency stop |
| POST | `/unfreeze` | owner | `{reason}` required |
| POST | `/treasury/fund` | owner | `{amount, memo?}` owner capital (equity, not revenue) |
| POST | `/journal/:entryId/reverse` | owner | Reverse a manual adjustment or capital injection |
| POST | `/contracts` | owner | `{parentId, childId, amount, deliverable, deadlineCycles?}` escrowed subcontract |
| POST | `/contracts/:id/accept` · `/dispute` | owner | Release to child or return to parent |
| POST | `/benchmarks` | operator | `{shock, cycles, seeds}`; returns results, does not change state |

## Research-report pilot

| Method | Path | Role | Body / purpose |
| --- | --- | --- | --- |
| GET | `/pilot` | viewer | Pilot policy and totals, tier price list, and which writer jobs will use (`provider.writer`, `live`, `liveConfigured`, `model`) |
| POST | `/pilot/settings` | owner | Any of `{enabled, agentId, minTier, totalBudget, maxJobCost, maxOpenJobs, maxAttempts, requireReview, reviewCost, liveProviderAllowed, rates}` |
| GET | `/jobs` | viewer | Jobs without report text |
| GET | `/jobs/:id` | viewer | One job with report text, checks and history |
| GET | `/jobs/:id/report.md` | viewer | Report download |
| POST | `/jobs` | operator | `{customer, brief: {question, tier?, audience?, scope?, sections?}}` quotes a job |
| POST | `/jobs/:id/fund` | operator | `{paymentRef, amount?}` records the prepayment (held as a liability) |
| POST | `/jobs/:id/produce` | operator | Reserves the worst case and runs one production attempt |
| POST | `/jobs/:id/approve` · `/revise` | operator | Human review; `/revise` takes `{note}`. Each decision charges the reviewer cost |
| POST | `/jobs/:id/accept` · `/dispute` | operator | Recognise revenue, or `{reason}` refund in full |
| POST | `/jobs/:id/cancel` | operator | `{reason}`; returns any held prepayment |
| POST | `/intents/:id/resolve` | owner | `{outcome, actualCost, evidence}` resolves an unknown outcome from provider records |

`/state` carries jobs without report text (`report.hasText` says whether text is stored).

## Ledger, audit and administration

| Method | Path | Role | Purpose |
| --- | --- | --- | --- |
| GET | `/journal?limit&offset&agentId` | viewer | Paged journal entries with hashes |
| GET | `/journal/export.csv` | auditor | Line-level debit/credit export (formula-injection safe) |
| GET | `/audit?limit&offset` | auditor | Hash-chained audit records |
| GET | `/audit/verify` | auditor | Recompute both chains and rebuild balances from the journal |
| GET | `/audit/export.json` | auditor | Evidence bundle: verification, audit log, journal |
| GET/POST | `/users` | owner | List / invite `{email, name?, role}` (returns a one-time temporary password) |
| PATCH | `/users/:id` | owner | `{role?, disabled?}`; cannot change yourself; one active owner minimum |
| GET/POST | `/api-keys` | owner | List / create `{name, role}` (key shown once) |
| POST | `/api-keys/:id/revoke` | owner | Revoke |
| GET | `/backup` | owner | Consistent SQLite snapshot download |
| GET | `/metrics` | auditor or metrics token | Prometheus text format |

Example:

```sh
curl -X POST https://autonomix.example.com/api/simulate \
  -H "Authorization: Bearer $AUTONOMIX_API_KEY" \
  -H 'Content-Type: application/json' -d '{"scenario":"cost-spike","cycles":5}'
```

The API is unversioned within 1.x; breaking changes will add a version prefix.
