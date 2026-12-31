import { randomUUID } from 'node:crypto';
import { requestSender } from '@app/db';
import { idFloor, messageRequestsPageSchema, realtimePayloads, sentRequestBodySchema, type MessageRequestItem } from '@app/shared';
import { cellCentre, cellDistanceKm, FakeRealtimePublisher, homeCell, shownDistance } from '@app/shared/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, seedUser, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { eventsOf, matchOf } from './chatSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The sender of a message request as the inbox and the `request` event show
 * them: the age and the rounded distance by the card's rules, `superliked`
 * only for a pending super like inside the likes window; the sent box and
 * the send's answer keep plain summaries; the inbox stays one statement and
 * the send adds one read after its own for the event, which checks the
 * visibility again: a sender hidden from the recipient between the send's
 * commit and that read (a block either way, a ban, a deletion, a snooze, the
 * test-account bit) sends no event, and the inbox does not list them.
 */

const DAY = 86_400_000;
const SUMMARY_KEYS = ['id', 'name', 'photo', 'verified'];

const HERE = homeCell({ lat: 41.03, lng: 28.98 });
/** About 7 km east of HERE. */
const EAST = homeCell({ lat: 41.03, lng: 29.065 });
const FAR_AWAY = homeCell({ lat: 35.7, lng: 51.4 });

/** A birth date that makes `years` old today (a month past the birthday, whatever the server's day). */
function bornYearsAgo(years: number): string {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  d.setUTCDate(d.getUTCDate() - 30);
  return d.toISOString().slice(0, 10);
}

describe.skipIf(!hasInfrastructure)('message request details (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: Harness;
  const realtime = new FakeRealtimePublisher();

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startHarness(db, {}, { realtime, jobs: new MemoryJobProducer() });
  }, 90_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  interface PersonOptions {
    cell?: string | null;
    travel?: string;
    hideAge?: boolean;
    hideDistance?: boolean;
    age?: number;
  }

  async function person(name: string, options: PersonOptions = {}): Promise<SeededUser> {
    const user = await seedUser(h, { name, birthDate: bornYearsAgo(options.age ?? 26) });
    await db.sql.query(`UPDATE profiles SET hide_age = $2, hide_distance = $3 WHERE user_id = $1`, [user.id, options.hideAge ?? false, options.hideDistance ?? false]);
    const cell = options.cell === undefined ? HERE : options.cell;
    if (cell !== null) {
      const centre = cellCentre(cell);
      await db.sql.query(
        `INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'TR', ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography)`,
        [user.id, cell, centre.lng, centre.lat],
      );
    }
    if (options.travel !== undefined) {
      const centre = cellCentre(options.travel);
      await db.sql.query(
        `UPDATE user_locations SET travel_until = now() + interval '2 days', travel_h3 = $2, travel_country = 'TR',
                travel_geo = ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography
          WHERE user_id = $1`,
        [user.id, options.travel, centre.lng, centre.lat],
      );
    }
    return user;
  }

  async function like(actor: SeededUser, target: SeededUser, kind: 1 | 2, id: string = h.app.ids.nextId()): Promise<void> {
    await db.sql.query(`INSERT INTO likes (target_id, actor_id, id, kind) VALUES ($1, $2, $3, $4)`, [target.id, actor.id, id, kind]);
  }

  async function request(from: SeededUser, to: SeededUser, body = 'hello', clientId: string = randomUUID()) {
    const sent = await call(h, '/v1/message-requests', { method: 'POST', token: from.token, body: { to: to.publicUid, body, clientId } });
    expect(sent.statusCode, sent.body).toBe(201);
    return { response: sent, request: sentRequestBodySchema.parse(sent.json()).request };
  }

  async function inbox(user: SeededUser) {
    const page = await call(h, '/v1/message-requests?box=inbox', { token: user.token });
    expect(page.statusCode, page.body).toBe(200);
    return { response: page, items: messageRequestsPageSchema.parse(page.json()).items };
  }

  async function inboxPeer(user: SeededUser, from: SeededUser): Promise<MessageRequestItem['peer']> {
    const peer = (await inbox(user)).items.find((i) => i.peer.id === from.publicUid)?.peer;
    expect(peer, `${from.publicUid} in the inbox`).toBeDefined();
    return peer!;
  }

  /** The own-account view and the plan cached, as after any earlier request. */
  async function warm(user: SeededUser): Promise<void> {
    expect((await call(h, '/v1/me/entitlements', { token: user.token })).statusCode).toBe(200);
    expect((await call(h, '/v1/message-requests?box=sent', { token: user.token })).statusCode).toBe(200);
  }

  function eventFrom(to: SeededUser, requestId: string) {
    const event = eventsOf(realtime, to.publicUid, 'request').find((e) => e.id === requestId);
    expect(event, 'the request event').toBeDefined();
    return realtimePayloads.request.parse(event!.d).request.from;
  }

  it('shows the age, the rounded distance and a pending super like in the inbox and the event', async () => {
    const me = await person('Mina');
    const sender = await person('Elnaz', { cell: EAST, age: 26 });
    await like(sender, me, 2);
    const { request: sent } = await request(sender, me);
    const km = cellDistanceKm(HERE, EAST);
    expect(km).toBeGreaterThan(5);
    const expected = { id: sender.publicUid, name: 'Elnaz', verified: false, age: 26, distance: shownDistance(km), superliked: true };
    // The inbox carries when they were last here too (they have just written).
    expect(await inboxPeer(me, sender)).toEqual({ ...expected, photo: null, lastSeenAt: expect.any(String) as string });
    expect(eventFrom(me, sent.id)).toEqual({ ...expected, photo: null });
  });

  it('leaves the age out when the sender hides it, as their card does', async () => {
    const me = await person('Mina');
    const sender = await person('Hidden age', { cell: EAST, hideAge: true });
    const { request: sent } = await request(sender, me);
    const peer = await inboxPeer(me, sender);
    expect(peer).not.toHaveProperty('age');
    expect(peer.distance).toEqual(shownDistance(cellDistanceKm(HERE, EAST)));
    expect(eventFrom(me, sent.id)).not.toHaveProperty('age');
  });

  it('shows "less than 2 km" below the floor, and measures from a traveller’s travel cell', async () => {
    const me = await person('Mina');
    const close = await person('Same cell', { cell: HERE });
    const traveller = await person('Traveller', { cell: FAR_AWAY, travel: HERE });
    await request(close, me);
    const { request: sent } = await request(traveller, me);
    expect((await inboxPeer(me, close)).distance).toEqual({ km: 2, lessThan: true });
    expect((await inboxPeer(me, traveller)).distance).toEqual({ km: 2, lessThan: true });
    expect(eventFrom(me, sent.id).distance).toEqual({ km: 2, lessThan: true });
  });

  it('leaves the distance out when the sender hides it or a cell is unknown', async () => {
    const me = await person('Mina');
    const hides = await person('Hides', { cell: EAST, hideDistance: true });
    const nowhere = await person('Nowhere', { cell: null });
    const { request: hidden } = await request(hides, me);
    const { request: unknown } = await request(nowhere, me);
    const peers = [await inboxPeer(me, hides), await inboxPeer(me, nowhere)];
    for (const peer of peers) expect(peer).not.toHaveProperty('distance');
    expect(peers.map((p) => p.age)).toEqual([26, 26]);
    expect(eventFrom(me, hidden.id)).not.toHaveProperty('distance');
    expect(eventFrom(me, unknown.id)).not.toHaveProperty('distance');
    // The recipient's own cell unknown: nobody's distance.
    const lost = await person('Lost', { cell: null });
    const sender = await person('Sender', { cell: EAST });
    const { request: toLost } = await request(sender, lost);
    expect(await inboxPeer(lost, sender)).not.toHaveProperty('distance');
    expect(eventFrom(lost, toLost.id)).not.toHaveProperty('distance');
  });

  it('sets superliked only for a pending super like inside the likes window', async () => {
    const me = await person('Mina');
    const plain = await person('Plain like');
    const old = await person('Old super like');
    const matched = await person('Matched');
    const fresh = await person('Fresh super like');
    await like(plain, me, 1);
    // A super like older than the window (30 days), in its own week's partition.
    const at = Date.now() - 35 * DAY;
    await db.sql.query(`SELECT partition_create('likes', to_timestamp($1::float8 / 1000))`, [at]);
    await like(old, me, 2, (idFloor(at) + 1n).toString());
    // A super like of a pair that matched while the request waited is no longer pending.
    await like(matched, me, 2);
    await like(fresh, me, 2);
    const plainSent = (await request(plain, me)).request;
    const oldSent = (await request(old, me)).request;
    const matchedSent = (await request(matched, me)).request;
    const freshSent = (await request(fresh, me)).request;
    await matchOf(h, matched.id, me.id);
    for (const [sender, sent] of [
      [plain, plainSent],
      [old, oldSent],
    ] as const) {
      expect(await inboxPeer(me, sender)).not.toHaveProperty('superliked');
      expect(eventFrom(me, sent.id)).not.toHaveProperty('superliked');
    }
    expect(await inboxPeer(me, matched)).not.toHaveProperty('superliked');
    expect(eventFrom(me, matchedSent.id).superliked).toBe(true);
    expect((await inboxPeer(me, fresh)).superliked).toBe(true);
    expect(eventFrom(me, freshSent.id).superliked).toBe(true);
    // A super like the other way round is not the sender's.
    const other = await person('Other way');
    await like(me, other, 2);
    await request(other, me);
    expect(await inboxPeer(me, other)).not.toHaveProperty('superliked');
  });

  it('keeps plain summaries in the sent box and the send’s answer', async () => {
    const sender = await person('Sender', { cell: EAST });
    const to = await person('Recipient', { cell: HERE });
    await like(to, sender, 2);
    await like(sender, to, 2);
    const { request: sent } = await request(sender, to);
    expect(Object.keys(sent.to).sort()).toEqual(SUMMARY_KEYS);
    const box = messageRequestsPageSchema.parse((await call(h, '/v1/message-requests?box=sent', { token: sender.token })).json());
    const item = box.items.find((i) => i.id === sent.id);
    expect(item).toBeDefined();
    // The summary alone: they have not been here yet.
    expect(item!.peer).toEqual({ id: to.publicUid, name: 'Recipient', photo: null, verified: false });
    // The recipient's inbox, by contrast, carries the details.
    expect(Object.keys(await inboxPeer(to, sender)).sort()).toEqual([...SUMMARY_KEYS, 'age', 'distance', 'lastSeenAt', 'superliked'].sort());
  });

  it('reads the inbox in one statement, and the send’s event in one read after the send', async () => {
    const me = await person('Mina');
    const senders = await Promise.all(['S1', 'S2', 'S3'].map((name, i) => person(name, { cell: i === 0 ? EAST : HERE })));
    await like(senders[0]!, me, 2);
    for (const sender of senders) await request(sender, me);
    // A hidden sender is scanned, never shown, and costs nothing more.
    const hidden = await person('Hidden');
    await request(hidden, me);
    await db.sql.query(`UPDATE users SET is_shadowbanned = true WHERE id = $1`, [hidden.id]);
    await inbox(me); // warms the own-account view
    const { response, items } = await inbox(me);
    expect(statements(response)).toBe(1);
    expect(items.map((i) => i.peer.id).sort()).toEqual(senders.map((s) => s.publicUid).sort());
    expect(items.find((i) => i.peer.id === senders[0]!.publicUid)?.peer).toMatchObject({ superliked: true, distance: shownDistance(cellDistanceKm(HERE, EAST)) });

    const from = await person('Warm');
    const to = await person('Target');
    await warm(from);
    const told = await request(from, to);
    expect(statements(told.response)).toBe(2);
    expect(eventFrom(to, told.request.id)).toMatchObject({ id: from.publicUid, age: 26, distance: { km: 2, lessThan: true } });

    // A sender the recipient may not see: no event, and the same count of statements, which would tell the sender so.
    const quiet = await person('Quiet');
    await db.sql.query(`UPDATE users SET is_shadowbanned = true WHERE id = $1`, [quiet.id]);
    await warm(quiet);
    const unseen = await request(quiet, to);
    expect(statements(unseen.response)).toBe(2);
    expect(eventsOf(realtime, to.publicUid, 'request').some((e) => e.id === unseen.request.id)).toBe(false);
  });

  /** Ways the recipient may stop seeing the sender (or the sender the recipient). */
  const hidings: [string, (from: SeededUser, to: SeededUser) => Promise<void>][] = [
    ['the recipient blocks the sender', (from, to) => block(to, from)],
    ['the sender blocks the recipient', (from, to) => block(from, to)],
    ['the sender is banned', async (from) => void (await db.sql.query(`UPDATE users SET status = 6 WHERE id = $1`, [from.id]))],
    ['the sender deletes their account', async (from) => void (await db.sql.query(`UPDATE users SET status = 7, deleted_at = now() WHERE id = $1`, [from.id]))],
    ['the sender snoozes', async (from) => void (await db.sql.query(`UPDATE users SET status = 4 WHERE id = $1`, [from.id]))],
    ['the sender becomes a test account', async (from) => void (await db.sql.query(`UPDATE users SET flags = flags | 1 WHERE id = $1`, [from.id]))],
  ];

  async function block(blocker: SeededUser, blocked: SeededUser): Promise<void> {
    const loFirst = BigInt(blocker.id) < BigInt(blocked.id);
    const [lo, hi] = loFirst ? [blocker.id, blocked.id] : [blocked.id, blocker.id];
    await db.sql.query(`INSERT INTO blocks (user_lo, user_hi, blocked_by) VALUES ($1, $2, $3)`, [lo, hi, loFirst ? 1 : 2]);
  }

  for (const [name, hide] of hidings) {
    it(`sends no event, and lists nothing in the inbox, when ${name} between the send and the read for the event`, async () => {
      const from = await person('Racer', { cell: EAST });
      const to = await person('Target');
      await like(from, to, 2);
      await warm(from);
      // The send has committed and its answer is being kept when the visibility changes: the event's read comes after.
      const clientId = randomUUID();
      const keep = h.app.redis.set.bind(h.app.redis) as (...args: unknown[]) => Promise<unknown>;
      let hidden = false;
      const seam = vi.spyOn(h.app.redis, 'set').mockImplementation((async (...args: unknown[]) => {
        if (!hidden && String(args[0]).endsWith(clientId)) {
          hidden = true;
          await hide(from, to);
        }
        return keep(...args);
      }) as never);
      let sent: Awaited<ReturnType<typeof request>>;
      try {
        sent = await request(from, to, 'hello', clientId);
      } finally {
        seam.mockRestore();
      }
      expect(hidden).toBe(true);
      // The read for the event still runs (one statement), and finds the sender hidden.
      expect(statements(sent.response)).toBe(2);
      expect(eventsOf(realtime, to.publicUid, 'request').some((e) => e.id === sent.request.id)).toBe(false);
      expect((await inbox(to)).items.some((i) => i.peer.id === from.publicUid)).toBe(false);
      // The read itself, for the pair as it is now: nothing of the sender.
      expect(await requestSender(h.app.pg, from.id, to.id, 30)).toEqual({ visible: false, held: false, card: null, distanceM: null, superliked: false });
    });
  }

  it('reads the sender for a pair that may see each other', async () => {
    const from = await person('Visible', { cell: EAST });
    const to = await person('Seer');
    await like(from, to, 2);
    const view = await requestSender(h.app.pg, from.id, to.id, 30);
    expect(view).toMatchObject({ visible: true, superliked: true });
    expect(typeof view.distanceM).toBe('number');
    expect(view.card).not.toBeNull();
  });
});
