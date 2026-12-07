/** Pure decision helper; it neither authenticates an operator nor grants a capability.
 * `authorization.verified` must be supplied only by a trusted authorization service.
 * The application does not yet wire this evaluator to runtime execution.
 */
export function evaluateAutonomy(input) {
  const { currentTier, nowMs, policy, evidence, authorization } = input ?? {};
  const freeze = reason => ({ decision: 'freeze', eligibleTier: 0, authorizedTier: 0, reasons: [reason] });
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  if (!Number.isInteger(currentTier) || currentTier < 0 || currentTier > 3 || !finite(nowMs)) return freeze('Invalid tier or evaluation clock.');
  if (!policy || typeof policy.version !== 'string' || !policy.version || !finite(policy.maxEvidenceAgeMs) || policy.maxEvidenceAgeMs <= 0) return freeze('Invalid policy.');
  for (const tier of [1, 2, 3]) {
    const gate = policy.tiers?.[tier];
    if (!gate || !finite(gate.minObservedDays) || gate.minObservedDays <= 0 || !Number.isSafeInteger(gate.minSettledTasks) || gate.minSettledTasks <= 0 || !finite(gate.maxRefundRate) || gate.maxRefundRate < 0 || gate.maxRefundRate > 1 || !finite(gate.minRunwayDays) || gate.minRunwayDays <= 0 || !finite(gate.minNetMargin) || gate.minNetMargin < 0 || gate.minNetMargin > 1) return freeze(`Invalid tier ${tier} policy.`);
  }
  if (!evidence || !['simulation', 'live'].includes(evidence.mode) || !finite(evidence.asOfMs) || !Number.isSafeInteger(evidence.agentVersion) || evidence.agentVersion < 1 || evidence.policyVersion !== policy.version) return freeze('Missing or mismatched evidence identity.');
  if (evidence.asOfMs > nowMs || nowMs - evidence.asOfMs > policy.maxEvidenceAgeMs) return freeze('Evidence is stale or from the future.');
  if (!finite(evidence.observedDays) || evidence.observedDays < 0 || !Number.isSafeInteger(evidence.settledTasks) || evidence.settledTasks < 0 || !finite(evidence.refundRate) || evidence.refundRate < 0 || evidence.refundRate > 1 || !finite(evidence.runwayDays) || !finite(evidence.netMargin) || evidence.netMargin > 1) return freeze('Missing or invalid economic evidence.');
  for (const field of ['reconciled', 'criticalViolation', 'unknownSettlement', 'operatorFreeze']) {
    if (typeof evidence[field] !== 'boolean') return freeze(`Missing evidence: ${field}.`);
  }
  if (evidence.operatorFreeze || evidence.criticalViolation || evidence.unknownSettlement || !evidence.reconciled || evidence.runwayDays <= 0) return freeze('Critical control or solvency condition requires intervention.');
  function failures(tier) {
    const gate = policy.tiers[tier];
    const reasons = [];
    if (tier >= 2 && evidence.mode !== 'live') reasons.push('Live settled evidence is required.');
    if (evidence.observedDays < gate.minObservedDays) reasons.push('Observation window is insufficient.');
    if (evidence.settledTasks < gate.minSettledTasks) reasons.push('Settled task sample is insufficient.');
    if (evidence.refundRate > gate.maxRefundRate) reasons.push('Refund rate exceeds policy.');
    if (evidence.runwayDays < gate.minRunwayDays) reasons.push('Runway is below policy.');
    if (evidence.netMargin < gate.minNetMargin) reasons.push('Net margin is below policy.');
    return reasons;
  }
  if (currentTier > 0) {
    const reasons = failures(currentTier);
    if (reasons.length) {
      // Demote to the highest lower tier whose evidence gates actually hold.
      let lower = currentTier - 1;
      while (lower > 0 && failures(lower).length) lower--;
      return { decision: 'demote', eligibleTier: lower, authorizedTier: lower, reasons };
    }
  }
  if (currentTier === 3) return { decision: 'hold', eligibleTier: 3, authorizedTier: 3, reasons: ['Highest supported tier; no additional permission expansion.'] };
  const next = currentTier + 1;
  const reasons = failures(next);
  if (reasons.length) return { decision: 'hold', eligibleTier: currentTier, authorizedTier: currentTier, reasons };
  const approved = authorization?.verified === true && authorization.fromTier === currentTier && authorization.toTier === next && authorization.agentVersion === evidence.agentVersion && authorization.policyVersion === policy.version && finite(authorization.expiresAtMs) && authorization.expiresAtMs > nowMs;
  return { decision: approved ? 'promote' : 'eligible', eligibleTier: next, authorizedTier: approved ? next : currentTier, reasons: [approved ? 'Evidence gates and externally verified authorization match.' : 'Eligible only; matching externally verified authorization is required.'] };
}
