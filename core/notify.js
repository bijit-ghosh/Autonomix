// Customer messages: pure rules for what the platform may say to a customer and when.
// Messages are built only from facts already in the workspace (quote, status, amounts), never
// from model output, and are checked before they are queued. No I/O: a mail adapter sends them.
// The customer link token never appears here; the sender substitutes {link} at send time.

export const MESSAGE_KINDS = Object.freeze({
  quote: 'Quote ready',
  delivered: 'Report delivered',
  completed: 'Receipt',
  refunded: 'Refund issued',
  failed: 'Delivery failed, payment returned',
  cancelled: 'Job cancelled',
});

/** At most this many messages per job, so a fault can never flood a customer. */
export const MAX_MESSAGES_PER_JOB = 8;

const OVERCLAIMS = [/\bguarantee[ds]?\b/i, /\b100\s?%/i, /\brisk[- ]free\b/i, /\bdefinitely\b/i, /\bcannot fail\b/i];
const usd = cents => `${(cents / 100).toFixed(2)} USD`;

/** Builds the subject and body for one kind of message. `job` is the job record after the change. */
export function buildMessage(kind, job, { workspace = 'Autonomix', simulated = true } = {}) {
  const ref = `job #${job.number}`;
  const tag = simulated ? ' (sandbox: no real money moves)' : '';
  const q = job.brief.question;
  const link = 'Your link: {link}';
  switch (kind) {
    case 'quote': return { subject: `Quote for your research: ${usd(job.quote.price)}`, body: [
      `Hello ${job.customer},`, '', `${workspace} has quoted ${usd(job.quote.price)} for ${ref}${tag}:`, `"${q}"`, '',
      'Your payment is held until you accept the report. If you dispute the delivered report, it is refunded in full.', '', `${link} (pay, follow progress, then read and accept the report).`] };
    case 'delivered': return { subject: `Your report is ready (${ref})`, body: [
      `Hello ${job.customer},`, '', `The report for ${ref} has passed its automatic checks${job.reviewedBy ? ' and a person reviewed it' : ''}.`, `"${q}"`, '',
      `Please read it and accept it, or dispute it for a full refund of ${usd(job.quote.price)}.`, '', link] };
    case 'completed': return { subject: `Receipt for ${ref}: ${usd(job.revenue)}`, body: [
      `Hello ${job.customer},`, '', `Thank you. You accepted the report for ${ref}, and your payment of ${usd(job.revenue)} has been settled${tag}.`, '', link] };
    case 'refunded': return { subject: `Refund issued for ${ref}`, body: [
      `Hello ${job.customer},`, '', `Your dispute on ${ref} was recorded and ${usd(job.refund)} has been refunded in full${tag}.`] };
    case 'failed': return { subject: `We could not deliver ${ref}`, body: [
      `Hello ${job.customer},`, '', `The report for ${ref} did not pass our checks within the allowed attempts, so it was not delivered.`, `Your payment of ${usd(job.quote.price)} has been returned${tag}.`] };
    case 'cancelled': return { subject: `${ref} was cancelled`, body: [
      `Hello ${job.customer},`, '', `${ref} was cancelled.${job.paymentRef ? ` Your payment of ${usd(job.quote.price)} has been returned${tag}.` : ' You were not charged.'}`] };
    default: throw new Error(`Unknown message kind ${kind}.`);
  }
}

/**
 * Truthfulness gate for automated messages: every amount stated must be one of the job's own
 * figures, no guarantees, and no secret material. Returns a list of failed check labels.
 */
export function checkMessage(message, job) {
  const text = `${message.subject}\n${message.body.join('\n')}`;
  const problems = [];
  const allowed = new Set([job.quote.price, job.revenue, job.refund].filter(n => Number.isSafeInteger(n) && n > 0).map(n => (n / 100).toFixed(2)));
  for (const m of text.matchAll(/(\d+\.\d{2}) USD/g)) if (!allowed.has(m[1])) { problems.push(`Amount ${m[1]} USD is not one of the job's figures`); break; }
  const quoted = text.replace(`"${job.brief.question}"`, '');
  if (OVERCLAIMS.some(rx => rx.test(quoted))) problems.push('Contains a guarantee or certainty claim');
  if (job.portal?.token && text.includes(job.portal.token)) problems.push('Contains the customer link secret');
  if (/\{(?!link\})[a-z]+\}/.test(text)) problems.push('Contains an unfilled placeholder');
  return problems;
}

/** Simple, permissive address check; delivery failures are handled by the mail provider. */
export const validEmail = value => typeof value === 'string' && value.length <= 190 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
