// Offline verification of an evidence export against its signed checkpoints. Recomputes both hash chains
// from the exported records, then checks every checkpoint: its hash, its link to the previous one, its
// signature (with a public key you pinned, preferably not the one inside the export) and that the chain
// heads it signed match the records at that position. A rewritten history fails the last test even if
// every hash inside the export is consistent, because the attacker cannot sign new checkpoints.
import { createHash } from 'node:crypto';
import { canonical } from '../core/ledger.js';
import { verifyCheckpointSignature } from '../adapters/identity/checkpoint-signer.js';

const GENESIS = '0'.repeat(64);
const sha256 = text => createHash('sha256').update(text).digest('hex');

function heads(rows) {
  const out = [GENESIS];
  let head = GENESIS, broken = null;
  for (const row of rows) {
    const { hash, ...body } = row;
    const next = sha256(head + canonical(body));
    if (hash !== next && broken === null) broken = out.length;
    head = next; out.push(head);
  }
  return { heads: out, broken };
}

export function verifyEvidence(evidence, publicKeyPem = evidence?.publicKey) {
  const problems = [];
  const journal = heads(evidence.journal || []);
  const audit = heads(evidence.audit || []);
  if (journal.broken !== null) problems.push(`Journal record ${journal.broken} does not match its stored hash.`);
  if (audit.broken !== null) problems.push(`Audit record ${audit.broken} does not match its stored hash.`);
  const checkpoints = [...(evidence.checkpoints || [])].sort((a, b) => a.seq - b.seq);
  let previous = null;
  const results = checkpoints.map(c => {
    const { hash, signature, publishedAt, ...body } = c;
    const text = canonical(body);
    const r = { seq: c.seq, at: c.at, hashOk: sha256(text) === hash, linkOk: previous === null ? true : body.previous === previous,
      signed: Boolean(signature), signatureOk: signature ? Boolean(publicKeyPem) && verifyCheckpointSignature(text, signature, publicKeyPem) : null,
      journalOk: journal.heads[body.journal.count] === body.journal.head, auditOk: audit.heads[body.audit.count] === body.audit.head };
    previous = hash;
    if (!r.hashOk) problems.push(`Checkpoint ${c.seq}: body does not match its hash.`);
    if (!r.linkOk) problems.push(`Checkpoint ${c.seq}: does not link to checkpoint ${c.seq - 1}.`);
    if (r.signatureOk === false) problems.push(`Checkpoint ${c.seq}: signature does not verify${publicKeyPem ? '' : ' (no public key given)'}.`);
    if (!r.journalOk) problems.push(`Checkpoint ${c.seq}: journal head at entry ${body.journal.count} differs from the exported records.`);
    if (!r.auditOk) problems.push(`Checkpoint ${c.seq}: audit head at record ${body.audit.count} differs from the exported records.`);
    return r;
  });
  return { ok: problems.length === 0, problems, checkpoints: results, journal: { records: (evidence.journal || []).length }, audit: { records: (evidence.audit || []).length },
    unsigned: results.filter(r => !r.signed).length };
}
