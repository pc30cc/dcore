import { randomBytes } from 'node:crypto';
import { settingsVersion, storageMemberRecordOf } from '@app/config';
import { storageConfig } from '@app/db';
import { adminStoragePoolSchema, adminStorageWriteSchema, type AdminStorageMember, type AdminStoragePool } from '@app/shared';
import type { LightMyRequestResponse } from 'fastify';
import { admin } from './adminSupport.js';
import type { Harness } from './accountSupport.js';

/**
 * The storage pool suites' helpers: the page and its members, a new member
 * through the route, and the worker's records (a Test, its verdicts, its
 * state) written by hand, since the worker is not part of the API's suites.
 */

let seq = 0;

/** A generic S3 member's create body (a host under example.com, two buckets of its own). */
export function s3Member(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  seq += 1;
  const n = `${seq}-${randomBytes(3).toString('hex')}`;
  return {
    type: 'generic',
    name: `Mirror ${n}`,
    location: { endpoint: 'https://s3.example.com', privateBucket: `uploads-${n}`, mediaBucket: `media-${n}` },
    settings: {},
    secrets: { accessKeyId: `AKID${randomBytes(6).toString('hex').toUpperCase()}`, secretAccessKey: `secret-${randomBytes(16).toString('hex')}` },
    ...overrides,
  };
}

/** An FTP member's create body. */
export function ftpMember(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  seq += 1;
  const n = `${seq}-${randomBytes(3).toString('hex')}`;
  return {
    type: 'ftp',
    name: `Backup ${n}`,
    location: { host: 'ftp.example.com', port: 21, folder: `/backups/${n}` },
    settings: {},
    secrets: { username: `user-${n}`, password: `pass-${randomBytes(12).toString('hex')}` },
    ...overrides,
  };
}

export async function storagePage(h: Harness, token: string): Promise<{ res: LightMyRequestResponse; pool: AdminStoragePool | null }> {
  const res = await admin(h, '/v1/admin/storage', undefined, { token });
  return { res, pool: res.statusCode === 200 ? adminStoragePoolSchema.parse(res.json()) : null };
}

export async function storageMember(h: Harness, token: string, id: number): Promise<AdminStorageMember> {
  const { res, pool } = await storagePage(h, token);
  const member = pool?.members.find((m) => m.id === id);
  if (!member) throw new Error(`member ${id} not on the page (${res.statusCode}): ${res.body.slice(0, 200)}`);
  return member;
}

/** Adds a member through the route; throws unless it was created. */
export async function createStorage(h: Harness, token: string, body: Record<string, unknown> = s3Member()): Promise<AdminStorageMember> {
  const res = await admin(h, '/v1/admin/storage/members', body, { token });
  if (res.statusCode !== 201) throw new Error(`create ${res.statusCode}: ${res.body}`);
  return adminStorageWriteSchema.parse(res.json()).member;
}

/** Waits until this process's configuration snapshot holds the member (the routes announce every change). */
export async function snapshotHas(h: Harness, id: number, check: (m: { status: string }) => boolean = () => true): Promise<void> {
  for (let i = 0; i < 300; i += 1) {
    const member = h.app.storagePool.current()?.byId.get(id);
    if (member && check(member)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`member ${id} not in the snapshot`);
}

/** The settings version a Test must pass under, as the worker computes it from its own view. */
export async function versionOf(h: Harness, id: number): Promise<string> {
  const view = await storageConfig(h.db.sql);
  const row = view.members.find((m) => m.id === id);
  if (!row) throw new Error(`member ${id} not in the worker's view`);
  return settingsVersion(storageMemberRecordOf(row));
}

export interface TestRecord {
  ok?: boolean;
  atMs?: number;
  dedicated?: boolean;
  steps?: { step: string; ok: boolean; ms: number; code?: string }[];
  /** The version it ran under (default: the member's current one). */
  version?: string;
  /** Also record it as the tested version (a passing Test does). */
  tested?: boolean;
}

/** Writes what the worker's Test writes: last_test, tested_version (on a pass) and the bucket verdicts. */
export async function recordTest(h: Harness, id: number, record: TestRecord = {}): Promise<string> {
  const version = record.version ?? (await versionOf(h, id));
  const ok = record.ok ?? true;
  const atMs = record.atMs ?? Date.now();
  const lastTest = { at: atMs, ok, settingsVersion: version, steps: record.steps ?? [{ step: 'connect', ok, ms: 12 }], dedicated: record.dedicated ?? true };
  await h.db.sql.query(
    `UPDATE storage_member_state
        SET last_test = $2::jsonb, tested_version = CASE WHEN $3 THEN $4 ELSE tested_version END,
            bucket_verdict = $5::jsonb, updated_at = now()
      WHERE member_id = $1`,
    [id, JSON.stringify(lastTest), record.tested ?? ok, version, JSON.stringify({ at: atMs, verdict: 'off', hint: null, buckets: [] })],
  );
  return version;
}

/** Sets worker state columns by hand (failing since, the last successful version, notices, the last check). */
export async function setState(h: Harness, id: number, columns: Record<string, unknown>): Promise<void> {
  const names = Object.keys(columns);
  const sets = names.map((name, i) => `${name} = $${i + 2}`).join(', ');
  await h.db.sql.query(`UPDATE storage_member_state SET ${sets}, updated_at = now() WHERE member_id = $1`, [id, ...names.map((n) => columns[n])]);
}
