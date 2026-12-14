import type { StorageCopies, StorageKind, StorageMemberSource, StorageMemberStatus, StorageType } from '../../api/adminStorage.js';
import type { StorageDriver } from './driver.js';

/**
 * A process's immutable picture of the storage pool, built by the worker on
 * every config move (`cfg:v`) from one statement, and replaced by reference:
 * a job reads it once when it starts (the photo pipeline when it queues
 * copies at its end) and keeps that picture to its end. Deletes never depend
 * on a view: the ledger's targets are computed in SQL when a row changes.
 */

export interface StorageViewMember {
  readonly id: number;
  readonly name: string;
  readonly kind: StorageKind;
  readonly type: StorageType;
  readonly status: StorageMemberStatus;
  readonly source: StorageMemberSource;
  readonly encrypt: boolean;
  readonly copies: StorageCopies;
  readonly everOn: boolean;
  /** When it stopped receiving copies (turned off or abandoned); null while on. */
  readonly copiesUntil: Date | null;
  /** The hash of location, settings and secret fingerprints. */
  readonly settingsVersion: string;
  /** The settings version of its last passing Test (another one: it needs a Test). */
  readonly testedVersion: string | null;
  /** Its identity mark (32 hex), when one is recorded. */
  readonly mark: string | null;
  readonly concurrency: number;
  /** Requests (S3) or commands (FTP) per second. */
  readonly maxRps: number;
  /** Null when the member cannot be reached: retired, its seal unreadable. */
  readonly driver: StorageDriver | null;
  /** Its opened data key (encrypted members only). */
  readonly dataKey: Uint8Array | null;
  /** Database backup files are copied to it while it is on (storage_members.backups); absent: not marked. */
  readonly backups?: boolean | undefined;
}

export interface StorageView {
  readonly rev: number;
  readonly deploymentId: string;
  /** `storage_pool.primary_id` (0 in this stage): every rule about "the primary" reads it. */
  readonly primaryId: number;
  readonly members: ReadonlyMap<number, StorageViewMember>;
}

/** A frozen view. */
export function createStorageView(input: { rev: number; deploymentId: string; primaryId: number; members: readonly StorageViewMember[] }): StorageView {
  if (!/^[0-9a-f]{32}$/.test(input.deploymentId)) throw new TypeError('not a deployment id');
  const members = new Map<number, StorageViewMember>();
  for (const member of input.members) {
    if (members.has(member.id)) throw new TypeError('a member appears twice');
    members.set(member.id, Object.freeze({ ...member }));
  }
  if (!members.has(input.primaryId)) throw new TypeError('the primary is not a member');
  return Object.freeze({ rev: input.rev, deploymentId: input.deploymentId, primaryId: input.primaryId, members });
}

export function viewPrimary(view: StorageView): StorageViewMember {
  return view.members.get(view.primaryId)!;
}

/** The mirrors that are on (copies go to these), in id order. */
export function viewMirrorsOn(view: StorageView): StorageViewMember[] {
  return [...view.members.values()].filter((m) => m.id !== view.primaryId && m.status === 'on').sort((a, b) => a.id - b.id);
}
