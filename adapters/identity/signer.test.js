import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createCheckpointSigner, generateCheckpointKey, verifyCheckpointSignature, loadPrivateKey } from './checkpoint-signer.js';

test('checkpoint signer: Ed25519 from PEM or base64, verifiable with the public key only', () => {
  const k = generateCheckpointKey();
  const fromBase64 = createCheckpointSigner(k.privateKeyBase64);
  const fromPem = createCheckpointSigner(k.privateKeyPem);
  assert.equal(fromBase64.keyId, k.keyId);
  assert.equal(fromPem.publicKeyPem, k.publicKeyPem);
  const sig = fromBase64.sign('{"seq":1}');
  assert.equal(verifyCheckpointSignature('{"seq":1}', sig, k.publicKeyPem), true);
  assert.equal(verifyCheckpointSignature('{"seq":2}', sig, k.publicKeyPem), false, 'a changed body fails');
  assert.equal(verifyCheckpointSignature('{"seq":1}', sig, generateCheckpointKey().publicKeyPem), false, 'another key fails');
  assert.equal(verifyCheckpointSignature('{"seq":1}', 'garbage', k.publicKeyPem), false);
  const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ format: 'pem', type: 'pkcs8' });
  assert.throws(() => createCheckpointSigner(rsa), /Ed25519/);
  assert.throws(() => loadPrivateKey(''), /empty/);
});
