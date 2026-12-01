import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SEALED_OBJECT_OVERHEAD, SealedObjectError, openObject, sealObject, sealedObjectAad, sealedObjectKeyGen, sealedSize } from '../../../src/server/index.js';

const dep = 'd'.repeat(32);

describe('sealed objects', () => {
  const key = randomBytes(32);
  const aad = sealedObjectAad(dep, 3, 'p/1287390234923410099/1/1080.webp');
  const bytes = randomBytes(5_000);

  it('round-trip, 33 bytes larger, with a magic and a key generation', () => {
    const sealed = sealObject(key, aad, bytes);
    expect(SEALED_OBJECT_OVERHEAD).toBe(33);
    expect(sealed.length).toBe(sealedSize(bytes.length));
    expect(sealed.subarray(0, 4).toString('ascii')).toBe('STE1');
    expect(sealedObjectKeyGen(sealed)).toBe(1);
    expect(openObject(key, aad, sealed).equals(bytes)).toBe(true);
    expect(sealed.includes(bytes.subarray(0, 64))).toBe(false);
  });

  it('bind the deployment, the member and the name', () => {
    const sealed = sealObject(key, aad, bytes);
    for (const other of [
      sealedObjectAad('e'.repeat(32), 3, 'p/1287390234923410099/1/1080.webp'),
      sealedObjectAad(dep, 4, 'p/1287390234923410099/1/1080.webp'),
      sealedObjectAad(dep, 3, 'p/1287390234923410100/1/1080.webp'),
    ]) {
      expect(() => openObject(key, other, sealed)).toThrow(SealedObjectError);
    }
    expect(() => openObject(randomBytes(32), aad, sealed)).toThrow(SealedObjectError);
  });

  it('show any change, and open nothing once the key is wiped', () => {
    const sealed = sealObject(key, aad, bytes);
    const changed = Buffer.from(sealed);
    changed[100] = changed[100]! ^ 1;
    expect(() => openObject(key, aad, changed)).toThrow(SealedObjectError);
    expect(() => openObject(key, aad, sealed.subarray(0, 20))).toThrow(SealedObjectError);
    expect(() => openObject(key, aad, Buffer.concat([Buffer.from('XXXX'), sealed.subarray(4)]))).toThrow(SealedObjectError);
    expect(() => openObject(Buffer.alloc(32), aad, sealed)).toThrow(/wiped/);
    expect(() => sealObject(Buffer.alloc(32), aad, bytes)).toThrow(/wiped/);
    expect(() => sealObject(randomBytes(16), aad, bytes)).toThrow(SealedObjectError);
    expect(() => sealedObjectAad('nope', 3, 'k')).toThrow(TypeError);
  });
});
