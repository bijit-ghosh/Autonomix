// Role-based permissions. Agents are never principals for governance actions.
export const ROLES = Object.freeze(['viewer', 'auditor', 'operator', 'owner']);

const RANK = { viewer: 0, auditor: 1, operator: 2, owner: 3 };

export const ACTION_ROLES = Object.freeze({
  // Execution and day-to-day operations
  plan: 'operator', dispatch: 'operator', record: 'operator', reconcile: 'operator', closeCycle: 'operator',
  pause: 'operator', resume: 'operator', freeze: 'operator',
  evaluateProposal: 'operator', approve: 'operator', reject: 'operator', rollback: 'operator', propose: 'operator',
  // Capital, policy and permission authority
  create: 'owner', settings: 'owner', unfreeze: 'owner', fund: 'owner', allocate: 'owner', withdraw: 'owner',
  issueGrant: 'owner', revokeGrant: 'owner', reverse: 'owner', adjust: 'owner',
  createContract: 'owner', acceptContract: 'owner', disputeContract: 'owner',
  // Research-report pilot: operators run jobs; only owners set pilot policy or resolve unknown provider outcomes by hand.
  createJob: 'operator', fundJob: 'operator', startJob: 'operator', approveDelivery: 'operator', returnForRevision: 'operator',
  customerAccept: 'operator', customerDispute: 'operator', cancelJob: 'operator',
  pilotSettings: 'owner', resolveUnknown: 'owner', paymentReceived: 'owner',
  // Retainers and customer messages: operators run them; turning customer emails on is pilot policy (owner).
  createRetainer: 'operator', pauseRetainer: 'operator', resumeRetainer: 'operator', cancelRetainer: 'operator', issueRetainers: 'operator',
  sendMessage: 'operator', recordMessage: 'operator', resolveMessage: 'operator',
  // Public order page: the owner creates or rotates its link; operators quote or decline requests.
  setOrderLink: 'owner', submitInquiry: 'operator', quoteInquiry: 'operator', declineInquiry: 'operator',
  // Sign-in and membership changes are written to the audit chain by the identity store only.
  recordAccess: 'owner',
});

// Actions the background scheduler may run on its own; it never touches capital, policy or grants.
// It may issue due retainer jobs (quotes only: no money moves) and send queued customer messages.
const SYSTEM_ACTIONS = new Set(['plan', 'dispatch', 'record', 'reconcile', 'closeCycle', 'issueRetainers', 'sendMessage', 'recordMessage']);
// A payment provider, through a verified webhook, may only confirm payments.
const PROVIDER_ACTIONS = new Set(['paymentReceived']);
// A customer, through the link issued for their job, may only accept or dispute that delivery.
// The engine additionally checks that the job is the one the link names.
const CUSTOMER_ACTIONS = new Set(['customerAccept', 'customerDispute']);
// A visitor to the public order page may only submit a request; it prices, charges and emails nothing.
const PUBLIC_ACTIONS = new Set(['submitInquiry']);
// The identity store records sign-in and membership changes; nothing else may write those records,
// and the identity store may write nothing else.
const IDENTITY_ACTIONS = new Set(['recordAccess']);

export function hasRole(role, minimum) {
  return role in RANK && RANK[role] >= RANK[minimum];
}

export function authorizeAction(actor, action) {
  const minimum = ACTION_ROLES[action];
  if (!minimum) return { ok: false, status: 404, reason: 'Unknown action.' };
  if (!actor || typeof actor !== 'object') return { ok: false, status: 401, reason: 'An authenticated actor is required.' };
  if (actor.kind === 'agent') return { ok: false, status: 403, reason: 'Agents cannot perform control-plane actions.' };
  if (actor.kind === 'system') return SYSTEM_ACTIONS.has(action) ? { ok: true } : { ok: false, status: 403, reason: 'The scheduler cannot perform this action.' };
  if (actor.kind === 'provider') return PROVIDER_ACTIONS.has(action) ? { ok: true } : { ok: false, status: 403, reason: 'A payment provider can only confirm payments.' };
  if (actor.kind === 'public') return PUBLIC_ACTIONS.has(action) ? { ok: true } : { ok: false, status: 403, reason: 'The order page can only submit a request.' };
  if (actor.kind === 'identity') return IDENTITY_ACTIONS.has(action) ? { ok: true } : { ok: false, status: 403, reason: 'The identity store can only record access changes.' };
  if (IDENTITY_ACTIONS.has(action)) return { ok: false, status: 403, reason: 'Access records are written by the identity store only.' };
  if (actor.kind === 'customer') return CUSTOMER_ACTIONS.has(action) ? { ok: true } : { ok: false, status: 403, reason: 'A customer link can only accept or dispute a delivery.' };
  if (actor.kind !== 'user' || !hasRole(actor.role, minimum)) return { ok: false, status: 403, reason: `This action requires the ${minimum} role.` };
  return { ok: true };
}
