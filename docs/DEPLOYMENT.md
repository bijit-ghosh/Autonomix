# Deployment

Autonomix 1.0 runs as a single Node.js 24 process with an embedded SQLite database. It serves the UI and API on one port. It is a **simulation platform**: no live adapters are registered, so deployment never moves real money.

## Container (recommended)

```sh
docker compose up -d --build
open http://localhost:3000   # first visit creates the owner account
```

The image runs as the unprivileged `node` user, stores data in the `/data` volume, and has a health check on `/api/ready`. CI builds the image and checks readiness on every push.

## Render (or any container host with a disk)

`render.yaml` is a Blueprint for one web service with a 1 GB persistent disk at `/data`, Secure cookies, `trust proxy` and a generated metrics token. Create a Blueprint from the repository, then open the service URL to complete first-run setup immediately — the first visitor becomes owner.

## Bare Node

```sh
npm ci && npm run build
AUTONOMIX_DB_PATH=/var/lib/autonomix/db.sqlite AUTONOMIX_SECURE_COOKIES=true npm start
```

## Configuration

See `.env.example`. Behind HTTPS set `AUTONOMIX_SECURE_COOKIES=true` (Secure cookies + HSTS) and `AUTONOMIX_TRUST_PROXY=1` so rate limiting sees client IPs. Keep `AUTONOMIX_ALLOW_SIGNUP=false` unless you intend to host multiple organizations.

**Live research writer (off by default).** `AUTONOMIX_RESEARCH_PROVIDER=claude` builds the live report writer, which calls the Claude API with web search and spends real money on the server's API account. It also needs credentials on the host (`ANTHROPIC_API_KEY` as a secret, or an `ant auth login` profile) and a workspace owner must permit it in the Research pilot policy. `AUTONOMIX_RESEARCH_MODEL` overrides the model (default `claude-opus-5-5`). Set the pilot rate sheet from the provider's current prices first. See [the pilot guide](PILOT_RESEARCH_REPORTS.md).

**Payments (simulated until configured).** Without `AUTONOMIX_PAYMENT_WEBHOOK_SECRET`, customers pay through their link with simulated payments. Set the secret (as a secret, not a plain variable) only when a payment provider will post signed events to `/api/webhooks/payments`; see [PAYMENTS.md](PAYMENTS.md). Customer links are served at `/portal/…` by the same service.

**Alerts and checkpoints (v1.4).** Set `AUTONOMIX_ALERT_WEBHOOK_URL` (and `AUTONOMIX_ALERT_WEBHOOK_SECRET`) to post alerts and new checkpoints to your incident channel. Run `npm run checkpoint:keygen` once and store the private key as the secret `AUTONOMIX_CHECKPOINT_KEY` so checkpoints are signed. See [alerts and checkpoints](ALERTS_AND_CHECKPOINTS.md).

**Order page (v1.4).** Off until an owner creates an order link and turns on public orders. `AUTONOMIX_ORDER_RATE` limits requests per IP per 10 minutes (default 5). Behind a proxy, set `AUTONOMIX_TRUST_PROXY` so the limit sees visitor addresses.

**Two-factor sign-in.** After first-run setup, each owner should open Settings → Two-factor sign-in. The pilot's go-live checklist tracks it.

## Operations

- **Health:** `/api/health` (liveness), `/api/ready` (database).
- **Metrics:** `/api/metrics` with `Authorization: Bearer $AUTONOMIX_METRICS_TOKEN`.
- **Logs:** JSON lines on stdout with request IDs (`X-Request-Id`).
- **Backups:** owners download a consistent snapshot from Audit → Database backup (`GET /api/backup`), or run `sqlite3 db.sqlite ".backup out.sqlite"`. Restore by stopping the service and replacing the file. Verify with Audit → Verify audit chain after restore.
- **Integrity:** signed checkpoints record the chain heads daily; publish them through the alert webhook so a copy lives outside the server, and check exports with `npm run evidence:verify`.
- **Alerts:** the Overview page and `GET /api/alerts`; with the webhook set, alerts reach your incident channel within about 30 seconds.
- **Shutdown:** SIGTERM stops the scheduler, drains in-flight cycles and closes the database. Interrupted dispatches recover as *unknown* and stay reserved until reconciled.
- **Scaling:** one process per database file. Horizontal scaling requires moving persistence to a server database; do not point two processes at one SQLite file.

## First-run security

Complete setup before exposing the URL publicly, or start with network access restricted. Setup is accepted exactly once.
