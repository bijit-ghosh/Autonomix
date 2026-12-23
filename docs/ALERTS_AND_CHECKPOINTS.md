# Alerts and signed checkpoints (v1.4)

Both are **implemented**. Both work without any settings: alerts show in the console and checkpoints are written to the database. Two optional settings send them outside the server, which is where they become useful against a compromised or careless operator.

## Alerts

`core/alerts.js` works out alerts from the workspace state at a given time. Nothing is ticked by hand, and an alert clears by itself once its cause is gone.

| Alert | Severity | Opens when |
| --- | --- | --- |
| Ledger out of balance | critical | The trial balance does not hold |
| Emergency stop is on | critical | The workspace is frozen |
| Outcome unknown | warning | A paid call is unknown and its worst case is still reserved |
| Pilot budget overrun | critical | Committed spend passed the pilot budget and the pilot paused itself |
| Pilot budget at 80% | warning | Committed spend reached 80% of the pilot budget |
| Agent circuit breaker | warning / critical | An agent's breaker is in *restricted* or *frozen* |
| Customer email unknown / failed / blocked | warning | An email needs a person's decision |
| Review overdue | warning | A report has waited more than 24 hours for review |
| Retainer issue blocked | warning | A due retainer issue could not be quoted |
| Order requests waiting | info | New requests from the public order page |

The Overview page shows current alerts with a link to the right page. `GET /api/alerts` returns current alerts, recent history and where they are sent.

### Sending alerts to your incident channel

Set `AUTONOMIX_ALERT_WEBHOOK_URL` (HTTPS) and, ideally, `AUTONOMIX_ALERT_WEBHOOK_SECRET`. The scheduler checks every 30 seconds. When an alert opens or clears, it posts JSON:

```json
{ "type": "alert.opened", "orgId": "…", "workspace": "Northstar Research", "at": "2026-12-23T10:00:00.000Z",
  "alert": { "key": "frozen:…", "severity": "critical", "area": "workspace", "title": "Emergency stop is on", "detail": "…" },
  "text": "CRITICAL: Emergency stop is on — Northstar Research. …" }
```

`text` is ready to post into a chat channel. Each event carries an `Idempotency-Key` header. With a secret set, it also carries an `Autonomix-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">` header, the same scheme as the payment webhook. Failed deliveries retry on the next check. The alert log in the database records what was sent and when.

## Signed checkpoints

A checkpoint records, for one workspace:

- the journal and audit chain heads and their counts;
- a SHA-256 of every balance;
- the hash of the previous checkpoint.

It is then signed with an Ed25519 key. Checkpoints are append-only (database triggers refuse updates and deletes). The server writes one a day when something has changed. An owner can write one at any time from Audit → Signed checkpoints. A checkpoint is refused if the chains do not verify at that moment.

The point is to catch a **wholesale rewrite**. Anyone who can write the database file could rebuild both hash chains from scratch, and they would still verify. They cannot produce a valid signature without the private key, and that key never enters the database.

### Set-up

1. Make a key pair: `npm run checkpoint:keygen`. It prints the private key once, as base64, plus the public key and its key id.
2. Store the private key as a secret named `AUTONOMIX_CHECKPOINT_KEY` in your host's secret manager. Never put it in a file in the repository.
3. Give the public key to whoever audits you: finance, an auditor, a regulator.
4. Optional: set the alert webhook above so each new checkpoint is also posted (`type: "checkpoint.created"`) to a system the operator cannot edit afterwards.

`AUTONOMIX_CHECKPOINT_HOURS` changes the interval (default 24). Without a key, checkpoints are still written, marked *unsigned*. They still catch accidental damage, but not a deliberate rewrite.

### Checking an evidence export offline

Audit → Evidence bundle (JSON) now includes the checkpoints and the public key. Anyone can check it with:

```bash
npm run evidence:verify -- evidence.json public-key.pem
```

The check:

- recomputes both hash chains from the exported entries;
- checks that every checkpoint's hash, its link to the previous checkpoint and its signature are valid;
- checks that the chain heads each checkpoint signed still appear at the same position in the export.

It exits non-zero and names the first problem. Use the public key you were given separately, not one taken from the file. A forger can replace the key inside the file.

### What it does not prove

A checkpoint proves the history up to its time has not been changed since. It does not prove the history was true when it was written. It does not stop an operator from adding new false entries. And it means little if the same person controls both the server and the only copy of the published checkpoints.
