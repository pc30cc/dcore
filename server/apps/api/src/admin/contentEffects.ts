import type { SideEffects } from '@app/shared';
import { FIELDS_RESYNC_ATTEMPTS, FIELDS_RESYNC_DELAY_MS, FIELDS_RESYNC_JOB, FIELDS_RESYNC_JOB_ID, markFieldsDirty, requestCatalogueBump } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { afterCommit, worst } from './effects.js';

/**
 * What a committed catalogue change does outside the database, in this
 * order: the configuration is announced (every process loads it again; the
 * app's document and the worker's settings follow), a catalogue version bump
 * is asked for when cards show differently (applied at once, or kept
 * pending while a bump of the last ten minutes holds the gate), discovery's
 * filter columns are marked to be walked again, and the one debounced job
 * (`maint/fields-resync`, fixed id) is armed for two minutes later; edits
 * meanwhile add nothing to it, "Rebuild filters" runs it now, and one the
 * queue kept as failed is replaced. A failed step is logged and answered as
 * `sideEffects: 'failed'`; the write stands.
 */

export interface CatalogueChange {
  /** Anything changed: announce the configuration. */
  announce: boolean;
  /** Cards show differently (a field turned off or made private, a prompt turned off). */
  cards?: boolean;
  /** Discovery's filter columns change (a filter place given, the height column moved, a filtering field turned off or on). */
  filters?: boolean;
  /** A field became sensitive: the answers of people without the consent are to be deleted. */
  purge?: boolean;
  /** The panel's "Rebuild filters": the walk is armed at once. */
  now?: boolean;
}

/** The fixed job armed: added (again, when the queue kept a failed one), or run now when it waits and the call is "now". */
async function arm(app: FastifyInstance, delayMs: number): Promise<void> {
  await app.jobs.arm('maint', FIELDS_RESYNC_JOB, FIELDS_RESYNC_JOB_ID, {}, { delayMs, ...FIELDS_RESYNC_ATTEMPTS, transient: true });
}

export async function catalogueEffects(app: FastifyInstance, request: FastifyRequest, change: CatalogueChange): Promise<SideEffects> {
  const results: SideEffects[] = [];
  if (change.announce) results.push((await app.cfg.announce()) ? 'done' : 'failed');
  let armJob = change.filters === true || change.purge === true || change.now === true;
  if (change.cards) {
    results.push(
      await afterCommit(request, 'catalogue version', async () => {
        const bump = await requestCatalogueBump(app.redis, app.keys);
        if (bump.pending) armJob = true;
      }),
    );
  }
  if (change.filters || change.now) results.push(await afterCommit(request, 'filters marked', () => markFieldsDirty(app.redis, app.keys)));
  if (armJob) results.push(await afterCommit(request, 'fields-resync armed', () => arm(app, change.now ? 0 : FIELDS_RESYNC_DELAY_MS)));
  return worst(...results);
}
