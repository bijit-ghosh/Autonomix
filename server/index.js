import { createApp, VERSION } from './app.js';
import { createStore } from './store.js';
import { createRuntime } from './runtime.js';

const production = process.env.NODE_ENV === 'production';
const level = process.env.LOG_LEVEL || 'info';
const levels = { debug: 0, info: 1, warn: 2, error: 3, silent: 9 };
const log = (lvl, msg, data = {}) => { if (levels[lvl] >= (levels[level] ?? 1)) process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level: lvl, msg, ...data }) + '\n'); };

const store = createStore(process.env.AUTONOMIX_DB_PATH || 'data/autonomix.sqlite');
const runtime = createRuntime({ store, log });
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
    loginMax: Number(process.env.AUTONOMIX_LOGIN_RATE || 10),
    apiMax: Number(process.env.AUTONOMIX_API_RATE || 600),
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
