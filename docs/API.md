# HTTP API (v1.6)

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
| POST | `/auth/login` | public, rate limited | `{email, password, code?}`. With two-factor on, a missing or wrong code returns 401 `{needsCode: true}`. `code` may be a 6-digit authenticator code or a recovery code (works once) |
| POST | `/auth/forgot` | public, rate limited | `{email}`. Emails a single-use link to choose a new password, valid for 30 minutes. Same answer whether or not the address has an account. 404 when no real email service is configured (`passwordResetByEmail` in `/auth/status` says which) |
| POST | `/auth/reset` | public, rate limited | `{token, password}` from the emailed link (the token is in the link's `#` fragment). Sets the password, signs the person out everywhere and retires the link; returns `{twoFactor}`. Two-factor sign-in stays on |
| POST | `/auth/logout` | any | Ends the session |
| POST | `/auth/password` | any user | `{current, next}`; ends all sessions |
| POST | `/auth/2fa/setup` | any user (not API keys) | Returns `{secret, uri}` for an authenticator app; nothing changes until enabled |
| POST | `/auth/2fa/enable` | any user | `{code}` from the app; turns two-factor sign-in on and returns `{user, recoveryCodes}`: ten single-use codes, shown once |
| POST | `/auth/2fa/recovery-codes` | any user (not API keys) | `{password}`; returns ten new recovery codes and retires the old ones |
| POST | `/auth/2fa/disable` | any user | `{password, code}`; also removes recovery codes |
| GET | `/auth/sessions` | any user (not API keys) | Your active sign-ins: `{sessions: [{id, current, createdAt, lastSeenAt, expiresAt, userAgent, ip}]}` |
| POST | `/auth/sessions/end-others` | any user (not API keys) | Signs out every other session of yours; returns `{ended}` |
| POST | `/auth/sessions/:id/end` | any user (not API keys) | Signs out one of your other sessions; the one in use cannot be ended here |

Every sign-in and membership change below (two-factor on or off, recovery codes, sessions ended, password changes and resets, members added, roles, disabling, API keys) is written to the hash-chained audit log as a `security` record. Secrets are never recorded.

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
| GET | `/pilot` | viewer | Pilot policy and totals, tier price list, which writer jobs will use (`provider`), `payments` (`simulated` or `provider`), `mail` (`{adapter, live, host, publicUrl}`) and the computed go-live `readiness` checklist |
| POST | `/pilot/settings` | owner | Any of `{enabled, agentId, minTier, totalBudget, maxJobCost, maxOpenJobs, maxAttempts, requireReview, reviewCosts: {brief?, standard?, deep?}, minMargin, liveProviderAllowed, notifyCustomers, rates}`. `reviewCost` (one value for every tier) is still accepted. Saving `rates` records `ratesReviewedAt` |
| GET | `/jobs` | viewer | Jobs without report text |
| GET | `/jobs/:id` | viewer | One job with report text, checks and history |
| GET | `/jobs/:id/report.md` | viewer | Report download |
| POST | `/jobs` | operator | `{customer, customerEmail?, brief: {question, tier?, template?, audience?, scope?, sections?}}` (`template`: `report`, `competitor`, `market` or `vendor`) quotes a job and issues its customer link. Refused (409) below the pilot's minimum worst-case margin |
| POST | `/jobs/:id/fund` | operator | `{paymentRef, amount?}` records the prepayment (held as a liability) |
| POST | `/jobs/:id/produce` | operator | Reserves the worst case and runs one production attempt |
| POST | `/jobs/:id/approve` · `/revise` | operator | Human review; `/revise` takes `{note}`. Each decision charges the reviewer cost |
| POST | `/jobs/:id/accept` · `/dispute` | operator | Recognise revenue, or `{reason}` refund in full |
| POST | `/jobs/:id/cancel` | operator | `{reason}`; returns any held prepayment |
| POST | `/retainers` | operator | `{customer, customerEmail?, brief, cadence: weekly\|monthly, issues: 1–24, discount?: 0–20, firstAt?}` creates a retainer and issues the first job if due (201) |
| POST | `/retainers/issue` | operator | Issues every due retainer job now (the scheduler also does this) |
| POST | `/retainers/:id/pause` · `/resume` · `/cancel` | operator | Resuming never back-fills missed periods; cancelling leaves open jobs running |
| POST | `/messages/send` | operator | Sends queued customer emails now (normally automatic) |
| POST | `/messages/:id/resolve` | operator | `{outcome}`: for an unknown message `sent`, `resend` or `drop`; for a failed or blocked one `resend` or `drop` |
| POST | `/intents/:id/resolve` | owner | `{outcome, actualCost, evidence}` resolves an unknown outcome from provider records |

`/state` also carries `templates`, `cadences`, `retainers` (with `monthlyValue`), `outbox` (customer messages; the link secret is never stored in them) and `pilot.economics` (`byTier`, `byTemplate`, `byChannel`) and `pilot.monthlyRecurring`.

`/state` carries jobs without report text (`report.hasText` says whether text is stored). `job.portal.link` is the customer link path segment, shown to operators and owners only (`null` for viewers and auditors).

## Customer link (public, one job per link)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/portal/:link` | Job status, price, payment and delivery state; the report once delivered |
| POST | `/portal/:link/pay` | Sandbox only (no webhook secret configured): simulated payment through the same code path as the webhook |
| POST | `/portal/:link/accept` | Customer accepts the delivered report; revenue is recognised |
| POST | `/portal/:link/dispute` | `{reason}`; full refund |

The browser page is `/portal/:link`. A link authorises only these actions on its one job; an unknown link returns 404.

## Public order page

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/order/:link` | Organization name, whether the page takes requests, templates and tiers with list prices and the Verified surcharge |
| POST | `/order/:link` | `{customer, email, question, scope?, audience?, template, tier, factCheck}` → `201 {number, message}`. 404 for an unknown link, 409 when the page is closed or the request repeats a waiting one, 429 when rate limited or 25 requests are waiting |

The browser page is `/order/:link`. Operator routes for requests:

| Method | Path | Role | Purpose |
| --- | --- | --- | --- |
| POST | `/pilot/order-link` | owner | Create or replace the order link; `{remove: true}` removes it |
| POST | `/inquiries/:id/quote` | operator | Quote the request as a new job with its own customer link |
| POST | `/inquiries/:id/decline` | operator | `{reason}`; the visitor is not emailed |

## Payment webhook

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/webhooks/payments` | `Autonomix-Signature` HMAC (see [PAYMENTS.md](PAYMENTS.md)) | `payment.succeeded` funds the referenced job once; retries are acknowledged with `duplicate: true` |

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
| POST | `/users/:id/reset-password` | owner (not API keys) | Issues a one-time temporary password and signs the person out everywhere; not for yourself |
| POST | `/users/:id/reset-2fa` | owner (not API keys) | For a lost authenticator and recovery codes: removes two-factor and signs the person out everywhere; not for yourself |
| GET/POST | `/api-keys` | owner | List / create `{name, role}` (key shown once) |
| POST | `/api-keys/:id/revoke` | owner | Revoke |
| GET | `/backup` | owner | Consistent SQLite snapshot download |
| GET | `/metrics` | auditor or metrics token | Prometheus text format |
| GET | `/alerts` | viewer | Current alerts, recent alert history and where alerts are sent |
| GET | `/checkpoints` | auditor | Signed checkpoints, the signing public key (or null) and where they are published |
| POST | `/checkpoints` | owner | Write a checkpoint now (refused if the chains do not verify) |

Example:

```sh
curl -X POST https://autonomix.example.com/api/simulate \
  -H "Authorization: Bearer $AUTONOMIX_API_KEY" \
  -H 'Content-Type: application/json' -d '{"scenario":"cost-spike","cycles":5}'
```

The API is unversioned within 1.x; breaking changes will add a version prefix.
