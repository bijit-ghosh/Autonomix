# Security policy

Autonomix handles money, permissions and audit evidence, so we take reports seriously.

## Reporting a vulnerability

**Please do not open a public issue.** Report privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability** (private security advisory). Include:

- what an attacker can do, and what they need first (an account, a role, a customer link);
- steps to reproduce, ideally against a fresh local install (`npm run dev`);
- the version (`GET /api/health` returns it) and any configuration that matters.

We aim to acknowledge a report within 3 working days and to agree a fix and disclosure date with you. We credit reporters in the changelog unless you prefer otherwise.

## Supported versions

| Version | Supported |
| --- | --- |
| 1.5.x | Yes |
| < 1.5 | No: please upgrade (databases migrate in place) |

## Scope

In scope: the HTTP API, authentication and roles, customer links and the order page, the payment and alert webhooks, ledger and reservation invariants, the audit chain and checkpoints, and anything that lets money move or permissions widen without authorization.

Out of scope: problems that need an owner's own credentials or server access, denial of service by volume against a self-hosted instance, and findings in dependencies with no reachable path in Autonomix (report those upstream).

## How Autonomix is designed to fail safely

The [threat model](docs/THREAT_MODEL.md) lists assets, attackers and controls. In short:

- Simulation is the default. Live writers, payments, email and alerts each need an explicit server setting.
- Passwords use scrypt. Sessions are HTTP-only cookies that each person can review and end. Two-factor sign-in has single-use recovery codes. API keys and recovery codes are stored hashed.
- Every sign-in and membership change (members, roles, resets, two-factor, API keys) is written to the hash-chained audit log.
- CodeQL scans every change; Dependabot keeps dependencies current.
- Every route checks the caller's role. Customer and order links are random 192-bit tokens compared in constant time.
- Webhooks are HMAC-signed with a timestamp. Security headers include a strict content security policy.
- The journal, audit log and checkpoints are append-only (database triggers) and hash-chained. Checkpoints are signed with an Ed25519 key that never enters the database.
- Agents cannot change their own policy, signer, evaluator or grants.
