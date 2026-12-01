import { describe, expect, it } from 'vitest';
import { isInSync, needsTest, repairClearsDirty, syncWalkClearsWalkNeeded, walkGrantsReadiness, type ReadinessState } from '../../../src/server/index.js';

const t = (iso: string) => new Date(`2026-11-30T${iso}Z`);
const ready: ReadinessState = {
  status: 'on',
  onRev: 7,
  syncedAt: t('10:00:00'),
  syncedFrom: 0,
  walkStartedAt: t('09:00:00'),
  dirtyAt: null,
  walkNeededAt: null,
  testedVersion: 'v1',
  settingsVersion: 'v1',
};

describe('In sync (the D10 table)', () => {
  it.each<[string, Partial<ReadinessState>, number[], number, string | null]>([
    ['ready', {}, [7, 8], 0, null],
    ['off', { status: 'off' }, [7], 0, 'off'],
    ['emptying', { status: 'emptying' }, [7], 0, 'off'],
    ['keys changed since the Test', { settingsVersion: 'v2' }, [7], 0, 'needs_test'],
    ['never tested', { testedVersion: null }, [7], 0, 'needs_test'],
    ['never synced', { syncedAt: null }, [7], 0, 'never_synced'],
    ['synced from another store', { syncedFrom: 3 }, [7], 0, 'other_primary'],
    ['a process still on an older rev', {}, [7, 6], 0, 'processes_behind'],
    ['no process reported', {}, [], 0, 'processes_behind'],
    ['a full walk is owed', { walkNeededAt: t('11:00:00') }, [7], 0, 'walk_needed'],
    ['the repair set has entries', { dirtyAt: t('11:00:00') }, [7], 0, 'dirty'],
    ['an entry arrived without dirty_at yet', {}, [7], 3, 'repair_pending'],
  ])('%s', (_label, patch, applied, repair, reason) => {
    const result = isInSync({ ...ready, ...patch }, 0, applied, repair);
    expect(result).toEqual({ inSync: reason === null, reason });
  });

  it('needs a Test whenever the settings version moved away from the tested one', () => {
    expect(needsTest({ testedVersion: 'v1', settingsVersion: 'v1' })).toBe(false);
    expect(needsTest({ testedVersion: 'v1', settingsVersion: 'v2' })).toBe(true);
    expect(needsTest({ testedVersion: null, settingsVersion: 'v1' })).toBe(true);
  });

  it('grants readiness from a walk only once every process applied the turn-on rev', () => {
    expect(walkGrantsReadiness(7, [7, 9])).toBe(true);
    expect(walkGrantsReadiness(7, [6, 9])).toBe(false);
    expect(walkGrantsReadiness(7, [])).toBe(false);
    expect(walkGrantsReadiness(null, [9])).toBe(false);
  });

  it('clears walk_needed_at only by a sync walk started after it', () => {
    expect(syncWalkClearsWalkNeeded(t('12:00:00'), t('11:00:00'))).toBe(true);
    expect(syncWalkClearsWalkNeeded(t('10:00:00'), t('11:00:00'))).toBe(false);
    expect(syncWalkClearsWalkNeeded(t('10:00:00'), null)).toBe(true);
  });

  it('clears dirty_at after a repair only when no entry arrived during the run', () => {
    expect(repairClearsDirty(t('12:00:00'), t('11:00:00'), 0)).toBe(true);
    // An entry added while the run went (dirty_at set again after its start) keeps it.
    expect(repairClearsDirty(t('12:00:00'), t('12:00:01'), 0)).toBe(false);
    expect(repairClearsDirty(t('12:00:00'), t('11:00:00'), 1)).toBe(false);
  });
});
