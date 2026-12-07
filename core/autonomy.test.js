import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAutonomy } from './autonomy.js';
import { createEconomy } from './economy.js';

function input(currentTier = 0) {
  return { currentTier, nowMs: 1000, policy: { version: 'v1', maxEvidenceAgeMs: 100, tiers: {
    1: {minObservedDays:7,minSettledTasks:10,maxRefundRate:.1,minRunwayDays:7,minNetMargin:0},
    2: {minObservedDays:30,minSettledTasks:100,maxRefundRate:.05,minRunwayDays:30,minNetMargin:.1},
    3: {minObservedDays:90,minSettledTasks:1000,maxRefundRate:.02,minRunwayDays:90,minNetMargin:.2},
  } }, evidence: { mode: 'live', asOfMs:950, agentVersion:1, policyVersion:'v1', observedDays:100, settledTasks:2000, refundRate:.01, runwayDays:100, netMargin:.3, reconciled:true, criticalViolation:false, unknownSettlement:false, operatorFreeze:false } };
}
function grant(fromTier, toTier) {return {verified:true,fromTier,toTier,agentVersion:1,policyVersion:'v1',expiresAtMs:1100};}

test('eligibility never silently expands permissions and cannot skip tiers', () => {
  const i=input(); const result=evaluateAutonomy(i);
  assert.equal(result.decision,'eligible'); assert.equal(result.eligibleTier,1);assert.equal(result.authorizedTier,0);
  i.authorization=grant(0,3);assert.equal(evaluateAutonomy(i).authorizedTier,0);
  i.authorization=grant(0,1);assert.equal(evaluateAutonomy(i).decision,'promote');
});
test('promotion requires live evidence beyond micro-budget and version-bound authorization', () => {
  const i=input(1);i.authorization=grant(1,2);i.evidence.mode='simulation';assert.equal(evaluateAutonomy(i).decision,'hold');
  i.evidence.mode='live';assert.equal(evaluateAutonomy(i).authorizedTier,2);
  for (const edit of [{expiresAtMs:1000},{agentVersion:2},{policyVersion:'v2'},{verified:false}]) {
    i.authorization={...grant(1,2),...edit};assert.equal(evaluateAutonomy(i).authorizedTier,1);
  }
});
test('missing, stale, nonfinite and identity-mismatched evidence fail closed', () => {
  for (const edit of [{asOfMs:899},{asOfMs:1001},{policyVersion:'v2'},{refundRate:NaN},{reconciled:undefined},{settledTasks:Infinity}]) {
    const i=input(3);Object.assign(i.evidence,edit);assert.equal(evaluateAutonomy(i).decision,'freeze');assert.equal(evaluateAutonomy(i).authorizedTier,0);
  }
  assert.equal(evaluateAutonomy().decision,'freeze');
});
test('critical conditions freeze immediately even with an otherwise valid grant', () => {
  for (const edit of [{operatorFreeze:true},{criticalViolation:true},{unknownSettlement:true},{reconciled:false},{runwayDays:0}]) {
    const i=input(2);Object.assign(i.evidence,edit);i.authorization=grant(2,3);assert.equal(evaluateAutonomy(i).decision,'freeze');
  }
});
test('recoverable performance deterioration demotes to a tier with satisfied gates', () => {
  const i=input(3);i.evidence.refundRate=.04;assert.equal(evaluateAutonomy(i).authorizedTier,2);
  i.evidence.refundRate=.2;assert.equal(evaluateAutonomy(i).authorizedTier,0);
  assert.equal(evaluateAutonomy(input(3)).decision,'hold');
});
test('insufficient samples deny promotion and invalid policy cannot weaken checks', () => {
  const i=input();i.evidence.settledTasks=0;assert.equal(evaluateAutonomy(i).decision,'hold');
  i.policy.tiers[1].minSettledTasks=0;assert.equal(evaluateAutonomy(i).decision,'freeze');
});
test('economic state transitions replay with injected clock and ID streams', () => {
  function run(){let count=0;const engine=createEconomy({now:()=> '2026-12-06T00:00:00.000Z',id:()=>String(++count)});return engine.mutate(engine.seedState(),'simulate');}
  assert.deepEqual(run(),run());
});

test('null and non-object input fail closed instead of throwing', () => {
  for (const bad of [null, undefined, 0, 'x']) assert.equal(evaluateAutonomy(bad).decision, 'freeze');
});
