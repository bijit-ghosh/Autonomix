# Threat model (v1.6)

This lists what Autonomix protects, from whom, and how. Controls marked **implemented** are in the code and tested; **gap** marks known limits.

## Assets

1. **Money and its records:** treasury, agent balances, reservations, customer funds held, the journal.
2. **Permissions:** roles, API keys, autonomy grants, the pilot policy, the live-provider switch.
3. **Evidence:** the audit log, checkpoints, evidence exports.
4. **Customer data:** names, emails, questions and reports.
5. **Secrets:** API credentials, webhook secrets, the checkpoint signing key.

## Trust boundaries

| Boundary | Crossing | Control |
| --- | --- | --- |
| Browser → API | Sessions, API keys | Role checked on every route; HTTP-only, same-site cookies; CSP and security headers; rate limits (**implemented**) |
| Public link → API | Customer link, order page | Random 192-bit tokens compared in constant time; a link acts on its one job; order requests capped and rate limited (**implemented**) |
| Provider → API | Payment webhook | HMAC with a timestamp; amount and job checked; replays acknowledged without a second effect (**implemented**) |
| Runtime → outside | Model calls, email, alerts | Reservation before dispatch; re-check of freeze and grants at dispatch; unknown outcomes held (**implemented**) |
| Agent → control plane | Policy, grants, evaluator | Agents have no route to change them; grants are owner-signed and version-bound (**implemented**) |
| Database → auditor | Exported history | Hash chains plus Ed25519-signed checkpoints, key outside the database; offline verifier (**implemented**) |

## Threats and responses

| Threat | Response |
| --- | --- |
| Stolen session or password | scrypt hashes, two-factor sign-in with single-use recovery codes (stored as hashes), login rate limit; each person sees their sign-ins and can end the others; owners can reset another member's password or two-factor; password reset by email uses single-use, 30-minute links stored as hashes, answers identically for unknown addresses, is rate limited per address and per sender, never bypasses two-factor, and keeps the token in the link's fragment so it never reaches server logs; every such change is in the audit chain. **Gap:** no single sign-on; a sole owner who loses everything needs a backup restore. |
| Leaked customer link | Acts on one job only; the link can pay, accept or dispute but not read other jobs or change prices. Rotate by cancelling and re-quoting. |
| Forged payment event | Rejected without the shared secret; wrong amounts and late payments refused. |
| Spam through the order page | No email is sent before an operator quotes; per-IP limit; at most 25 requests waiting; duplicates refused. |
| Runaway spend | Worst-case reservation, per-job, agent, workspace and pilot caps, margin floor, circuit breakers, emergency stop, pilot auto-pause on overrun. |
| Double spend after a crash | Results are saved before recording; in-flight calls become unknown, never retried blindly. |
| An agent widening its own power | No API path exists; permission matrix in `core/permissions.js` is tested. |
| A rogue owner quietly granting access | Adding members, role changes, resets and API keys are written to the hash-chained audit log, which is covered by signed checkpoints, so they cannot be removed later without detection. |
| Operator rewriting history | Append-only triggers, hash chains, signed checkpoints published outside. **Gap:** an operator who controls the server, the key and the only published copy can still withhold checkpoints; a public timestamping service would close this. |
| Prompt injection through sources | Fact check and human review before delivery; the writer has no tools that move money or change permissions. **Gap:** checks cannot prove sources are true. |
| Secret exposure | Secrets come from the environment and are never stored in the database or logs; email text never contains customer-link secrets. |
| Dependency compromise | `npm audit` in CI, lockfile, Dependabot updates. |

## Out of scope

Host and network security of a self-hosted server, denial of service by volume, and the legal and custody questions in [launch readiness](LAUNCH_READINESS.md).
