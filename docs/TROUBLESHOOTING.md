# Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `ERR_UNKNOWN_BUILTIN_MODULE: node:sqlite` or a SQLite experimental warning that stops start-up | Node.js is too old | Use Node.js 24 (`nvm use` reads `.nvmrc`). |
| `EADDRINUSE` on 3000 or 3001 | Another server is running | Stop it, or set `PORT`. In development the UI is on 3000 and the API on 3001. |
| The console says *Retry* and never loads | The API process is not running or crashed | Check the server log (JSON lines on stdout). `GET /api/health` should return `{"status":"ok"}`. |
| `database is locked` | Two processes share one SQLite file | Run one process per database file. Use `AUTONOMIX_DB_PATH` to give each its own. |
| Signed in, then logged out at once behind HTTPS | Cookie or proxy settings | Set `AUTONOMIX_SECURE_COOKIES=true` and `AUTONOMIX_TRUST_PROXY=1` behind a TLS proxy. |
| Many `429 Too many requests` | Rate limits | Raise `AUTONOMIX_API_RATE` or `AUTONOMIX_LOGIN_RATE`; behind a proxy, set `AUTONOMIX_TRUST_PROXY` so limits see real client addresses. |
| Browser tests cannot find Chromium | No Playwright browser installed | Run `npx playwright install chromium`, or set `CHROMIUM_PATH`. |
| `npm run coverage` fails with a threshold message | A change lowered coverage below the floor | Add tests for the new code; the floor is 95% lines, 80% branches, 88% functions. |
| `openapi.test.js` fails: docs/openapi.json is out of date | A route or `docs/API.md` changed | Run `npm run openapi` and commit the result. Add a row to `docs/API.md` for any new route. |
| A job sits in *Producing* | The writer call is unknown or in flight | Open Operations: resolve the unknown intent with the provider's billed cost. Run **Reconcile** for in-flight work after a restart. |
| *New job* is greyed out | The pilot is paused or at its open-job limit | Edit the pilot policy: *Accept new jobs*, the open-job limit, or the budget (an overrun pauses the pilot). |
| A quote is refused for margin | Worst-case cost and review time leave less than the margin floor | Choose a higher tier, lower the review cost, or lower the floor in the pilot policy. |
| The live writer is not used | Both switches are needed | Set `AUTONOMIX_RESEARCH_PROVIDER=claude` with API credentials on the host, **and** permit the live provider in the pilot policy. |
| The order page says it is not taking requests | Public orders are off or the pilot is paused | Create an order link, tick *Public order page takes requests* in the pilot policy, and make sure the pilot accepts jobs. |
| Checkpoints show *unsigned* | No signing key | Run `npm run checkpoint:keygen` and store the private key as the secret `AUTONOMIX_CHECKPOINT_KEY`. |
| Alerts are not reaching the channel | Webhook not set or rejected | Check `AUTONOMIX_ALERT_WEBHOOK_URL` is HTTPS, and look for `alert_delivery_failed` in the log. Failed sends retry every 30 seconds. |
| Lost the authenticator app | Phone lost or replaced | Sign in with a saved recovery code. Without one, another owner uses *Reset two-factor* in Settings → People. |
| `evidence:verify` reports a problem | The export does not match what was signed | Read the first problem it names. Make sure you used the public key from your auditor's own copy, not one taken from the file. |

Still stuck? See [SUPPORT.md](../SUPPORT.md).
