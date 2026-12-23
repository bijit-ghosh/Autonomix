// Operational alerts: conditions in a workspace that a person should look at. Pure: computed from state
// and an injected time, never stored. Each alert has a stable key, so a delivery channel can send it once
// when it opens and once when it clears.
const HOUR = 3_600_000;
const usd = cents => `${(cents / 100).toFixed(2)} USD`;

export const SEVERITIES = Object.freeze(['critical', 'warning', 'info']);

/**
 * @param {object} s   workspace state (raw or presented)
 * @param {string} at  current time, ISO
 * @param {{ledgerBalanced:boolean, committed:number}} facts figures the engine already computed
 */
export function alertsFor(s, at, { ledgerBalanced = true, committed = 0 } = {}) {
  const t = Date.parse(at);
  const out = [];
  const add = (key, severity, area, title, detail, since = null) => out.push({ key, severity, area, title, detail, since });
  if (!ledgerBalanced) add('ledger-out-of-balance', 'critical', 'ledger', 'Ledger out of balance', 'A posting left debits and credits unequal. Freeze the workspace and reconcile before any other work.');
  if (s.frozen?.active) add(`frozen:${s.frozen.at || ''}`, 'critical', 'workspace', 'Emergency stop is on', `Frozen by ${s.frozen.by || 'an operator'}: ${s.frozen.reason || 'no reason given'}. New work is blocked.`, s.frozen.at || null);
  for (const i of s.intents || []) {
    if (i.status !== 'unknown') continue;
    const job = i.jobId ? (s.jobs || []).find(j => j.id === i.jobId) : null;
    add(`intent-unknown:${i.id}`, 'warning', 'reconciliation', job ? `Job #${job.number}: production outcome unknown` : `${i.agentName}: task outcome unknown`,
      `${usd(i.maxCost)} stays reserved until the provider record is reconciled.`, i.updatedAt || null);
  }
  if (s.pilot?.pausedReason === 'overrun') add(`pilot-overrun:${s.pilot.pausedAt || ''}`, 'warning', 'pilot', 'Research pilot paused after a cost overrun', 'A job used more than its reservation. Review the rate sheet, then turn the pilot back on.', s.pilot.pausedAt || null);
  if (s.pilot?.totalBudget && committed >= s.pilot.totalBudget * 0.8) add('pilot-budget-80', 'warning', 'pilot', 'Pilot budget 80% committed', `${usd(committed)} of ${usd(s.pilot.totalBudget)} spent or reserved.`);
  for (const a of s.agents || []) if (a.breaker === 'restricted' || a.breaker === 'frozen') add(`breaker:${a.id}:${a.breaker}`, 'warning', 'agents', `${a.name}: ${a.breaker} circuit breaker`, a.breaker === 'frozen' ? 'Work is blocked until unknown outcomes are reconciled.' : 'Work is paused while the agent cools down.');
  for (const m of s.outbox || []) {
    if (m.status === 'unknown') add(`message-unknown:${m.id}`, 'warning', 'email', `Job #${m.jobNumber}: email may or may not have been sent`, 'Check the mail provider\'s log, then mark it sent, resend or drop it.', m.updatedAt || null);
    if (m.status === 'failed' || m.status === 'blocked') add(`message-${m.status}:${m.id}`, 'info', 'email', `Job #${m.jobNumber}: email ${m.status}`, m.lastError || '', m.updatedAt || null);
  }
  for (const j of s.jobs || []) if (j.status === 'in_review' && t - Date.parse(j.updatedAt) > 24 * HOUR) add(`review-overdue:${j.id}`, 'info', 'pilot', `Job #${j.number}: waiting for review over 24 hours`, `${j.customer} has paid and is waiting for delivery.`, j.updatedAt);
  for (const r of s.retainers || []) if (r.status === 'active' && r.lastError) add(`retainer-blocked:${r.id}`, 'info', 'pilot', `Retainer R${r.number}: issue waiting`, r.lastError, r.updatedAt || null);
  const fresh = (s.inquiries || []).filter(q => q.status === 'new');
  if (fresh.length) add(`inquiries:${fresh.at(-1).id}`, 'info', 'sales', `${fresh.length} order request${fresh.length === 1 ? '' : 's'} waiting`, 'Quote or decline them on the research pilot page.', fresh.at(-1).createdAt);
  const rank = { critical: 0, warning: 1, info: 2 };
  return out.sort((x, y) => rank[x.severity] - rank[y.severity]);
}
