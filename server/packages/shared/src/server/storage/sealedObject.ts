import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Encryption at rest for backup members (FTP by default, ArvanCloud always).
 * Each object is
 *
 *   "STE1" | keyGen (1 byte) | nonce (12) | AES-256-GCM ciphertext | tag (16)
 *
 * (33 bytes more than the plain bytes) under the member's own 32-byte data
 * key, with the additional data `<deploymentId>:<memberId>:<key>`, where the
 * key is the photo's logical variant key (`p/<id>/<ver>/<size>.webp`): a copy
 * moved to another name, member or installation does not open. The tag makes
 * a changed copy evident, and a held object restored from such a copy is
 * known to be ours. Wiping a member's data key makes its copies unreadable
 * (crypto-shred).
 */

const MAGIC = Buffer.from('STE1', 'ascii');
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + 1 + NONCE_BYTES;

/** Bytes a sealed object adds to the plain one. */
export const SEALED_OBJECT_OVERHEAD = HEADER_BYTES + TAG_BYTES;

export function sealedSize(plainBytes: number): number {
  return plainBytes + SEALED_OBJECT_OVERHEAD;
}

/** The additional data a member's object is bound to. */
export function sealedObjectAad(deploymentId: string, memberId: number, key: string): string {
  if (!/^[0-9a-f]{32}$/.test(deploymentId)) throw new TypeError('not a deployment id');
  if (!Number.isInteger(memberId) || memberId < 0 || memberId > 32_767) throw new TypeError('not a member id');
  return `${deploymentId}:${memberId}:${key}`;
}

export class SealedObjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealedObjectError';
  }
}

function checkKey(dataKey: Uint8Array): void {
  if (dataKey.length !== 32) throw new SealedObjectError('a data key is 32 bytes');
  if (dataKey.every((byte) => byte === 0)) throw new SealedObjectError('the data key was wiped');
}

/** Seals the bytes of an object for a member and name. */
export function sealObject(dataKey: Uint8Array, aad: string, bytes: Uint8Array, keyGen = 1): Buffer {
  checkKey(dataKey);
  if (!Number.isInteger(keyGen) || keyGen < 1 || keyGen > 255) throw new RangeError('keyGen is 1-255');
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', dataKey, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([MAGIC, Buffer.from([keyGen]), nonce, body, cipher.getAuthTag()]);
}

/** The key generation a sealed object was made under. */
export function sealedObjectKeyGen(sealed: Uint8Array): number {
  if (sealed.length < SEALED_OBJECT_OVERHEAD || !Buffer.from(sealed.subarray(0, MAGIC.length)).equals(MAGIC)) throw new SealedObjectError('not a sealed object');
  return sealed[MAGIC.length] ?? 0;
}

/** Opens a sealed object; throws {@link SealedObjectError} when it was changed, moved, or the key is not its key. */
export function openObject(dataKey: Uint8Array, aad: string, sealed: Uint8Array): Buffer {
  checkKey(dataKey);
  sealedObjectKeyGen(sealed);
  const nonce = sealed.subarray(MAGIC.length + 1, HEADER_BYTES);
  const tag = sealed.subarray(sealed.length - TAG_BYTES);
  const body = sealed.subarray(HEADER_BYTES, sealed.length - TAG_BYTES);
  try {
    const decipher = createDecipheriv('aes-256-gcm', dataKey, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new SealedObjectError('the sealed object does not open');
  }
}
