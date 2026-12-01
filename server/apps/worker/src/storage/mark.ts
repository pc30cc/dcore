import { randomBytes } from 'node:crypto';
import { storageMarkRecorded } from '@app/db';
import { envMemberPlaces, storageMarkDataSchema, storageMarkKey } from '@app/shared/server';
import type { Job } from 'bullmq';
import type { JobContext } from '../queues/types.js';
import { placesHashOf } from './pool.js';

/**
 * `storage-ctl/mark` (`mark.<member>.<ms>`):
 *
 * - `reset` ("Write a new mark", after a Test found the recorded one
 *   missing): refused with `credentials_changed` unless the member's
 *   settings version is the one the request was made under and the one the
 *   recorded mark was last seen with (new keys or settings could reach
 *   another folder or tenant), and refused when a foreign deployment's or
 *   another member's mark is there. The new mark is written into every bucket
 *   and recorded; readiness is voided (a full sync walk is owed); the pool's
 *   rev and `cfg:v` move.
 * - `same_store` (the owner confirmed a retired deployment store was the
 *   same store under another spelling): the deployment store's mark body
 *   names its current places again.
 */

export class StorageMarkRefused extends Error {
  constructor(readonly code: 'credentials_changed' | 'foreign_deployment' | 'location_taken' | 'no_driver' | 'not_found') {
    super(`a new mark is refused: ${code}`);
    this.name = 'StorageMarkRefused';
  }
}

export async function markJob(job: Job, context: JobContext): Promise<{ outcome: 'written'; memberId: number }> {
  const data = storageMarkDataSchema.parse(job.data);
  const pool = context.services.storage;
  if (!pool) throw new StorageMarkRefused('no_driver');
  const view = await pool.refresh(true);
  const member = view?.members.get(data.memberId);
  if (!view || !member) throw new StorageMarkRefused('not_found');
  if (!member.driver) throw new StorageMarkRefused('no_driver');
  const driver = member.driver;
  const body = (places?: string) => new TextEncoder().encode(JSON.stringify(places ? { v: 1, places } : { v: 1 }));

  if (data.reason === 'same_store') {
    const env = context.config.storage;
    if (member.id !== view.primaryId || !env || !member.mark) throw new StorageMarkRefused('not_found');
    const placesHash = placesHashOf(envMemberPlaces(env).map((p) => p.hash));
    const key = storageMarkKey(view.deploymentId, member.mark);
    for (const bucket of driver.buckets) await driver.put(bucket, key, body(placesHash), { contentType: 'application/json' });
    await storageMarkRecorded(pool.pg, { memberId: member.id, mark: member.mark, settingsVersion: member.settingsVersion, placesHash, reset: false });
    await pool.notice(member.id, { clear: ['place_changed', 'moved', 'location_conflict'] });
    await pool.announce();
    await pool.refresh(true);
    return { outcome: 'written', memberId: member.id };
  }

  const details = pool.detailsOf(member.id);
  if (member.id === view.primaryId || member.source !== 'panel') throw new StorageMarkRefused('not_found');
  if (data.settingsVersion !== member.settingsVersion || details?.markSeenVersion !== member.settingsVersion) throw new StorageMarkRefused('credentials_changed');
  const listed = pool.liveMarks(view, await driver.marks());
  if (listed.marks.some((m) => m.deploymentId !== view.deploymentId)) throw new StorageMarkRefused('foreign_deployment');
  if (listed.marks.some((m) => m.mark !== member.mark)) throw new StorageMarkRefused('location_taken');
  const mark = randomBytes(16).toString('hex');
  const key = storageMarkKey(view.deploymentId, mark);
  for (const bucket of driver.buckets) await driver.put(bucket, key, body(), { contentType: 'application/json' });
  await storageMarkRecorded(pool.pg, { memberId: member.id, mark, settingsVersion: member.settingsVersion, reset: true });
  await pool.announce();
  await pool.refresh(true);
  return { outcome: 'written', memberId: member.id };
}
