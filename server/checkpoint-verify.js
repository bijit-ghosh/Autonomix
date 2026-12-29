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
  if (!evidence || typeof evidence !== 'object' || !Array.isArray(evidence.journal) || !Array.isArray(evidence.audit)) {
    return { ok: false, problems: ['This is not an Autonomix evidence export: it has no journal and audit records.'], checkpoints: [], journal: { records: 0 }, audit: { records: 0 }, unsigned: 0 };
  }
  const problems = [];
  const journal = heads(evidence.journal);
  const audit = heads(evidence.audit);
  if (journal.broken !== null) problems.push(`Journal record ${journal.broken} does not match its stored hash.`);
  if (audit.broken !== null) problems.push(`Audit record ${audit.broken} does not match its stored hash.`);
  const checkpoints = [...(Array.isArray(evidence.checkpoints) ? evidence.checkpoints : [])].sort((a, b) => a.seq - b.seq);
  let previous = null, previousSeq = null;
  const results = checkpoints.map(c => {
    const { hash, signature, publishedAt: _publishedAt, ...body } = c || {};
    if (!Number.isInteger(body.seq) || !Number.isInteger(body.journal?.count) || !Number.isInteger(body.audit?.count) || typeof hash !== 'string') {
      problems.push(`Checkpoint ${body.seq ?? '?'}: malformed (missing its sequence, chain counts or hash).`);
      // Nothing after a malformed checkpoint can be shown to link to the ones before it.
      previous = '(malformed)'; previousSeq = Number.isInteger(body.seq) ? body.seq : -1;
      return { seq: body.seq ?? null, at: body.at ?? null, hashOk: false, linkOk: false, signed: Boolean(signature), signatureOk: null, journalOk: false, auditOk: false };
    }
    const text = canonical(body);
    // The first checkpoint ever links to the all-zero genesis; an export that starts later is linked from its first one.
    const linkOk = previous === null ? body.seq !== 1 || body.previous === GENESIS : body.previous === previous && body.seq === previousSeq + 1;
    const r = { seq: c.seq, at: c.at, hashOk: sha256(text) === hash, linkOk,
      signed: Boolean(signature), signatureOk: signature ? Boolean(publicKeyPem) && verifyCheckpointSignature(text, signature, publicKeyPem) : null,
      journalOk: journal.heads[body.journal.count] === body.journal.head, auditOk: audit.heads[body.audit.count] === body.audit.head };
    previous = hash; previousSeq = body.seq;
    if (!r.hashOk) problems.push(`Checkpoint ${c.seq}: body does not match its hash.`);
    if (!r.linkOk) problems.push(`Checkpoint ${c.seq}: does not link to checkpoint ${c.seq - 1}${c.seq === 1 ? ' (the genesis)' : ''}; a checkpoint is missing or was altered.`);
    if (r.signatureOk === false) problems.push(`Checkpoint ${c.seq}: signature does not verify${publicKeyPem ? '' : ' (no public key given)'}.`);
    // Fewer records than a signed checkpoint covers means records were withheld from the export.
    if (body.journal.count > evidence.journal.length) problems.push(`Checkpoint ${c.seq}: signed ${body.journal.count} journal entries but the export has ${evidence.journal.length}; entries are missing.`);
    else if (!r.journalOk) problems.push(`Checkpoint ${c.seq}: journal head at entry ${body.journal.count} differs from the exported records.`);
    if (body.audit.count > evidence.audit.length) problems.push(`Checkpoint ${c.seq}: signed ${body.audit.count} audit records but the export has ${evidence.audit.length}; records are missing.`);
    else if (!r.auditOk) problems.push(`Checkpoint ${c.seq}: audit head at record ${body.audit.count} differs from the exported records.`);
    return r;
  });
  return { ok: problems.length === 0, problems, checkpoints: results, journal: { records: evidence.journal.length }, audit: { records: evidence.audit.length },
    unsigned: results.filter(r => !r.signed).length, startsAtCheckpoint: results[0]?.seq ?? null };
}
