# Sandbox HTTP API

The API is unauthenticated and intended for a single-operator local sandbox. Money fields are integer cents, not floating-point dollars. Successful mutations return the entire updated state. Errors return `{ "error": "message" }` with an appropriate HTTP status.

| Method | Path | Request body / purpose |
| --- | --- | --- |
| GET | `/api/health` | Liveness and simulation mode |
| GET | `/api/state` | Agents, treasury, settings, ledger, proposals, events, tick and summary |
| POST | `/api/agents` | `{name, strategy, budget, dailyLimit}` |
| POST | `/api/agents/:id/pause` | Pause agent |
| POST | `/api/agents/:id/resume` | Resume agent |
| POST | `/api/freeze` | Operator emergency stop: rejects simulation and allocation until lifted (409 if already frozen) |
| POST | `/api/unfreeze` | Lift the emergency stop |
| POST | `/api/simulate` | Attempt one cycle for each active agent. Optional body `{"scenario":"normal"|"downturn"}`. `downturn` cuts revenue to 20% and doubles expenses; an agent with 3 consecutive loss-making cycles is paused automatically and its autonomy label drops by one (minimum 0). |
| POST | `/api/proposals/:id/approve` | Apply bounded simulated improvement once |
| POST | `/api/proposals/:id/reject` | Reject pending proposal |
| POST | `/api/settings` | `{reserveFloor, dailySpendLimit}`; both required |

Example: allocate $1,000 with a $100 daily cap:

```sh
curl -X POST http://localhost:3000/api/agents \
  -H 'Content-Type: application/json' \
  -d '{"name":"Orion","strategy":"Data analysis","budget":100000,"dailyLimit":10000}'
```

Amounts must be safe integers within configured input bounds. Names are 1–60 characters and strategies 1–160 characters after trimming. Invalid inputs return 400, unknown resources 404, repeated state transitions 409, and oversized JSON requests 413. JSON bodies are limited to 16 KiB. Writes with a supplied Origin from a different host are rejected with 403; this does not replace authentication or comprehensive CSRF protection.

There is no API versioning, pagination, idempotency key support, tenant isolation, or external execution API yet. These are production evolution requirements, not supported contracts.
