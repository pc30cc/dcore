import { controlEndKey, controlKey, storedEnd, type BrakeId } from '@app/shared';
import { deckSettingsOf } from '../src/deck/settings.js';
import type { JobContext } from '../src/index.js';
import type { TestDatabase } from './db.js';

/** Writes rows of `app_config` as the panel's API does (null: the row goes), and has the process load them. */
export async function writeRows(db: TestDatabase, { redis, services, log }: JobContext, rows: Record<string, unknown>): Promise<void> {
  for (const [key, value] of Object.entries(rows)) {
    if (value === null) await db.admin.query('DELETE FROM public.app_config WHERE key = $1', [key]);
    else {
      await db.admin.query(`INSERT INTO public.app_config (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(value)]);
    }
  }
  await redis.incr(services.keys.configVersion());
  await deckSettingsOf(services, redis, log).get({ fresh: true });
}

/** The rows of a brake that is closed until `untilMs` (null: until somebody opens it). */
export function closedRows(id: BrakeId, untilMs: number | null): Record<string, unknown> {
  return { [controlKey(id)]: false, [controlEndKey(id)]: storedEnd({ untilMs, sinceMs: Date.now() - 60_000, by: null }) };
}

/** The same brake opened by hand. */
export function openRows(id: BrakeId): Record<string, unknown> {
  return { [controlKey(id)]: null, [controlEndKey(id)]: null };
}
