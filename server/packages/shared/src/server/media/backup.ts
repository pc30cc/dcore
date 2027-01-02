import type { Redis } from 'ioredis';
import { mediaBackupStateSchema, type MediaBackupAction, type MediaBackupState } from '../../api/mediaHomes.js';
import type { KeyBuilder } from '../kv/keys.js';
import type { MediaPlace } from './homes.js';

/**
 * The backup of the apps' pictures, voices and videos: plain files in a
 * folder of the server that only the worker has (`worker/src/media/backup.ts`).
 * The API asks for a run and shows how the last one went; both meet here.
 */

/** What is backed up; `e/` (what a report's evidence names) never leaves the deployment's own store. */
export const MEDIA_BACKUP_PREFIXES: readonly { place: MediaPlace; prefix: string }[] = [
  { place: 'media', prefix: 'p/' },
  { place: 'media', prefix: 'pv/' },
  { place: 'media', prefix: 'vp/' },
  { place: 'private', prefix: 'e/' },
  { place: 'private', prefix: 'm/' },
];

export function mediaBackupKeys(keys: KeyBuilder) {
  return {
    /** The run asked for in the panel. */
    asked: () => keys.raw('mb', 'asked'),
    state: () => keys.raw('mb', 'state'),
    lease: () => keys.raw('mb', 'lease'),
  };
}

export const MEDIA_BACKUP_NONE: MediaBackupState = { paths: { backup: null, store: null }, running: null, last: null, restored: null, triedAt: null, error: null };

export function readMediaBackupState(raw: string | null): MediaBackupState {
  if (!raw) return MEDIA_BACKUP_NONE;
  try {
    const parsed = mediaBackupStateSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : MEDIA_BACKUP_NONE;
  } catch {
    return MEDIA_BACKUP_NONE;
  }
}

/** `backup:1767350000000`: what was asked, and when (its name). */
export function parseMediaBackupAsk(raw: string | null): MediaBackupAction | null {
  const kind = raw?.slice(0, raw.indexOf(':'));
  return kind === 'backup' || kind === 'restore' ? kind : null;
}

export async function askMediaBackup(redis: Redis, keys: KeyBuilder, action: MediaBackupAction): Promise<void> {
  await redis.set(mediaBackupKeys(keys).asked(), `${action}:${Date.now()}`);
}

/** The run that waits for the worker, and how the runs so far went. */
export async function mediaBackupStanding(redis: Redis, keys: KeyBuilder): Promise<{ asked: MediaBackupAction | null; state: MediaBackupState }> {
  const names = mediaBackupKeys(keys);
  const [asked, state] = await redis.mget(names.asked(), names.state());
  return { asked: parseMediaBackupAsk(asked ?? null), state: readMediaBackupState(state ?? null) };
}
