// Prints a new Ed25519 key for signing audit checkpoints. Put the base64 value in AUTONOMIX_CHECKPOINT_KEY
// (in your secret manager, never in the repository) and keep the public key where auditors can find it.
import { generateCheckpointKey } from '../adapters/identity/checkpoint-signer.js';
const k = generateCheckpointKey();
process.stdout.write(`Key id: ${k.keyId}\n\nAUTONOMIX_CHECKPOINT_KEY (secret):\n${k.privateKeyBase64}\n\nPublic key (share with auditors):\n${k.publicKeyPem}`);
