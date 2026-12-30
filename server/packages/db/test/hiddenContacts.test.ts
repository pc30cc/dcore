import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addHiddenContact,
  adminRemoveSocialPlan,
  attachPhone,
  blockUser,
  blockedPeople,
  cancelSocialPlan,
  contactHiders,
  createAccount,
  createMatch,
  createPool,
  decideSocialPlanRequest,
  deckCandidates,
  EXPLORE_KIND_CODES,
  exploreCandidates,
  exportAccount,
  hiddenContactPair,
  hiddenContactsOf,
  insertLikes,
  instrumentPool,
  mutualLikesAmong,
  mySocialPlans,
  nudgeFacts,
  pendingLikesChunk,
  profileFor,
  pushTargetsOf,
  receivedWaves,
  referralPendingLock,
  referralView,
  removeHiddenContacts,
  requestBox,
  requestSender,
  requestSocialPlan,
  runMigrations,
  sendMessageRequest,
  socialCandidates,
  socialHomeOf,
  socialPlanCandidates,
  socialPlanRequests,
  socialWave,
  acceptMessageRequest,
  statementCounter,
  visibleLikers,
  visiblePeers,
  visibleViewers,
  withTransaction,
  type ExploreListKind,
  type HiddenContactAdded,
  type Pool,
} from '../src/index.js';
import { createTempDatabase, hasDatabase, type TempDatabase } from './support.js';

/**
 * Hidden contacts (0083) on the real migrations. She hides a phone number;
 * whoever signs in with it finds her in no list, page or count the database
 * answers, also when they join later, and what she reads is the same byte
 * for byte. The rows follow the number, not the person: a sign-up, a changed
 * number, an account that leaves and one that comes back. An existing
 * conversation stays, a match is made only when she is the one who acts
 * second, and hiding a number is one statement whose answer has the same
 * shape whether or not the number belongs to anybody.
 */

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

// A resolution-7 H3 cell, its resolution-5 parent and a point near its centre.
const HOME = { cell: '608692970719281151', lat: 37.77352, lng: -122.41827 };
const HOME_R5 = BigInt('0x85283083fffffff').toString();
const WINDOW_DAYS = 30;
/** A number as the server knows it: its keyed hash. */
const number = () => randomBytes(32);

describe.skipIf(!hasDatabase)('hidden contacts', () => {
  let db: TempDatabase;
  let client: pg.Client;
  let pool: Pool;
  /** A field of the catalogue with an option, for a collection of Explore. */
  let field: { id: number; option: number };

  beforeAll(async () => {
    db = await createTempDatabase();
    client = new pg.Client({ connectionString: db.url });
    await client.connect();
    await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
    for (const role of ['app_rw', 'app_ro', 'app_maint']) {
      if ((await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount) continue;
      await client.query(`CREATE ROLE ${role} NOLOGIN`).catch(() => undefined);
    }
    await runMigrations({ connectionString: db.url, directory: MIGRATIONS, log: { info: () => undefined, warn: () => undefined } });
    pool = instrumentPool(createPool({ connectionString: db.url, applicationName: 'db-hidden-contacts-test', max: 4 }));
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO profile_field_defs (type, key, options) VALUES (1, 'hidden_contacts_test', '[{"id": 1, "active": true, "i18n": {"fa": "یک"}}]') RETURNING id::int AS id`,
    );
    field = { id: rows[0]!.id, option: 1 };
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await client?.end();
    await db?.drop();
  });

  const scalar = async <T>(text: string, params: unknown[] = []): Promise<T> => (await client.query<{ v: T }>(text, params)).rows[0]!.v;
  const nextId = () => scalar<string>('SELECT id_next()::text AS v');

  /** Signs a new account up with a phone number, as the API does (the identity's trigger runs). */
  async function signUp(phone: Buffer, otherHashes?: Buffer[]): Promise<string> {
    const userId = await nextId();
    const [identityId, newId, sessionId] = [await nextId(), await nextId(), await nextId()];
    await withTransaction(pool, (tx) =>
      createAccount(tx, {
        userId,
        identityId,
        provider: 1,
        subject: { kid: 1, hash: phone },
        ...(otherHashes ? { otherHashes } : {}),
        subjectSealed: null,
        tombstoneIdentityId: null,
        flags: 0,
        locale: 'fa',
        device: { newId, fingerprint: randomBytes(32), store: 1, appVersion: 120, locale: 'fa', model: 'Pixel 9' },
        session: { id: sessionId, refreshHash: randomBytes(32), idleDays: 90, store: 1, appVersion: 120 },
      }),
    );
    return userId;
  }

  /** What makes an account a person every list may hold: a birthday today, two photos, a place, social mode with a plan. */
  async function complete(userId: string, gender: 1 | 2): Promise<string> {
    await client.query(
      `UPDATE users SET birth_date = (current_date - interval '30 years')::date, gender = $2, status = 3, onboarding_step = 50, country = 'IR' WHERE id = $1`,
      [userId, gender],
    );
    await client.query(`INSERT INTO profiles (user_id, display_name, completeness, mode_social, show_birthday) VALUES ($1, 'p', 80, true, true)`, [userId]);
    await client.query(`INSERT INTO preferences (user_id, interested_in, intents) VALUES ($1, $2, 2)`, [userId, gender === 1 ? 4 : 2]);
    await client.query(
      `INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'IR', ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography)`,
      [userId, HOME.cell, HOME.lat, HOME.lng],
    );
    for (let position = 0; position < 2; position += 1) {
      await client.query(`INSERT INTO photos (id, user_id, position, status) VALUES (id_next(), $1, $2, 3)`, [userId, position]);
    }
    await client.query(`INSERT INTO profile_field_values (user_id, field_id, opt) VALUES ($1, $2, $3)`, [userId, field.id, field.option]);
    await client.query(`INSERT INTO social_profiles (user_id, purposes, on_map) VALUES ($1, 1, true)`, [userId]);
    return userId;
  }

  const person = async (phone: Buffer, gender: 1 | 2 = 1) => complete(await signUp(phone), gender);

  const hide = async (ownerId: string, hashes: Buffer | Buffer[], options: { id?: string; max?: number; kid?: number } = {}): Promise<HiddenContactAdded> =>
    addHiddenContact(pool, {
      id: options.id ?? (await nextId()),
      ownerId,
      hashes: Array.isArray(hashes) ? hashes : [hashes],
      kid: options.kid ?? 1,
      max: options.max ?? 300,
    });
  /** The row behind a number of hers: who it is held by (null: nobody), or undefined without one. */
  const heldBy = async (ownerId: string, hash: Buffer): Promise<string | null | undefined> =>
    (await client.query<{ v: string | null }>('SELECT viewer_id::text AS v FROM hidden_contacts WHERE owner_id = $1 AND subject_hash = $2', [ownerId, hash])).rows[0]?.v;
  const purge = async (userId: string) => {
    await client.query(`UPDATE users SET status = 7, deleted_at = now() - interval '400 days', deleted_via = 1 WHERE id = $1`, [userId]);
    expect(await scalar<string>(`SELECT account_purge($1) ->> 'outcome' AS v`, [userId])).toBe('purged');
  };
  async function plan(hostId: string): Promise<string> {
    const id = await nextId();
    await client.query(
      `INSERT INTO social_plans (id, host_id, purpose, title, starts_at, h3_r7, country, geo, capacity)
       VALUES ($1, $2, 1, 'A walk', now() + interval '3 hours', $3, 'IR', ST_SetSRID(ST_MakePoint($5, $4), 4326)::geography, 3)`,
      [id, hostId, HOME.cell, HOME.lat, HOME.lng],
    );
    return id;
  }
  const matchOf = async (actorId: string, targetId: string) => createMatch(pool, { matchId: await nextId(), actorId, targetId, source: 1 });

  // ─── Two people who did everything to each other but talk ────────────────

  interface Pair {
    her: string;
    him: string;
    plans: Record<string, string>;
  }

  /** Likes, views, first messages, waves and plan requests in both directions: every list of either could hold the other. */
  async function entangle(her: string, him: string): Promise<Pair> {
    const plans: Record<string, string> = { [her]: await plan(her), [him]: await plan(him) };
    for (const [from, to] of [[her, him], [him, her]] as const) {
      await client.query(`INSERT INTO likes (target_id, actor_id, id, kind) VALUES ($2, $1, id_next(), 1)`, [from, to]);
      await client.query(`INSERT INTO message_requests (id, from_id, to_id, body) VALUES (id_next(), $1, $2, 'hello')`, [from, to]);
      await client.query(`INSERT INTO social_waves (from_id, to_id) VALUES ($1, $2)`, [from, to]);
      await client.query(`INSERT INTO social_plan_requests (plan_id, user_id) VALUES ($1, $2)`, [plans[to], from]);
    }
    return { her, him, plans };
  }

  interface Place {
    read(viewer: string, other: string, pair: Pair): Promise<unknown>;
    /** Whether the answer shows, names or counts the other one; without it: their id is in the answer. */
    shows?(out: unknown): boolean;
  }

  const search = (viewerId: string) => ({
    viewerId,
    res: 5 as const,
    cells: [HOME_R5],
    country: 'IR',
    center: { lat: HOME.lat, lng: HOME.lng },
    radiusM: 25_000,
    likers: [],
    seed: '7',
  });
  const explore = (kind: ExploreListKind): Place => ({
    read: (viewer) =>
      exploreCandidates(pool, {
        ...search(viewer),
        kind,
        goal: kind === 'goal' ? 1 : null,
        newDays: 14,
        collection: kind === 'collection' ? { fieldId: field.id, options: [field.option] } : null,
        maxIdleDays: 45,
        limit: 100,
      }),
  });
  const people = (near: boolean): Place => ({
    read: (viewer) =>
      socialCandidates(pool, {
        viewerId: viewer,
        near,
        res: near ? 5 : 7,
        cells: [near ? HOME_R5 : HOME.cell],
        center: { lat: HOME.lat, lng: HOME.lng },
        radiusM: near ? 25_000 : null,
        purpose: null,
        limit: 60,
      }),
  });

  const PLACES: Record<string, Place> = {
    'the deck': { read: (viewer) => deckCandidates(pool, search(viewer), { maxIdleDays: 45, after: null, limit: 100 }) },
    'the deck of somebody they liked, waved at or boosted to': {
      read: async (viewer, other) =>
        (await deckCandidates(pool, { ...search(viewer), likers: [other] }, { maxIdleDays: 45, after: null, limit: 100 }, { ids: [other], maxIdleDays: 90 })).filter((c) => c.injected),
    },
    ...Object.fromEntries((Object.keys(EXPLORE_KIND_CODES) as ExploreListKind[]).map((kind) => [`Explore: ${kind}`, explore(kind)])),
    'social people nearby': people(true),
    'social people of a cell of the map': people(false),
    'the plans list': {
      read: (viewer) => socialPlanCandidates(pool, { viewerId: viewer, res: 5, cells: [HOME_R5], center: { lat: HOME.lat, lng: HOME.lng }, radiusM: 25_000, purpose: null, limit: 60 }),
    },
    'the requests of their plan': { read: (viewer, _other, pair) => socialPlanRequests(pool, pair.plans[viewer]!, viewer, 60) },
    'the count of requests of their plan': {
      read: async (viewer) => (await mySocialPlans(pool, viewer, 20)).hosting.map((p) => p.pending),
      shows: (out) => (out as number[]).some((n) => n > 0),
    },
    'the plans they asked to join': { read: async (viewer) => (await mySocialPlans(pool, viewer, 20)).joined },
    'the waves they received': { read: (viewer) => receivedWaves(pool, { userId: viewer, before: null, limit: 60 }) },
    'the likes list': { read: async (viewer, other) => (await visibleLikers(pool, viewer, [other])).people },
    'the visitors list': { read: async (viewer, other) => (await visibleViewers(pool, viewer, [other], WINDOW_DAYS)).people },
    'first messages received': { read: (viewer) => requestBox(pool, viewer, 'inbox', 20, null, WINDOW_DAYS) },
    'first messages sent': { read: (viewer) => requestBox(pool, viewer, 'sent', 20, null, WINDOW_DAYS) },
    'the sender of a first message': {
      read: (viewer, other) => requestSender(pool, other, viewer, WINDOW_DAYS),
      shows: (out) => {
        const sender = out as { visible: boolean; card: unknown };
        return sender.visible || sender.card !== null;
      },
    },
    'a profile opened by its id or link': {
      read: (viewer, other) => profileFor(pool, viewer, other, WINDOW_DAYS),
      shows: (out) => (out as { visible: boolean }).visible,
    },
    'any list checked against the rule (a campaign, a boost, a note)': { read: async (viewer, other) => [...(await visiblePeers(pool, viewer, [other], 1))] },
  };

  /** Every place at once, as text. */
  async function readAll(viewer: string, other: string, pair: Pair): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const [name, place] of Object.entries(PLACES)) out[name] = JSON.stringify(await place.read(viewer, other, pair));
    return out;
  }
  const shownIn = (reads: Record<string, string>, other: string): string[] =>
    Object.entries(PLACES)
      .filter(([name, place]) => (place.shows ? place.shows(JSON.parse(reads[name]!)) : reads[name]!.includes(`"${other}"`)))
      .map(([name]) => name);

  describe('every list', () => {
    const phone = number();
    let pair: Pair;
    /** What each reads while nothing is hidden, and while his number is. */
    let open: { her: Record<string, string>; him: Record<string, string> };
    let hidden: { her: Record<string, string>; him: Record<string, string> };

    beforeAll(async () => {
      const her = await person(number(), 2);
      // The number first, while nobody has it; then he joins.
      expect(await hide(her, phone)).toMatchObject({ outcome: 'added', viewerId: null });
      const him = await person(phone, 1);
      pair = await entangle(her, him);
      hidden = { her: await readAll(her, him, pair), him: await readAll(him, her, pair) };
      expect(await removeHiddenContacts(pool, her)).toBe(1);
      open = { her: await readAll(her, him, pair), him: await readAll(him, her, pair) };
    }, 60_000);

    it('shows each to the other everywhere while nothing is hidden', () => {
      expect(shownIn(open.her, pair.him)).toEqual(Object.keys(PLACES));
      expect(shownIn(open.him, pair.her)).toEqual(Object.keys(PLACES));
    });

    it.each(Object.keys(PLACES))('never shows her to the owner of the number, who joined later: %s', (name) => {
      const place = PLACES[name]!;
      if (place.shows) expect(place.shows(JSON.parse(hidden.him[name]!))).toBe(false);
      expect(hidden.him[name]).not.toContain(pair.her);
    });

    it.each(Object.keys(PLACES))('answers her the same, byte for byte: %s', (name) => {
      expect(hidden.her[name]).toBe(open.her[name]);
    });

    it('takes hold at once when the number is a member already, and lets go at once', async () => {
      expect(await hide(pair.her, phone)).toMatchObject({ outcome: 'added', viewerId: pair.him });
      expect(shownIn(await readAll(pair.him, pair.her, pair), pair.her)).toEqual([]);
      expect(await readAll(pair.her, pair.him, pair)).toEqual(open.her);
      expect(await removeHiddenContacts(pool, pair.her)).toBe(1);
      expect(await readAll(pair.him, pair.her, pair)).toEqual(open.him);
      expect(await readAll(pair.her, pair.him, pair)).toEqual(open.her);
    });

    it('leaves her out of the page and names her to the server only, so a count, a page and a cursor can leave her out', async () => {
      const other = await person(number(), 2);
      await hide(pair.her, phone);
      // Two likers, a page of one: his page holds the other one, not a gap.
      const likers = await visibleLikers(pool, pair.him, [pair.her, other], 1);
      expect(likers.people.map((p) => p.id)).toEqual([other]);
      expect(likers.hiders).toEqual([pair.her]);
      const viewers = await visibleViewers(pool, pair.him, [pair.her, other], WINDOW_DAYS, 1);
      expect(viewers.people.map((p) => p.id)).toEqual([other]);
      expect(viewers.hiders).toEqual([pair.her]);
      // Also with nobody to look up: the count needs them.
      expect(await visibleLikers(pool, pair.him, [])).toEqual({ people: [], hiders: [pair.her] });
      // Her own page is as ever.
      expect(await visibleLikers(pool, pair.her, [pair.him, other], 1)).toMatchObject({ people: [{ id: pair.him }], hiders: [] });
      expect(await contactHiders(pool, pair.him)).toEqual([pair.her]);
      expect(await contactHiders(pool, pair.her)).toEqual([]);
      await removeHiddenContacts(pool, pair.her);
    });

    it('takes one off the map for him where she is, and none for her', async () => {
      expect(await socialHomeOf(pool, pair.him)).toEqual({ cell: HOME.cell, hiderCells: [] });
      await hide(pair.her, phone);
      expect(await socialHomeOf(pool, pair.him)).toEqual({ cell: HOME.cell, hiderCells: [HOME.cell] });
      expect(await socialHomeOf(pool, pair.her)).toEqual({ cell: HOME.cell, hiderCells: [] });
      // The snapshot everyone shares does not count her while she is off the map: nothing to take off then.
      await client.query('UPDATE social_profiles SET on_map = false WHERE user_id = $1', [pair.her]);
      expect(await socialHomeOf(pool, pair.him)).toEqual({ cell: HOME.cell, hiderCells: [] });
      await client.query('UPDATE social_profiles SET on_map = true WHERE user_id = $1', [pair.her]);
      await removeHiddenContacts(pool, pair.her);
    });
  });

  // ─── The rule ─────────────────────────────────────────────────────────────

  it('holds one way and in context 1 only', async () => {
    const phone = number();
    const her = await person(number(), 2);
    const him = await person(phone);
    const sees = (viewer: string, target: string, ctx: number) => scalar<boolean>('SELECT can_see($1, $2, $3) AS v', [viewer, target, ctx]);
    const subset = async (viewer: string, target: string, ctx: number) => (await client.query('SELECT visible_subset($1, ARRAY[$2::bigint], $3)', [viewer, target, ctx])).rowCount === 1;
    const peers = async (viewer: string) => (await client.query<{ v: string }>('SELECT hidden_peers($1)::text AS v', [viewer])).rows.map((r) => r.v);
    await hide(her, phone);
    expect([await sees(him, her, 1), await sees(him, her, 2)]).toEqual([false, true]);
    expect([await sees(her, him, 1), await sees(her, him, 2)]).toEqual([true, true]);
    expect([await subset(him, her, 1), await subset(him, her, 2)]).toEqual([false, true]);
    expect([await subset(her, him, 1), await subset(her, him, 2)]).toEqual([true, true]);
    expect(await peers(him)).toEqual([her]);
    expect(await peers(her)).toEqual([]);
    // The rule without hidden numbers, for a pair that already talks.
    expect(await scalar<boolean>('SELECT pair_visible($1, $2, 1) AS v', [him, her])).toBe(true);
  });

  it('keeps a conversation the two already have, its profile and its reminders', async () => {
    const phone = number();
    const her = await person(number(), 2);
    const him = await person(phone);
    const match = await matchOf(him, her);
    expect(match?.created).toBe(true);
    const talk = async () => ({
      profile: await profileFor(pool, him, her, WINDOW_DAYS),
      listed: [...(await visiblePeers(pool, him, [her], 2))],
      reminder: (await nudgeFacts(pool, [{ matchId: match!.id, userId: him, withLast: true }]))[0]?.visible,
    });
    const before = await talk();
    expect(before).toMatchObject({ profile: { visible: true }, listed: [her], reminder: true });
    await hide(her, phone);
    expect(await talk()).toEqual(before);
    // Once it ended, he finds her nowhere.
    await client.query('UPDATE matches SET state = 2, ended_at = now(), ended_by = 1 WHERE id = $1', [match!.id]);
    expect((await profileFor(pool, him, her, WINDOW_DAYS)).visible).toBe(false);
  });

  it('makes a match when she is the one who acts second, never when he is', async () => {
    const phone = number();
    const her = await person(number(), 2);
    const him = await person(phone);
    await hide(her, phone);
    // He acts second, from a card that was on his phone: nothing.
    expect(await matchOf(him, her)).toBeNull();
    expect(await scalar<number>('SELECT count(id)::int AS v FROM matches WHERE $1 IN (user_lo, user_hi)', [her])).toBe(0);
    // Her own wish.
    expect(await matchOf(her, him)).toMatchObject({ created: true, state: 1 });
  });

  it('answers her like with his only when his came first, for the writer that looks for matches afterwards', async () => {
    const phone = number();
    const [her, second, him, stranger] = [await person(number(), 2), await person(number(), 2), await person(phone), await person(number())];
    await hide(her, phone);
    await hide(second, phone);
    const like = async (actorId: string, targetId: string) => {
      const id = await nextId();
      await client.query('INSERT INTO likes (target_id, actor_id, id, kind) VALUES ($1, $2, $3, 1)', [targetId, actorId, id]);
      return { id, actorId, targetId };
    };
    const pair = (l: { actorId: string; targetId: string }, hidden = false) => ({ actorId: l.actorId, targetId: l.targetId, hidden });
    // Hers first, then his from a card on his phone; his first, then hers; two people without anything hidden.
    const hersFirst = [await like(her, him), await like(him, her)] as const;
    const hisFirst = [await like(him, second), await like(second, him)] as const;
    const usual = [await like(her, stranger), await like(stranger, her)] as const;
    expect(await mutualLikesAmong(pool, [hersFirst[0]], WINDOW_DAYS)).toEqual([]);
    expect(await mutualLikesAmong(pool, [hisFirst[1]], WINDOW_DAYS)).toEqual([pair(hisFirst[1])]);
    expect(await mutualLikesAmong(pool, [usual[0]], WINDOW_DAYS)).toEqual([pair(usual[0])]);
    expect(await mutualLikesAmong(pool, [usual[1]], WINDOW_DAYS)).toEqual([pair(usual[1])]);
    // His own entry finds her like, and that no match may come of it: he is the one who acted second.
    expect(await mutualLikesAmong(pool, [hersFirst[1]], WINDOW_DAYS)).toEqual([pair(hersFirst[1], true)]);
    expect(await matchOf(him, her)).toBeNull();

    // The walk that makes lost inboxes anew: everybody waits as they did, but he not with her who liked him first.
    const kept = async () => (await pendingLikesChunk(pool, null, 1_000, WINDOW_DAYS)).filter((l) => !l.settled).map((l) => l.likeId);
    const all = [...hersFirst, ...hisFirst, ...usual].map((l) => l.id);
    expect((await kept()).filter((likeId) => all.includes(likeId)).sort()).toEqual(all.filter((likeId) => likeId !== hersFirst[1].id).sort());
    await removeHiddenContacts(pool, her);
    expect((await kept()).filter((likeId) => all.includes(likeId)).sort()).toEqual([...all].sort());
  });

  it('stores her like and tells him nothing; his is told to her as ever', async () => {
    const phone = number();
    const her = await person(number(), 2);
    const him = await person(phone);
    const third = await person(number(), 2);
    await hide(her, phone);
    const like = async (actorId: string, targetId: string, kind: 1 | 2 = 1) => ({ id: await nextId(), actorId, targetId, kind, itemKind: 0 as const, itemRef: null, comment: null, prepaid: false });
    const written = await insertLikes(pool, [await like(her, him, 2), await like(third, him), await like(him, her)], WINDOW_DAYS);
    expect(written.map((w) => ({ inserted: w.inserted, tell: w.tell, hiders: w.targetHiders }))).toEqual([
      { inserted: true, tell: false, hiders: [] },
      // Whoever tells him of the third one leaves her out of the number.
      { inserted: true, tell: true, hiders: [her] },
      { inserted: true, tell: true, hiders: [] },
    ]);
    expect(written[0]?.actorCard).toBeNull();
    expect((await pushTargetsOf(pool, him, true))?.hiders).toEqual([her]);
    expect((await pushTargetsOf(pool, him))?.hiders).toEqual([]);
    expect((await pushTargetsOf(pool, her, true))?.hiders).toEqual([]);
  });

  it('stores her first message and tells him nothing; he can neither write to her nor accept what he once saw', async () => {
    const phone = number();
    const her = await person(number(), 2);
    const him = await person(phone);
    const send = async (fromId: string, toId: string) =>
      sendMessageRequest(pool, { requestId: await nextId(), fromId, toId, body: 'hello', resendAfterDays: 14, pay: false, ledgerId: await nextId(), store: 1, crossStore: false, flags: 0 });
    const stranger = await person(number());
    const usual = await send(her, stranger);
    await hide(her, phone);
    const sent = await send(her, him);
    // The same answer to her as to anybody else; only `told` (the server's own) differs.
    expect({ ...sent, told: true, toCard: null }).toEqual({ ...usual, toCard: null });
    expect(usual).toMatchObject({ outcome: 'sent', told: true });
    expect(sent).toMatchObject({ outcome: 'sent', told: false });
    expect(await send(him, her)).toEqual({ outcome: 'not_found' });
    const requestId = await scalar<string>('SELECT id::text AS v FROM message_requests WHERE from_id = $1 AND to_id = $2', [her, him]);
    expect(await acceptMessageRequest(pool, requestId, him, await nextId(), await nextId())).toMatchObject({ outcome: 'not_found' });
    expect(await scalar<number>('SELECT status::int AS v FROM message_requests WHERE id = $1', [requestId])).toBe(1);
  });

  it('lets her wave and answers her as ever; he is not told, and his wave finds nobody', async () => {
    const phone = number();
    const her = await person(number(), 2);
    const him = await person(phone);
    await hide(her, phone);
    const wave = async (fromId: string, toId: string) => socialWave(pool, { fromId, toId, matchId: await nextId() });
    expect(await wave(her, him)).toEqual({ outcome: 'waved', notify: false });
    expect(await wave(him, her)).toEqual({ outcome: 'not_found' });
    // He waved before she hid: her wave back is her own wish.
    const second = await person(number(), 2);
    expect(await wave(him, second)).toEqual({ outcome: 'waved', notify: true });
    await hide(second, phone);
    expect(await wave(second, him)).toMatchObject({ outcome: 'matched' });
  });

  it('runs a plan with both: she joins his unseen, he cannot join hers, and he hears of its end only when they talk', async () => {
    const phone = number();
    const her = await person(number(), 2);
    const him = await person(phone);
    const guest = await person(number());
    const [hers, his] = [await plan(her), await plan(him)];
    // He asked before she hid; she said yes to both; then the conversation with him ended.
    for (const userId of [him, guest]) {
      expect(await requestSocialPlan(pool, { planId: hers, userId, message: null })).toMatchObject({ outcome: 'requested' });
      expect(await decideSocialPlanRequest(pool, { planId: hers, hostId: her, userId, accept: true, matchId: await nextId() })).toMatchObject({ outcome: 'accepted' });
    }
    await hide(her, phone);
    expect((await mySocialPlans(pool, him, 20)).joined.map((p) => p.id)).toEqual([hers]);
    await client.query('UPDATE matches SET state = 2, ended_at = now(), ended_by = 1 WHERE user_lo = least($1::bigint, $2::bigint) AND user_hi = greatest($1::bigint, $2::bigint)', [her, him]);
    expect((await mySocialPlans(pool, him, 20)).joined).toEqual([]);
    expect(await cancelSocialPlan(pool, hers, her)).toMatchObject({ outcome: 'cancelled', guests: [guest] });

    const third = await person(number(), 2);
    await hide(third, phone);
    expect(await requestSocialPlan(pool, { planId: his, userId: third, message: null })).toMatchObject({ outcome: 'requested', notify: false });
    expect(await decideSocialPlanRequest(pool, { planId: his, hostId: him, userId: third, accept: true, matchId: await nextId() })).toEqual({ outcome: 'not_found' });
    const thirds = await plan(third);
    expect(await requestSocialPlan(pool, { planId: thirds, userId: him, message: null })).toEqual({ outcome: 'not_found' });
    // Removed by the panel: the same people are told.
    await client.query(`INSERT INTO social_plan_requests (plan_id, user_id, status, decided_at) VALUES ($1, $2, 2, now()), ($1, $3, 2, now())`, [thirds, him, guest]);
    await client.query('UPDATE social_plans SET going = 2 WHERE id = $1', [thirds]);
    const removed = await adminRemoveSocialPlan(pool, { userId: third, planId: thirds, actionId: await nextId(), reasonCode: 1, reasonText: 'x', adminId: null });
    expect(removed).toMatchObject({ outcome: 'removed', guests: [guest] });
  });

  // ─── A block is another thing ─────────────────────────────────────────────

  it('never mixes with blocks: neither list holds the other, and lifting one leaves the other', async () => {
    const phone = number();
    const her = await person(number(), 2);
    const him = await person(phone);
    await hide(her, phone);
    expect(await blockedPeople(pool, her, 20)).toEqual([]);
    expect(await blockedPeople(pool, him, 20)).toEqual([]);
    // He blocked her before: she is nowhere to him, in this list neither; the block stands.
    await blockUser(pool, him, her);
    expect(await blockedPeople(pool, him, 20)).toEqual([]);
    expect(await scalar<number>('SELECT count(user_lo)::int AS v FROM blocks WHERE $1 IN (user_lo, user_hi)', [him])).toBe(1);
    await removeHiddenContacts(pool, her);
    expect((await blockedPeople(pool, him, 20)).map((b) => b.userId)).toEqual([her]);
    // She blocks him as well and hides his number again; the block lifted, the number stays hidden.
    await client.query('DELETE FROM blocks');
    await blockUser(pool, her, him);
    await hide(her, phone);
    expect((await blockedPeople(pool, her, 20)).map((b) => b.userId)).toEqual([him]);
    await client.query('DELETE FROM blocks');
    expect(await heldBy(her, phone)).toBe(him);
  });

  // ─── The rows follow the number ───────────────────────────────────────────

  it('follows the number through a sign-up, a changed number, somebody else taking it, a purge and a return', async () => {
    const [first, second] = [number(), number()];
    const her = await person(number(), 2);
    await hide(her, first);
    expect(await heldBy(her, first)).toBeNull();
    const him = await signUp(first);
    expect(await heldBy(her, first)).toBe(him);

    const attach = async (userId: string, hash: Buffer) => {
      const identityId = await nextId();
      return statementCounter.measure(() => withTransaction(pool, (tx) => attachPhone(tx, { userId, newIdentityId: identityId, subject: { kid: 1, hash }, sealed: randomBytes(40), purgedIdentityId: null })));
    };
    // He changes his number: he is let go, the row stays for whoever has the old number next.
    expect((await attach(him, second)).tally.statements).toBe(1);
    expect(await heldBy(her, first)).toBeNull();
    const next = await signUp(first);
    expect(await heldBy(her, first)).toBe(next);
    // The new number is hidden too: held when it is hidden, by whoever has it now.
    expect(await hide(her, second)).toMatchObject({ viewerId: him });
    expect(await heldBy(her, second)).toBe(him);

    // He leaves for good: her row stays, and he is hidden again when he comes back.
    await purge(him);
    expect(await heldBy(her, second)).toBeNull();
    const back = await signUp(second);
    expect(await heldBy(her, second)).toBe(back);

    // A Google account that adds the number is held as well.
    const google = await scalar<string>('INSERT INTO users (id) VALUES (id_next()) RETURNING id::text AS v');
    await client.query(`INSERT INTO auth_identities (id, user_id, provider, subject_hash) VALUES (id_next(), $1, 2, $2)`, [google, number()]);
    const third = number();
    await hide(her, third);
    await attach(google, third);
    expect(await heldBy(her, third)).toBe(google);

    // Her rows go with her.
    expect(await scalar<number>('SELECT count(id)::int AS v FROM hidden_contacts WHERE owner_id = $1', [her])).toBe(3);
    await purge(her);
    expect(await scalar<number>('SELECT count(id)::int AS v FROM hidden_contacts WHERE owner_id = $1', [her])).toBe(0);
  });

  it('keeps her own number out: refused while it is hers, held by nobody when she moves to one she hides', async () => {
    const [mine, next] = [number(), number()];
    const her = await signUp(mine);
    expect(await hide(her, mine)).toEqual({ outcome: 'own' });
    await hide(her, next);
    await withTransaction(pool, async (tx) => attachPhone(tx, { userId: her, newIdentityId: await nextId(), subject: { kid: 1, hash: next }, sealed: randomBytes(40), purgedIdentityId: null }));
    expect(await heldBy(her, next)).toBeNull();
    // Her old number is anybody's now.
    expect(await hide(her, mine)).toMatchObject({ outcome: 'added', viewerId: null });
    const him = await signUp(mine);
    expect(await heldBy(her, mine)).toBe(him);
  });

  it('finds a number under every key while the server has several', async () => {
    const [her, friend] = [await signUp(number()), await signUp(number())];
    // Hidden under the first key, and by a friend of hers under the second; he joins under the third, and the API gives his number's other hashes.
    const [first, second, third] = [number(), number(), number()];
    await hide(her, first);
    await hide(friend, second);
    const him = await signUp(third, [second, first]);
    expect(await heldBy(her, first)).toBe(him);
    expect(await heldBy(friend, second)).toBe(him);
    // The same number again, now hashed under all three: the same row, and still his.
    expect(await hide(her, [third, second, first], { kid: 3 })).toMatchObject({ outcome: 'kept', viewerId: him });
    expect(await hiddenContactsOf(pool, her)).toHaveLength(1);
    // A member under the first key is found by a number hidden under the third.
    const [earlier, between, later] = [number(), number(), number()];
    const member = await signUp(earlier);
    expect(await hide(her, [later, between, earlier], { kid: 3 })).toMatchObject({ outcome: 'added', viewerId: member });
    expect(await scalar<number>('SELECT hash_kid::int AS v FROM hidden_contacts WHERE subject_hash = $1', [later])).toBe(3);
    // He moves to a number she hides under the first key.
    const [asFirst, asSecond, asThird] = [number(), number(), number()];
    await hide(her, asFirst);
    const moved = await statementCounter.measure(async () =>
      withTransaction(pool, async (tx) => attachPhone(tx, { userId: him, newIdentityId: '1', subject: { kid: 3, hash: asThird }, otherHashes: [asSecond, asFirst], sealed: randomBytes(40), purgedIdentityId: null })),
    );
    expect(moved.tally.statements).toBe(2);
    expect(await heldBy(her, asFirst)).toBe(him);
    expect([await heldBy(her, first), await heldBy(friend, second)]).toEqual([null, null]);
  });

  it('misses nobody when the number is hidden at the very moment it signs up, whichever comes first', async () => {
    for (const hideFirst of [true, false]) {
      const phone = number();
      const her = await signUp(number());
      const [one, two] = [new pg.Client({ connectionString: db.url }), new pg.Client({ connectionString: db.url })];
      await Promise.all([one.connect(), two.connect()]);
      try {
        const him = await scalar<string>('INSERT INTO users (id) VALUES (id_next()) RETURNING id::text AS v');
        const add = (c: pg.Client, id: string) => c.query('SELECT hidden_contact_add($1, $2, ARRAY[$3::bytea], 1::smallint, 300)', [id, her, phone]);
        const join = (c: pg.Client, id: string) => c.query(`INSERT INTO auth_identities (id, user_id, provider, subject_hash) VALUES ($1, $2, 1, $3)`, [id, him, phone]);
        const [a, b] = [await nextId(), await nextId()];
        await one.query('BEGIN');
        await two.query('BEGIN');
        await (hideFirst ? add(one, a) : join(one, a));
        let done = false;
        const second = (hideFirst ? join(two, b) : add(two, b)).then(() => (done = true));
        await new Promise((resolve) => setTimeout(resolve, 150));
        // The second one waits for the number, then sees what the first one wrote.
        expect(done).toBe(false);
        await one.query('COMMIT');
        await second;
        await two.query('COMMIT');
        expect(await heldBy(her, phone)).toBe(him);
      } finally {
        await Promise.all([one.end(), two.end()]);
      }
    }
  });

  // ─── Hiding a number ──────────────────────────────────────────────────────

  it('answers alike for a member and a stranger, in one statement each, and keeps one row per number', async () => {
    const [memberNumber, strangerNumber] = [number(), number()];
    const her = await signUp(number());
    const member = await signUp(memberNumber);
    const add = async (hash: Buffer) => {
      const id = await nextId();
      return statementCounter.measure(() => hide(her, hash, { id }));
    };
    const [forMember, forStranger] = [await add(memberNumber), await add(strangerNumber)];
    expect(forMember.tally.statements).toBe(1);
    expect(forStranger.tally.statements).toBe(forMember.tally.statements);
    const shape = (r: HiddenContactAdded) => Object.entries(r).map(([k, v]) => [k, k === 'viewerId' ? 'the server alone' : k === 'outcome' ? v : typeof v]);
    expect(shape(forMember.result)).toEqual(shape(forStranger.result));
    expect(forMember.result).toMatchObject({ outcome: 'added', viewerId: member });
    expect(forStranger.result).toMatchObject({ outcome: 'added', viewerId: null });
    for (const [hash, before] of [[memberNumber, forMember.result], [strangerNumber, forStranger.result]] as const) {
      expect(await hide(her, hash)).toEqual({ ...before, outcome: 'kept' });
    }
    const list = await hiddenContactsOf(pool, her);
    expect(list.map((c) => Object.keys(c).sort())).toEqual([['createdAtMs', 'id'], ['createdAtMs', 'id']]);
    // Newest first.
    expect(list.map((c) => c.id)).toEqual([forStranger.result, forMember.result].map((r) => (r as { id: string }).id));
  });

  it('stops at the most a person may hide, and only for a new number', async () => {
    const her = await signUp(number());
    const [first, second, third] = [number(), number(), number()];
    expect((await hide(her, first, { max: 2 })).outcome).toBe('added');
    expect((await hide(her, second, { max: 2 })).outcome).toBe('added');
    expect(await hide(her, third, { max: 2 })).toEqual({ outcome: 'full' });
    expect((await hide(her, second, { max: 2 })).outcome).toBe('kept');
    // A second device at the same moment cannot pass the limit either.
    const other = await signUp(number());
    const ids = [await nextId(), await nextId(), await nextId(), await nextId()];
    const outcomes = await Promise.all(ids.map(async (id) => (await hide(other, number(), { id, max: 2 })).outcome));
    expect(outcomes.sort()).toEqual(['added', 'added', 'full', 'full']);
  });

  it('works for the application\'s own role, the triggers included', async (ctx) => {
    if (!(await scalar<boolean>(`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') AS v`))) ctx.skip();
    const [phone, next] = [number(), number()];
    const her = await signUp(number());
    const him = await scalar<string>('INSERT INTO users (id) VALUES (id_next()) RETURNING id::text AS v');
    const ids = [await nextId(), await nextId()];
    await withTransaction(pool, async (tx) => {
      await tx.query('SET LOCAL ROLE app_rw');
      expect(await addHiddenContact(tx, { id: ids[0]!, ownerId: her, hashes: [phone], kid: 1, max: 300 })).toMatchObject({ outcome: 'added', viewerId: null });
      await tx.query({ text: 'INSERT INTO auth_identities (id, user_id, provider, subject_hash) VALUES ($1, $2, 1, $3)', values: [ids[1], him, phone] });
      expect(await contactHiders(tx, him)).toEqual([her]);
      await attachPhone(tx, { userId: him, newIdentityId: '1', subject: { kid: 1, hash: next }, otherHashes: [phone], sealed: randomBytes(40), purgedIdentityId: null });
      expect(await contactHiders(tx, him)).toEqual([her]);
      expect(await hiddenContactsOf(tx, her)).toHaveLength(1);
      await tx.query({ text: 'UPDATE users SET status = 8, deleted_at = now() WHERE id = $1', values: [her] });
      expect(await contactHiders(tx, him)).toEqual([]);
    });
    // The read-only role counts days, never people.
    const may = (what: string) => scalar<boolean>(`SELECT has_function_privilege('app_ro', '${what}', 'EXECUTE') AS v`);
    expect(await may('hidden_contact_add(bigint, bigint, bytea[], smallint, integer)')).toBe(false);
    expect(await may('hidden_contacts_hold(bigint, bytea[])')).toBe(false);
  });

  it('finds the two behind a row for the follow-up only while it is there', async () => {
    const phone = number();
    const her = await person(number(), 2);
    const added = await hide(her, phone);
    if (!('id' in added)) throw new Error('not hidden');
    expect(await hiddenContactPair(pool, added.id)).toEqual({ ownerId: her, viewerId: null });
    const him = await signUp(phone);
    expect(await hiddenContactPair(pool, added.id)).toEqual({ ownerId: her, viewerId: him });
    await removeHiddenContacts(pool, her, added.id);
    expect(await hiddenContactPair(pool, added.id)).toBeNull();
  });

  it('removes one number or all of them, never somebody else\'s', async () => {
    const [her, other] = [await signUp(number()), await signUp(number())];
    const mine = (await hide(her, number())) as { id: string };
    const theirs = (await hide(other, number())) as { id: string };
    await hide(her, number());
    expect(await removeHiddenContacts(pool, her, theirs.id)).toBe(0);
    expect(await removeHiddenContacts(pool, her, mine.id)).toBe(1);
    expect(await removeHiddenContacts(pool, her, mine.id)).toBe(0);
    expect(await removeHiddenContacts(pool, her)).toBe(1);
    expect(await hiddenContactsOf(pool, other)).toHaveLength(1);
  });

  // ─── Exports and invites ──────────────────────────────────────────────────

  it('exports how many numbers and when, never a hash, and tells him nothing through his own export', async () => {
    const phone = number();
    const her = await person(number(), 2);
    const him = await person(phone);
    await blockUser(pool, him, her);
    const named = async (userId: string) => ((await exportAccount(pool, userId))!.data['blocks'] as { name: string | null }[]).map((b) => b.name);
    expect(await named(him)).toEqual(['p']);
    await hide(her, phone);
    await hide(her, number());
    const data = (await exportAccount(pool, her))!.data;
    expect(data['hiddenContacts']).toHaveLength(2);
    for (const at of data['hiddenContacts'] as unknown[]) expect(Number.isFinite(Date.parse(String(at)))).toBe(true);
    const text = JSON.stringify(data);
    expect(text).not.toContain(phone.toString('hex'));
    expect(text).not.toContain(phone.toString('base64'));
    expect(text).not.toContain(him);
    // As a deleted account reads.
    expect(await named(him)).toEqual([null]);
    expect((await exportAccount(pool, him))!.data['hiddenContacts']).toEqual([]);
  });

  it('counts an invited person to the inviter only when they had not hidden the number, and marks the claim for its decision', async () => {
    const phone = number();
    const inviter = await person(phone);
    await client.query(`INSERT INTO referral_codes (user_id, code) VALUES ($1, 'HYDE2345')`, [inviter]);
    const claim = async (inviteeId: string) => client.query('INSERT INTO referrals (invitee_id, inviter_id) VALUES ($1, $2)', [inviteeId, inviter]);
    const invited = async () => (await referralView(pool, inviter, { pendingDays: 30, cap: 10, windowDays: 30 })).invited;

    const early = await person(number(), 2);
    await claim(early);
    expect(await invited()).toBe(1);
    // Hidden after the claim: the number does not fall (a fall would tell).
    await hide(early, phone);
    expect(await invited()).toBe(1);
    // Hidden before it: the number does not rise.
    const late = await person(number(), 2);
    await hide(late, phone);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await claim(late);
    expect(await invited()).toBe(1);
    const lock = (id: string) => withTransaction(pool, (tx) => referralPendingLock(tx, id));
    expect((await lock(late))?.inviterHidden).toBe(true);
    const plain = await person(number(), 2);
    await claim(plain);
    expect((await lock(plain))?.inviterHidden).toBe(false);
    await client.query('UPDATE referrals SET status = 3, refuse_reason = 6, decided_at = now() WHERE invitee_id = $1', [late]);
    await expect(client.query('UPDATE referrals SET refuse_reason = 7 WHERE invitee_id = $1', [late])).rejects.toThrow('referrals_refuse_reason_check');
  });
});
