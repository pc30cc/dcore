import { describe, expect, it } from 'vitest';
import {
  auditTarget,
  codeTables,
  storageCopies,
  storageCopiesValues,
  storageDeleteError,
  storageDeleteKind,
  storageDirtyReason,
  storageKind,
  storageKinds,
  storageMemberStatus,
  storageMemberStatuses,
  storagePlaceRole,
  storagePreset,
  storageS3Presets,
  storageWalkReason,
} from '../../../src/index.js';
import { queueJobs, queueNames, runnableTasks, isRetryable, isRunnable } from '../../../src/server/index.js';

/**
 * The storage pool's code tables (migration 0042; the SQL comments are held
 * against them by sql.test.ts) name exactly what the stored shapes name, and
 * its two queues are in the queue table with their jobs.
 */

describe('storage codes', () => {
  it('name the same kinds, presets, statuses and copies as the stored shapes', () => {
    expect(storageKind.names).toEqual([...storageKinds]);
    expect(storagePreset.names).toEqual([...storageS3Presets]);
    expect(storageMemberStatus.names).toEqual([...storageMemberStatuses]);
    expect(storageCopies.names).toEqual([...storageCopiesValues]);
  });

  it('are in the list the SQL comments are checked against, with audit target 23', () => {
    for (const table of [storageKind, storagePreset, storageMemberStatus, storageCopies, storagePlaceRole, storageDirtyReason, storageWalkReason, storageDeleteKind, storageDeleteError]) {
      expect(codeTables).toContain(table);
    }
    expect(auditTarget.code('storage')).toBe(23);
    expect(storageDeleteKind.code('gone')).toBe(1);
    expect(storageDeleteError.codes).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
  });
});

describe('storage queues', () => {
  it('run the copy lane and the control lane apart, every job named', () => {
    expect(queueNames).toContain('storage');
    expect(queueNames).toContain('storage-ctl');
    expect(queueJobs.storage).toEqual(['copy', 'fanout', 'recopy', 'delete', 'walk', 'check', 'sweep', 'backups']);
    expect(queueJobs['storage-ctl']).toEqual(['test', 'mark', 'tick', 'daily', 'weekly']);
  });

  it('retry the data lane and the schedulers, run the schedulers by hand, never a Test, a mark or the tick', () => {
    for (const name of queueJobs.storage) expect(isRetryable('storage', name), name).toBe(true);
    expect(isRetryable('storage-ctl', 'daily')).toBe(true);
    expect(isRetryable('storage-ctl', 'weekly')).toBe(true);
    for (const name of ['test', 'mark', 'tick']) expect(isRetryable('storage-ctl', name), name).toBe(false);
    expect(runnableTasks.filter((t) => t.queue === 'storage-ctl').map((t) => t.name)).toEqual(['daily', 'weekly']);
    expect(isRunnable('storage-ctl', 'tick')).toBe(false);
    expect(isRunnable('storage', 'walk')).toBe(false);
    expect(isRunnable('storage', 'backups')).toBe(false);
  });
});
