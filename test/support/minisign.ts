/**
 * Signs bytes in memory in minisign's file format with a key made for the test run, so a test can sign a package
 * without the offline key. The vendored verifier is the reader under test, so this writes what it documents reading:
 * the hashed `ED` form, a trusted comment, and a global signature over the signature and that comment.
 */
import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { blake2b } from '@noble/hashes/blake2b';

export interface TestKey {
  /** The public key file's text, as the Browser's list of trusted keys holds it. */
  publicKeyText: string;
  /** The signature file's text for `message`, carrying `trustedComment`. */
  signText(message: Uint8Array, trustedComment: string): string;
}

/** A new key pair; two calls give two keys, so a signature by one is not trusted by the other. */
export function makeTestKey(keyIdHex = '0123456789abcdef'): TestKey {
  const pair = generateKeyPairSync('ed25519');
  const keyId = Buffer.from(keyIdHex, 'hex');
  const rawPublic = (pair.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32);
  const priv = createPrivateKey(pair.privateKey.export({ format: 'pem', type: 'pkcs8' }));
  return {
    publicKeyText: `untrusted comment: test key\n${Buffer.concat([Buffer.from('Ed'), keyId, rawPublic]).toString('base64')}\n`,
    signText(message, trustedComment) {
      const signature = sign(null, Buffer.from(blake2b(message)), priv);
      const global = sign(null, Buffer.concat([signature, Buffer.from(trustedComment)]), priv);
      return `${['untrusted comment: test signature', Buffer.concat([Buffer.from('ED'), keyId, signature]).toString('base64'), `trusted comment: ${trustedComment}`, global.toString('base64')].join('\n')}\n`;
    },
  };
}
