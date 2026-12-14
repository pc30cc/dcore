import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import type { AdminPasskeyCreationOptions } from '@app/shared';
import type { TestDatabase } from './accountSupport.js';
import { ADMIN_ORIGIN } from './support.js';

/**
 * A software WebAuthn authenticator for the admin passkey suites: real
 * keys (node:crypto), "none" attestations and assertions signed over the
 * authenticator data and the client data's hash, in the JSON forms a
 * browser hands the panel.
 */

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) {
    const out = Buffer.alloc(3);
    out[0] = (major << 5) | 25;
    out.writeUInt16BE(n, 1);
    return out;
  }
  const out = Buffer.alloc(5);
  out[0] = (major << 5) | 26;
  out.writeUInt32BE(n, 1);
  return out;
}

/** The CBOR the authenticator writes: integers, strings, byte strings and maps. */
export function cbor(value: number | string | Buffer | Map<number | string, unknown>): Buffer {
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([head(3, bytes.length), bytes]);
  }
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  const parts = [head(5, value.size)];
  for (const [key, item] of value) parts.push(cbor(key), cbor(item as number | string | Buffer | Map<number | string, unknown>));
  return Buffer.concat(parts);
}

export const b64u = (bytes: Buffer) => bytes.toString('base64url');
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest();
const u32 = (n: number) => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(n);
  return out;
};

export type Alg = 'ES256' | 'EdDSA' | 'RS256';

export interface CeremonyFlags {
  uv?: boolean;
  backedUp?: boolean;
  /** Signs over another challenge than the options'. */
  challenge?: string;
  rpId?: string;
  origin?: string;
}

export class SoftAuthenticator {
  readonly credentialId: Buffer;
  counter: number;
  /** The user.id of the options it was made with (answered as userHandle). */
  handle: string | null = null;
  /** Counts up on every assertion (false: always 0, an authenticator without a counter). */
  private readonly counts: boolean;
  private readonly key: KeyObject;
  private readonly cose: Buffer;

  constructor(
    readonly alg: Alg = 'ES256',
    options: { credentialId?: Buffer; counter?: number; counts?: boolean } = {},
  ) {
    this.credentialId = options.credentialId ?? randomBytes(32);
    this.counter = options.counter ?? 0;
    this.counts = options.counts ?? true;
    if (alg === 'ES256') {
      const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const jwk = pair.publicKey.export({ format: 'jwk' });
      this.key = pair.privateKey;
      this.cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]));
    } else if (alg === 'EdDSA') {
      const pair = generateKeyPairSync('ed25519');
      const jwk = pair.publicKey.export({ format: 'jwk' });
      this.key = pair.privateKey;
      this.cose = cbor(new Map<number, unknown>([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(jwk.x!, 'base64url')]]));
    } else {
      const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
      const jwk = pair.publicKey.export({ format: 'jwk' });
      this.key = pair.privateKey;
      this.cose = cbor(new Map<number, unknown>([[1, 3], [3, -257], [-1, Buffer.from(jwk.n!, 'base64url')], [-2, Buffer.from(jwk.e!, 'base64url')]]));
    }
  }

  private flags(at: boolean, f: CeremonyFlags): Buffer {
    let bits = 0x01;
    if (f.uv !== false) bits |= 0x04;
    if (f.backedUp) bits |= 0x08 | 0x10;
    if (at) bits |= 0x40;
    return Buffer.from([bits]);
  }

  /** What `navigator.credentials.create` answers (JSON form). */
  create(options: AdminPasskeyCreationOptions, f: CeremonyFlags = {}): Record<string, unknown> {
    this.handle = options.user.id;
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: f.challenge ?? options.challenge, origin: f.origin ?? ADMIN_ORIGIN, crossOrigin: false }));
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([
      sha256(f.rpId ?? options.rp.id ?? ''),
      this.flags(true, f),
      u32(this.counter),
      Buffer.alloc(16),
      idLength,
      this.credentialId,
      this.cose,
    ]);
    const attestationObject = cbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return {
      id: b64u(this.credentialId),
      rawId: b64u(this.credentialId),
      type: 'public-key',
      response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ['internal', 'hybrid', 'carrier-pigeon'] },
      clientExtensionResults: { credProps: { rk: true } },
      authenticatorAttachment: 'platform',
    };
  }

  /** What `navigator.credentials.get` answers (JSON form); `counter` sets the counter it reports. */
  get(options: { challenge: string; rpId?: string | undefined }, f: CeremonyFlags & { counter?: number; handle?: string | null } = {}): Record<string, unknown> {
    if (f.counter !== undefined) this.counter = f.counter;
    else if (this.counts) this.counter += 1;
    const authenticatorData = Buffer.concat([sha256(f.rpId ?? options.rpId ?? ''), this.flags(false, f), u32(this.counter)]);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: f.challenge ?? options.challenge, origin: f.origin ?? ADMIN_ORIGIN, crossOrigin: false }));
    const signed = Buffer.concat([authenticatorData, sha256(clientDataJSON)]);
    const signature = sign(this.alg === 'EdDSA' ? null : 'sha256', signed, this.key);
    const handle = f.handle === undefined ? this.handle : f.handle;
    return {
      id: b64u(this.credentialId),
      rawId: b64u(this.credentialId),
      type: 'public-key',
      response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authenticatorData), signature: b64u(signature), ...(handle ? { userHandle: handle } : {}) },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    };
  }
}

/** A passkey row written directly (the routes' own checks are not what such a test is about). */
export async function seedPasskey(db: TestDatabase, adminId: number, options: { name?: string; rpId?: string } = {}): Promise<string> {
  const result = await db.sql.query<{ id: string }>(
    `INSERT INTO admin_passkeys (admin_id, rp_id, credential_id, public_key, name) VALUES ($1, $2, $3, '\\x00', $4) RETURNING id::text`,
    [adminId, options.rpId ?? 'admin.test.invalid', randomBytes(32), options.name ?? 'Seeded'],
  );
  return result.rows[0]!.id;
}
