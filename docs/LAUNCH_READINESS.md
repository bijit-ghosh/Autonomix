# Launch readiness

## What 1.0 establishes

A hosted, multi-user simulation platform for economically accountable agents: authenticated organizations, role-based control, a double-entry journal with tamper detection, reserve-before-dispatch execution with unknown-outcome reconciliation, earned and revocable autonomy grants, evaluated improvements with canary rollback, circuit breakers and an emergency stop. All balances and workloads are simulated. A successful simulation does not establish that an agent can earn revenue or survive economically in production.

## Hosted multi-user deployment — complete

- [x] Authentication, organizations, role-based permissions and tenant isolation on every read and mutation
- [x] Migrated schema, append-only journal/audit, backups, restore guidance
- [x] Rate limits, HttpOnly SameSite=Strict sessions, same-origin write checks, CSP and security headers, structured logs with request IDs
- [x] Container image, health/readiness checks, metrics, graceful shutdown, interrupted-write recovery
- [x] Unit, API, browser, mobile, tamper, recovery and tenant-isolation tests; dependency audit and container build in CI
- [ ] Organization-specific: TLS termination, incident runbook owners; point the alert webhook at your incident channel and hold the checkpoint signing key outside the host (both implemented in v1.4, configuration needed)

## Before connecting real workloads or funds — open (non-code decisions included)

- Choose the legal ownership and custody model; isolate signers and secrets from agents.
- Implement a live adapter that passes `adapters/execution/conformance.js`, with real idempotency keys and provider lookups.
- Add multi-currency valuation policy and reconciliation against external statements.
- Implement the truthfulness gate before any customer-facing message or commitment.
- Commission an independent security review and penetration test of the deployed configuration.
- Establish jurisdiction-appropriate legal, tax, accounting, privacy and financial-services requirements.

## Before claiming recursive self-improvement or verifiable autonomy

- Evaluate real code/prompt candidates in isolated sandboxes (1.0 evaluates bounded parameter changes).
- Anchor evidence externally; define exactly what the evidence proves.
- Demonstrate long-horizon survival with reconciled realized revenue and all operating costs.

## Release decision

1.0 is suitable for hosted production use **as a simulation, policy-design and operator-training platform**. Do not fund it or connect live adapters until the open items above are closed.
