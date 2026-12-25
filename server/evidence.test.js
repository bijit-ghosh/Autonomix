// The offline evidence checker is what an auditor relies on, so every way an export can be wrong is tested here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createStore } from './store.js';
import { verifyEvidence } from './checkpoint-verify.js';
import { canonical } from '../core/ledger.js';
import { createCheckpointSigner, generateCheckpointKey } from '../adapters/identity/checkpoint-signer.js';

const key = generateCheckpointKey();
const signer = createCheckpointSigner(key.privateKeyBase64);
const sha = t => createHash('sha256').update(t).digest('hex');

/** A real workspace with three signed checkpoints, exported the way GET /api/audit/export.json does. */
function exportWithCheckpoints() {
  const store = createStore(':memory:');
  const user = store.setupOwner({ email: 'o@example.com', password: 'correct-horse-battery' });
  const actor = { kind: 'user', role: 'owner', id: user.id, label: user.email };
  store.createCheckpoint(user.orgId, signer);
  for (let i = 0; i < 2; i++) { store.dispatch(user.orgId, 'fund', { amount: 10_000 + i, memo: `top-up ${i}` }, actor); store.createCheckpoint(user.orgId, signer); }
  const evidence = { checkpoints: store.checkpoints(user.orgId, 500), publicKey: key.publicKeyPem, audit: store.auditAll(user.orgId), journal: store.journalAll(user.orgId) };
  store.close();
  return evidence;
}
const rehash = rows => { let head = '0'.repeat(64); for (const row of rows) { const { hash: _h, ...body } = row; head = sha(head + canonical(body)); row.hash = head; } };
const problemsOf = e => verifyEvidence(e, key.publicKeyPem).problems.join(' | ');

test('a complete, untouched export verifies', () => {
  const e = exportWithCheckpoints();
  const r = verifyEvidence(e, key.publicKeyPem);
  assert.equal(r.ok, true, r.problems.join('; '));
  assert.deepEqual(r.checkpoints.map(c => c.seq), [1, 2, 3]);
  assert.equal(r.unsigned, 0);
  assert.equal(r.startsAtCheckpoint, 1);
});

test('edited records are caught, with or without recomputed hashes', () => {
  const a = exportWithCheckpoints();
  a.audit[1].message = 'Edited'; // records are numbered from 1
  assert.match(problemsOf(a), /Audit record 2 does not match its stored hash/);
  const b = exportWithCheckpoints();
  b.audit[0].message = 'Edited';
  rehash(b.audit);
  assert.match(problemsOf(b), /audit head at record \d+ differs/);
});

test('withheld records are named as missing, not just as a different head', () => {
  const e = exportWithCheckpoints();
  e.journal.pop();
  e.audit.pop();
  const p = problemsOf(e);
  assert.match(p, /signed \d+ journal entries but the export has \d+; entries are missing/);
  assert.match(p, /signed \d+ audit records but the export has \d+; records are missing/);
});

test('checkpoints that were removed, reordered, edited or re-signed with another key fail', () => {
  const middle = exportWithCheckpoints();
  middle.checkpoints = middle.checkpoints.filter(c => c.seq !== 2);
  assert.match(problemsOf(middle), /Checkpoint 3: does not link to checkpoint 2/);

  const first = exportWithCheckpoints();
  const c1 = first.checkpoints.find(c => c.seq === 1);
  c1.previous = 'f'.repeat(64);
  assert.match(problemsOf(first), /Checkpoint 1: body does not match its hash/);
  assert.match(problemsOf(first), /Checkpoint 1: does not link to checkpoint 0 \(the genesis\)/);

  const edited = exportWithCheckpoints();
  edited.checkpoints[0].balancesHash = '0'.repeat(64);
  assert.match(problemsOf(edited), /body does not match its hash/);

  const other = exportWithCheckpoints();
  assert.match(verifyEvidence(other, generateCheckpointKey().publicKeyPem).problems.join(' '), /signature does not verify/);
  assert.match(verifyEvidence({ ...other, publicKey: undefined }, undefined).problems.join(' '), /no public key given/);
});

test('an export that starts after checkpoint 1 still verifies from its first checkpoint, and says so', () => {
  const e = exportWithCheckpoints();
  e.checkpoints = e.checkpoints.filter(c => c.seq > 1);
  const r = verifyEvidence(e, key.publicKeyPem);
  assert.equal(r.ok, true, r.problems.join('; '));
  assert.equal(r.startsAtCheckpoint, 2);
});

test('unsigned checkpoints are counted, and malformed input fails cleanly instead of crashing', () => {
  const store = createStore(':memory:');
  const user = store.setupOwner({ email: 'o@example.com', password: 'correct-horse-battery' });
  store.createCheckpoint(user.orgId, null);
  const e = { checkpoints: store.checkpoints(user.orgId), audit: store.auditAll(user.orgId), journal: store.journalAll(user.orgId) };
  store.close();
  const r = verifyEvidence(e, undefined);
  assert.equal(r.ok, true, r.problems.join('; '));
  assert.equal(r.unsigned, 1);
  assert.equal(r.checkpoints[0].signatureOk, null);

  assert.equal(verifyEvidence(null).ok, false);
  assert.match(verifyEvidence({ hello: 'world' }).problems[0], /not an Autonomix evidence export/);
  const broken = exportWithCheckpoints();
  delete broken.checkpoints[1].journal;
  assert.match(problemsOf(broken), /Checkpoint 2: malformed/);
  assert.match(problemsOf(broken), /Checkpoint 3: does not link/);
});
