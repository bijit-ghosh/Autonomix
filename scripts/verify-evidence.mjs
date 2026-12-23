// Usage: node scripts/verify-evidence.mjs autonomix-evidence.json [public-key.pem]
// Verifies an evidence export offline. Pass the public key you pinned: the key inside the export is used
// only when none is given, and then the result is marked as such.
import { readFileSync } from 'node:fs';
import { verifyEvidence } from '../server/checkpoint-verify.js';
const [file, keyFile] = process.argv.slice(2);
if (!file) { process.stderr.write('Usage: node scripts/verify-evidence.mjs <evidence.json> [public-key.pem]\n'); process.exit(2); }
const evidence = JSON.parse(readFileSync(file, 'utf8'));
const key = keyFile ? readFileSync(keyFile, 'utf8') : evidence.publicKey;
const r = verifyEvidence(evidence, key);
process.stdout.write(`${JSON.stringify({ ...r, publicKeySource: keyFile ? 'pinned file' : 'export (not independent)' }, null, 2)}\n`);
process.exit(r.ok ? 0 : 1);
