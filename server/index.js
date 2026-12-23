import { createApp, VERSION } from './app.js';
import { createStore } from './store.js';
import { createRuntime } from './runtime.js';

// The live research writer is built only on explicit opt-in; the owner must still permit it per workspace.
async function liveWriterFromEnv() {
  if (process.env.AUTONOMIX_RESEARCH_PROVIDER !== 'claude') return null;
  const { createClaudeWriterAdapter } = await import('../adapters/research/claude-writer.js');
  return createClaudeWriterAdapter({ model: process.env.AUTONOMIX_RESEARCH_MODEL || undefined, checkerModel: process.env.AUTONOMIX_CHECKER_MODEL || undefined });
}

// The live mailer is built only when every email setting is present; owners must still turn customer emails on.
async function mailerFromEnv() {
  const { AUTONOMIX_EMAIL_API_URL: url, AUTONOMIX_EMAIL_API_KEY: apiKey, AUTONOMIX_EMAIL_FROM: from, AUTONOMIX_PUBLIC_URL: publicUrl } = process.env;
  if (!url && !apiKey && !from) return undefined;
  if (!url || !apiKey || !from || !publicUrl) throw new Error('Customer email needs AUTONOMIX_EMAIL_API_URL, AUTONOMIX_EMAIL_API_KEY, AUTONOMIX_EMAIL_FROM and AUTONOMIX_PUBLIC_URL together.');
  const { createHttpMailer } = await import('../adapters/notify/http-mailer.js');
  return createHttpMailer({ url, apiKey, from });
}

// Operational alerts and checkpoint publication go to one webhook chosen by the operator (optional).
async function alertSinkFromEnv() {
  const url = process.env.AUTONOMIX_ALERT_WEBHOOK_URL;
  if (!url) return null;
  const { createAlertWebhook } = await import('../adapters/notify/alert-webhook.js');
  return createAlertWebhook({ url, secret: process.env.AUTONOMIX_ALERT_WEBHOOK_SECRET || '' });
}
// Audit checkpoints are signed only with a key from the environment (never stored in the database).
async function signerFromEnv() {
  if (!process.env.AUTONOMIX_CHECKPOINT_KEY) return null;
  const { createCheckpointSigner } = await import('../adapters/identity/checkpoint-signer.js');
  return createCheckpointSigner(process.env.AUTONOMIX_CHECKPOINT_KEY);
}

const production = process.env.NODE_ENV === 'production';
const level = process.env.LOG_LEVEL || 'info';
const levels = { debug: 0, info: 1, warn: 2, error: 3, silent: 9 };
const log = (lvl, msg, data = {}) => { if (levels[lvl] >= (levels[level] ?? 1)) process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level: lvl, msg, ...data }) + '\n'); };

const store = createStore(process.env.AUTONOMIX_DB_PATH || 'data/autonomix.sqlite');
const liveWriter = await liveWriterFromEnv();
const mailer = await mailerFromEnv();
const alertSink = await alertSinkFromEnv();
const signer = await signerFromEnv();
const runtime = createRuntime({ store, log, liveWriter, mailer, alertSink, signer, publicUrl: process.env.AUTONOMIX_PUBLIC_URL || '',
  checkpointEveryMs: Number(process.env.AUTONOMIX_CHECKPOINT_HOURS || 24) * 3_600_000 });
if (signer) log('info', 'checkpoint_signing_configured', { keyId: signer.keyId });
if (alertSink) log('info', 'alert_webhook_configured', { host: alertSink.host, signed: alertSink.signed });
if (mailer) log('warn', 'live_mailer_configured', { host: mailer.host, note: 'Real customer emails once an owner turns them on in the pilot policy.' });
if (liveWriter) log('warn', 'live_research_provider_configured', { model: liveWriter.model, note: 'Real API spend once an owner permits it in the workspace.' });
runtime.recover();
if (process.env.AUTONOMIX_AUTOPILOT !== 'off') runtime.start();

const port = Number(process.env.PORT || (production ? 3000 : 3001));
const app = createApp({
  store, runtime, log, serveStatic: production,
  config: {
    secureCookies: process.env.AUTONOMIX_SECURE_COOKIES === 'true',
    trustProxy: process.env.AUTONOMIX_TRUST_PROXY || false,
    allowSignup: process.env.AUTONOMIX_ALLOW_SIGNUP === 'true',
    metricsToken: process.env.AUTONOMIX_METRICS_TOKEN || '',
    paymentWebhookSecret: process.env.AUTONOMIX_PAYMENT_WEBHOOK_SECRET || '',
    loginMax: Number(process.env.AUTONOMIX_LOGIN_RATE || 10),
    apiMax: Number(process.env.AUTONOMIX_API_RATE || 600),
    orderMax: Number(process.env.AUTONOMIX_ORDER_RATE || 5),
  },
});
const server = app.listen(port, process.env.HOST || '0.0.0.0', () => log('info', 'listening', { port, version: VERSION, mode: 'simulation', setupRequired: store.needsSetup() }));

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (closing) return; closing = true;
  log('info', 'shutdown', { signal });
  runtime.stop();
  server.close(async () => { await runtime.idle(); store.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
});
