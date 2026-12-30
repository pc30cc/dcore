import { addHiddenContact, hiddenContactsOf, removeHiddenContacts, type HiddenContactAdded } from '@app/db';
import { onlyCountryOf, wireTime, type HiddenContact, type HiddenContacts, type HiddenContactsSwitch } from '@app/shared';
import {
  BLOCK_DECK_DELAY_MS,
  SAFETY_QUEUE,
  applyHiddenNumberKv,
  safetyJobAttempts,
  safetyJobIds,
  safetyJobNames,
  useCounter,
  utcDay,
  type HiddenListsData,
} from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { normalizePhone, phoneHashes } from '../auth/otp.js';
import { nextId } from '../auth/sessions.js';
import { scrubbed } from '../lib/dbErrors.js';
import { HttpProblem } from '../lib/problem.js';

/**
 * Hidden from people I know (`/v1/me/hidden-contacts`): the phone numbers a
 * person hides from. Whoever signs in with one of them, now or later, never
 * finds the person in the app; the person's own lists stay as they are.
 *
 * The number is hashed on arrival and is never stored, answered or logged.
 * Nothing the person gets back says whether it belongs to a member: hiding
 * it runs the same statement, the same Valkey commands and the same delayed
 * job for a member and for a stranger, and gives the same answer.
 *
 * When Valkey cannot take its side the request answers 503 and a retry
 * finishes it (the number is hidden already: the same row, the same effects).
 */

/**
 * The lists prepared for a number's holder are cleared of who hides it once
 * more, when a deck refill or a list build that is running now is over: it
 * may have read its people just before. The job names the hidden number's
 * row, or the person whose number is another one now, never two people.
 */
export async function repeatHiddenLists(app: FastifyInstance, data: HiddenListsData): Promise<void> {
  await app.jobs.add(SAFETY_QUEUE, safetyJobNames.hiddenLists, safetyJobIds.hiddenLists(data), { ...data }, {
    delayMs: BLOCK_DECK_DELAY_MS,
    attempts: safetyJobAttempts.hiddenLists.attempts,
    backoffMs: safetyJobAttempts.hiddenLists.backoffMs,
  });
}

function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

export class HiddenContactsService {
  constructor(
    private readonly app: FastifyInstance,
    private readonly request: FastifyRequest,
  ) {}

  /** The switch; off, every route of this answers 403 (whoever is hidden stays hidden). */
  private open(): HiddenContactsSwitch {
    const settings = this.app.cfg.get().app['safety.hide'];
    if (!settings.enabled) throw new HttpProblem('hidden_contacts_off', { detail: 'Hiding from phone numbers is switched off.' });
    return settings;
  }

  /** `GET /v1/me/hidden-contacts`: each number's row and when, newest first. */
  async list(ownerId: string): Promise<HiddenContacts> {
    this.open();
    const rows = await scrubbed(() => hiddenContactsOf(this.app.pg, ownerId));
    return { items: rows.map((row) => ({ id: row.id, createdAt: wireTime(row.createdAtMs) })) };
  }

  /** `POST /v1/me/hidden-contacts`: the number's row, new or as it was. */
  async add(ownerId: string, phone: string): Promise<HiddenContact> {
    const { app } = this;
    const settings = this.open();
    const e164 = normalizePhone(phone, onlyCountryOf(app.brand));
    if (e164 === null) throw new HttpProblem('phone_invalid');
    const hashes = phoneHashes(app, e164);
    const current = hashes[0];
    if (!current) throw new HttpProblem('internal');
    const id = nextId(app);

    const now = Date.now();
    const day = app.keys.quota('hide', ownerId, utcDay(now));
    // Only a new number uses one up: every other outcome gives it back.
    const { allowed } = await useCounter(app.redis, day, settings.per_day, 2 * 86_400);
    const giveBack = async () => {
      if (allowed) await useCounter(app.redis, day, -1, 1, -1).catch(() => undefined);
    };
    let added: HiddenContactAdded;
    try {
      // With none left today there is room for no new number: the one hidden already is still answered.
      added = await scrubbed(() =>
        addHiddenContact(app.pg, { id, ownerId, hashes: hashes.map((h) => h.hash), kid: current.kid, max: allowed ? settings.max : 0 }),
      );
    } catch (error) {
      await giveBack();
      throw error;
    }
    if (added.outcome !== 'added') await giveBack();
    if (added.outcome === 'own') throw new HttpProblem('phone_own', { detail: 'This is your own number.' });
    if (added.outcome === 'full') {
      if (allowed) throw new HttpProblem('limit_reached', { detail: 'No more numbers can be hidden.', extensions: { limit: settings.max } });
      throw new HttpProblem('quota_exceeded', { extensions: { feature: 'hidden_contacts', resetsAt: wireTime(nextUtcMidnight(now)), canBuy: false } });
    }

    try {
      // The repeat first: once the lists are clear it is certain that they stay so.
      await repeatHiddenLists(app, { contactId: added.id });
      await applyHiddenNumberKv(app, ownerId, added.viewerId);
    } catch (error) {
      this.request.log.error({ err: error }, 'hidden number: Valkey side failed; the client retries');
      throw new HttpProblem('service_unavailable', { detail: 'Send the request again in a moment.', headers: { 'retry-after': '2' }, cause: error });
    }
    return { id: added.id, createdAt: wireTime(added.createdAtMs) };
  }

  /**
   * `DELETE /v1/me/hidden-contacts[/{id}]`: one number, or all of them;
   * nothing to remove is no error. The holder finds the person again as
   * their lists are made anew.
   */
  async remove(ownerId: string, contactId?: string): Promise<void> {
    this.open();
    await scrubbed(() => removeHiddenContacts(this.app.pg, ownerId, contactId));
  }
}
