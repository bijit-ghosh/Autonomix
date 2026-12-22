// Simulated mailer: records messages in memory instead of sending them. The default.
// Nothing leaves the server; the outbox shows these as "sent (simulated)".
export function createSimMailer({ keep = 200 } = {}) {
  const sent = [];
  let n = 0;
  return {
    name: 'sim-mailer', live: false, timeoutMs: 2000, sent,
    async send(message) {
      n++;
      sent.unshift({ ...message, providerId: `sim-mail-${n}` });
      if (sent.length > keep) sent.length = keep;
      return { outcome: 'sent', providerId: `sim-mail-${n}`, adapter: 'sim-mailer', simulated: true };
    },
  };
}
