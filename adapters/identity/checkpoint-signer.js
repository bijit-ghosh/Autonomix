// Ed25519 signer for audit checkpoints. The private key comes from the server's environment, never from
// the database, so someone who can rewrite the database cannot re-sign a rewritten history.
import { createPrivateKey, createPublicKey, sign, verify, createHash, generateKeyPairSync } from 'node:crypto';

const pem = text => text.includes('-----BEGIN');

/** Accepts a PKCS#8 PEM, or base64 of that PEM or of its DER bytes (easier to put in one environment variable). */
export function loadPrivateKey(value) {
  const text = String(value || '').trim();
  if (!text) throw new Error('Checkpoint signing key is empty.');
  if (pem(text)) return createPrivateKey(text);
  const bytes = Buffer.from(text, 'base64');
  const decoded = bytes.toString('utf8');
  const key = pem(decoded) ? createPrivateKey(decoded) : createPrivateKey({ key: bytes, format: 'der', type: 'pkcs8' });
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Checkpoint signing key must be an Ed25519 key.');
  return key;
}

export function keyIdOf(publicKey) {
  return createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex').slice(0, 16);
}

export function createCheckpointSigner(value) {
  const privateKey = loadPrivateKey(value);
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Checkpoint signing key must be an Ed25519 key.');
  const publicKey = createPublicKey(privateKey);
  return {
    algorithm: 'ed25519',
    keyId: keyIdOf(publicKey),
    publicKeyPem: publicKey.export({ format: 'pem', type: 'spki' }),
    sign: text => sign(null, Buffer.from(text), privateKey).toString('base64'),
  };
}

/** Verifies a signature over a checkpoint's canonical body with a public key in PEM. */
export function verifyCheckpointSignature(canonicalBody, signature, publicKeyPem) {
  try { return verify(null, Buffer.from(canonicalBody), createPublicKey(publicKeyPem), Buffer.from(String(signature), 'base64')); }
  catch { return false; }
}

export function generateCheckpointKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' });
  return { privateKeyPem: privatePem, privateKeyBase64: Buffer.from(privatePem).toString('base64'), publicKeyPem: publicKey.export({ format: 'pem', type: 'spki' }), keyId: keyIdOf(publicKey) };
}
