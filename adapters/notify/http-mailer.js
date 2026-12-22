// Live mailer for customer emails through an HTTP email API. OFF BY DEFAULT.
// The server builds it only when AUTONOMIX_EMAIL_API_URL, AUTONOMIX_EMAIL_API_KEY and AUTONOMIX_EMAIL_FROM
// are all set, and the engine queues messages only when a workspace owner has turned customer emails on.
// Request shape: POST JSON { from, to: [address], subject, text } with "Authorization: Bearer <key>" and an
// "Idempotency-Key" header (the message id), the shape used by common transactional email APIs such as Resend.
// Outcomes: 2xx → sent; 4xx (except 408/429) → failed (the provider refused it, safe to fix and resend);
// anything else, including timeouts and 5xx → unknown, which is never resent automatically.
export function createHttpMailer({ url, apiKey, from, fetchImpl = globalThis.fetch, timeoutMs = 8000 }) {
  if (!url || !apiKey || !from) throw new Error('The HTTP mailer needs a URL, an API key and a from address.');
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(endpoint.hostname)) throw new Error('The email API URL must use HTTPS.');
  return {
    name: 'http-mailer', live: true, timeoutMs: timeoutMs + 1000, host: endpoint.host,
    async send({ id, to, subject, text }) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(endpoint.href, {
          method: 'POST', signal: controller.signal,
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}`, 'idempotency-key': id },
          body: JSON.stringify({ from, to: [to], subject, text }),
        });
        let body = null;
        try { body = await res.json(); } catch { body = null; }
        if (res.status >= 200 && res.status < 300) return { outcome: 'sent', providerId: typeof body?.id === 'string' ? body.id : null, adapter: 'http-mailer' };
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          const detail = typeof body?.message === 'string' ? body.message : typeof body?.error === 'string' ? body.error : '';
          return { outcome: 'failed', error: `Email API refused the message (HTTP ${res.status}${detail ? `: ${detail.slice(0, 120)}` : ''})`, adapter: 'http-mailer' };
        }
        return { outcome: 'unknown', error: `Email API answered HTTP ${res.status}`, adapter: 'http-mailer' };
      } catch (error) {
        return { outcome: 'unknown', error: error.name === 'AbortError' ? 'Email API timed out' : 'Email API could not be reached', adapter: 'http-mailer' };
      } finally { clearTimeout(timer); }
    },
  };
}
