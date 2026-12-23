// Operational alert webhook: posts alert and checkpoint events as JSON to one HTTPS address chosen by the
// server operator (an incident tool, a chat channel's incoming webhook, or your own collector).
// Each request carries an Idempotency-Key, and, when a secret is set, the same HMAC signature scheme as
// the payment webhook: "Autonomix-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${body}`>".
// Delivery is at least once: a receiver should drop repeats by Idempotency-Key.
import { createHmac } from 'node:crypto';

export function createAlertWebhook({ url, secret = '', fetchImpl = globalThis.fetch, timeoutMs = 5000, now = () => Date.now() }) {
  const target = new URL(url);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
  if (target.protocol !== 'https:' && !local) throw new Error('The alert webhook must use HTTPS.');
  return {
    name: 'alert-webhook',
    host: target.host,
    signed: Boolean(secret),
    /** Returns { ok, status?, error? }. Never throws. */
    async send(event, idempotencyKey) {
      const body = JSON.stringify(event);
      const headers = { 'content-type': 'application/json', 'idempotency-key': idempotencyKey, 'user-agent': 'autonomix-alerts' };
      if (secret) { const t = Math.floor(now() / 1000); headers['autonomix-signature'] = `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`; }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(target.href, { method: 'POST', headers, body, signal: controller.signal });
        return res.ok ? { ok: true, status: res.status } : { ok: false, status: res.status, error: `HTTP ${res.status}` };
      } catch (error) {
        return { ok: false, error: error.name === 'AbortError' ? 'timeout' : String(error.message || error).slice(0, 200) };
      } finally { clearTimeout(timer); }
    },
  };
}
