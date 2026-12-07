# Security policy

Autonomix is a local simulation sandbox. It has no authentication, holds no funds and executes no model-generated code. Do not expose it to untrusted networks.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting on this repository (Security tab, "Report a vulnerability"). Do not open a public issue for a vulnerability. Include the commit, steps to reproduce and the impact you observed.

## Scope and defaults

- The server binds to `127.0.0.1` unless `HOST` is set. Setting `HOST=0.0.0.0` exposes an unauthenticated API.
- Cross-origin browser writes are rejected by an Origin and Host check. This is a sandbox control, not an authentication system.
- Responses carry a content security policy and related headers; API responses are not cacheable.
- The operator emergency stop (`POST /api/freeze`) halts simulated spending and allocation. It runs inside the same process as the agents, so it is not an out-of-band control.

## Out of scope until the target runtime exists

Live payments, signing keys, tenant isolation and external connectors are design only. See [launch readiness](docs/LAUNCH_READINESS.md) for the gates that apply before any of them ship.
