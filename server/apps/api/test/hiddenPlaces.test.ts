import {
  blockListSchema,
  conversationsPageSchema,
  deckPageSchema,
  explorePageSchema,
  isBirthday,
  likesPageSchema,
  messageRequestsPageSchema,
  messagesPageSchema,
  profileOpenerSchema,
  quickPassesPageSchema,
  referralInfoSchema,
  socialMapSchema,
  socialMyPlansSchema,
  socialPeoplePageSchema,
  socialPlanAnswerSchema,
  socialPlanRequestsSchema,
  socialPlansPageSchema,
  socialWavesPageSchema,
  swipesResponseSchema,
  userChannel,
  viewsPageSchema,
  type AuthResult,
} from '@app/shared';
import {
  CdnUrlSigner,
  FakeGoogleIdTokenVerifier,
  FakeObjectStorage,
  FakeRealtimePublisher,
  FakeSmsSender,
  cellCentre,
  cellIdToHex,
  homeCell,
  likePlaceholder,
  likeWeek,
  type MediaStore,
} from '@app/shared/server';
import { deckQueue, maintQueue, pushQueue, safetyQueue } from '@app/worker';
import type { LightMyRequestResponse } from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuthSettingsHolder } from '../src/auth/settings.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, row, seedUser, setAppConfig, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { device, settingsWith, signInWithPhone, type AuthHarness } from './authSupport.js';
import { startChatPipeline, type ChatPipeline } from './chatSupport.js';
import { eventsOf, startPipeline, type Pipeline } from './socialSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Hidden from people I know, in every place that shows, names or counts a
 * person: the API with the worker's halves beside it, on one database and
 * Valkey.
 *
 * Six women do all there is to do with a man, each what leads to one kind of
 * place, and six more do the same but hide from nobody. Two men with the same
 * facts read every place: `him`, whose number the first six hid before he
 * existed, and `other`, whom they hide only later. So each place has its own
 * check, and each check has somebody it does find. What the women read is
 * compared byte for byte around every change.
 */

type Role = 'found' | 'passed' | 'quick' | 'blocked' | 'asked' | 'friend';
/** What the women of each role and the man do: she likes, opens, writes, waves and asks to join; she likes and he passes; he passes quickly; he blocks; he likes, writes, waves and asks to join; both like. */
const ROLES: readonly Role[] = ['found', 'passed', 'quick', 'blocked', 'asked', 'friend'];
/** The women whose names start with it hide a number; the others hide from nobody. */
const HIDES = 'Nia';
const OPEN = 'Ava';
const TABS = ['top', 'online', 'nearby', 'new', 'marriage', 'birthday', 'weekly'] as const;

const HOUR = 3_600_000;
const HOME = homeCell({ lat: 35.6892, lng: 51.389 });
const NEAR = homeCell({ lat: 35.72, lng: 51.42 });
const BOX = '51.38,35.68,51.44,35.74';

interface Person extends SeededUser {
  name: string;
}
interface Woman extends Person {
  role: Role;
  plan: string;
  /** What only she is known by: her id, name, line, plan, words, photos and their blurhash. */
  marks: string[];
}
interface Man extends Person {
  number: string;
  plan: string;
  code: string;
}

interface Read {
  people?: string[];
  count?: number;
}
interface Place {
  name: string;
  /** The route it is read at, as the API's document writes it. */
  route: string;
  /** Whose act leads there. */
  role: Role;
  /** Its people are named only with the plan; without it a placeholder stands for each. */
  locked?: true;
  read(he: Man): Promise<Read>;
  /** Its number while they hide from him, and while nobody does. */
  counts?: readonly [hidden: number, all: number];
}

describe.skipIf(!hasInfrastructure)('hidden contacts: every place', () => {
  let db: TestDatabase;
  let h: Harness;
  let pipeline: Pipeline;
  let chat: ChatPipeline;
  let auth: AuthHarness;
  const realtime = new FakeRealtimePublisher();
  const jobs = new MemoryJobProducer();
  const sms = { kavenegar: new FakeSmsSender('kavenegar'), smsir: new FakeSmsSender('smsir'), telnyx: new FakeSmsSender('telnyx') };
  const google = new FakeGoogleIdTokenVerifier();
  const settings = new AuthSettingsHolder(settingsWith());
  const media: MediaStore = {
    storage: new FakeObjectStorage(),
    privateBucket: 'uploads',
    mediaBucket: 'media',
    urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: 'hidden-places-cdn-signing-key-0123456', scheme: 'hmac' }),
  };

  const women = new Map<string, Woman>();
  let him: Man;
  let other: Man;
  /** Somebody the women do everything with first, so what they do with the two after is done alike. */
  let guest: Man;
  /** What each place told `other` while nobody hid from him; `locked`: its answer without the plan. */
  const everyone = new Map<string, Read & { locked?: string }>();
  /** Every answer each man got, by his id, less the ids he sent himself. */
  const heard = new Map<string, string[]>();
  /** What each act of a woman answered, by act and man. */
  const acts = new Map<string, Record<string, { status: number; body: string; statements: number; commands: string[] }>>();
  /** What each act of `him` towards the women who hide from him answered. */
  const tried = new Map<string, LightMyRequestResponse>();

  let serial = 0;
  const number = () => {
    serial += 1;
    return `+98936${String((Date.now() + serial * 104_729) % 10_000_000).padStart(7, '0')}`;
  };
  const her = (role: Role, name = HIDES): Woman => women.get(`${name} ${role}`)!;
  const hiding = () => ROLES.map((role) => her(role));
  /** A photo's blurhash: dark for the women who hide and light for the others, so the tone a closed person leaves in a list says which of them it stands for. */
  const blurhashOf = (name: string) => `L6${name.startsWith(HIDES) ? '3up2' : 'P%CX'}${name.replace(' ', '').padEnd(22, '0')}`;
  const [darkTone, lightTone] = [likePlaceholder(blurhashOf(HIDES)), likePlaceholder(blurhashOf(OPEN))];
  const hidesFrom = (name: string) => name.startsWith(HIDES);
  /** The women among the people of a place: men find each other in social mode too. */
  const ofWomen = (people: readonly string[]) => people.filter((name) => women.has(name)).sort();
  const nobody = () => h.app.publicIds.user.encode(h.app.ids.nextId());

  // ─── People ────────────────────────────────────────────────────────────

  /** A birth date whose Persian day is today, thirty years ago. */
  function bornToday(): string {
    const now = Date.now();
    return [-2, -1, 0, 1, 2]
      .map((n) => {
        const day = new Date(now + n * 86_400_000);
        day.setUTCFullYear(1996);
        return day.toISOString().slice(0, 10);
      })
      .find((date) => isBirthday(date, now))!;
  }

  /** Everything a complete, active person has, so every place may hold them. */
  async function settle(id: string, o: { name: string; gender: 1 | 2; cell: string; line: string; blurhash: string }): Promise<void> {
    await db.sql.query(`UPDATE users SET status = 3, birth_date = $2, gender = $3, country = 'IR', onboarding_step = 0 WHERE id = $1`, [id, bornToday(), o.gender]);
    await db.sql.query(
      `INSERT INTO profiles (user_id, display_name, about, text_state, mode_social, show_birthday) VALUES ($1, $2, 'Hello', 2, true, true)
       ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name, about = 'Hello', text_state = 2, mode_social = true, show_birthday = true`,
      [id, o.name],
    );
    await db.sql.query(
      `INSERT INTO preferences (user_id, interested_in, intents) VALUES ($1, $2, 4) ON CONFLICT (user_id) DO UPDATE SET interested_in = EXCLUDED.interested_in, intents = 4`,
      [id, o.gender === 1 ? 4 : 2],
    );
    const centre = cellCentre(o.cell);
    await db.sql.query(
      `INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'IR', ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography)`,
      [id, o.cell, centre.lng, centre.lat],
    );
    for (let position = 0; position < 2; position += 1) {
      await db.sql.query(`INSERT INTO photos (id, user_id, position, status, width, height, blurhash, blob_ver) VALUES ($1, $2, $3, 3, 1080, 1350, $4, 1)`, [
        h.app.ids.nextId(),
        id,
        position,
        o.blurhash,
      ]);
    }
    await db.sql.query(`INSERT INTO social_profiles (user_id, purposes, on_map, line) VALUES ($1, 1, true, $2)`, [id, o.line]);
    await db.sql.query(`INSERT INTO profile_openers (user_id, text, status) VALUES ($1, $2, 2)`, [id, questionOf(o.name)]);
    await db.sql.query(`INSERT INTO profile_field_values (user_id, field_id, opts) VALUES ($1, $2, '{1}')`, [id, field]);
    await online(id);
  }

  const online = (id: string) => h.app.cache.set(h.app.keys.recentlyActive(id), String(Math.floor(Date.now() / 60_000) * 60), 'EX', 3_600);

  async function setPlan(user: SeededUser, plan: 'free' | 'plus'): Promise<void> {
    await db.sql.query(`DELETE FROM subscriptions WHERE user_id = $1`, [user.id]);
    if (plan === 'plus') {
      await db.sql.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status) VALUES ($1, now(), now() + interval '30 days', 2, 0, 4)`, [user.id]);
    }
    await h.app.cache.del(...[0, 1, 2, 3].map((store) => h.app.keys.entitlements(user.id, store)));
  }

  /** Signs in with a code sent to the number, as a phone does: a new account, or the one that has it. */
  async function signIn(phone: string): Promise<{ user: SeededUser; isNew: boolean }> {
    await h.redis.del(h.app.keys.otpResendWait(h.app.otp.phoneKeyHash(phone)));
    const res = await signInWithPhone(auth, phone, device('en'), { 'x-client': 'bazaar/120' });
    expect(res.statusCode, res.body).toBe(200);
    const result = res.json<AuthResult>();
    return { user: { id: h.app.publicIds.user.decodeId(result.user.id)!, publicUid: result.user.id, deviceId: '', sessionId: '', token: result.accessToken }, isNew: result.isNew };
  }

  async function man(name: string, phone: string): Promise<Man> {
    const { user, isNew } = await signIn(phone);
    expect(isNew).toBe(true);
    await settle(user.id, { name, gender: 2, cell: HOME, line: `${name} is here`, blurhash: blurhashOf('He') });
    await setPlan(user, 'plus');
    await db.sql.query(`UPDATE devices SET push_token = $2::text, push_token_hash = sha256(convert_to($2::text, 'UTF8')) WHERE user_id = $1`, [user.id, `push-${name}`]);
    const he: Man = { ...user, name, number: phone, plan: '', code: '' };
    heard.set(he.id, []);
    he.plan = await host(he, `${name} goes out`);
    he.code = referralInfoSchema.parse(json(await get(he, '/v1/me/referral'))).code;
    return he;
  }

  async function woman(name: string, role: Role): Promise<Woman> {
    const seeded = await seedUser(h, { status: 1 });
    const full = `${name} ${role}`;
    const blurhash = blurhashOf(full);
    await settle(seeded.id, { name: full, gender: 1, cell: NEAR, line: `The line of ${full}`, blurhash });
    await setPlan(seeded, 'plus');
    const she: Woman = { ...seeded, name: full, role, plan: '', marks: [seeded.publicUid, full, blurhash] };
    const title = `The plan of ${full}`;
    she.plan = await host(she, title);
    const photos = await db.sql.query<{ id: string }>(`SELECT id::text FROM photos WHERE user_id = $1`, [she.id]);
    she.marks.push(title, `"${she.plan}"`, `The line of ${full}`, wordsOf(she), questionOf(full), ...photos.rows.map((photo) => photo.id));
    return she;
  }

  const wordsOf = (from: Person) => `Words of ${from.name}`;
  const questionOf = (name: string) => `The question of ${name}?`;

  // ─── What people do ────────────────────────────────────────────────────

  /** A request of a person; what a man is answered is kept, less the names of whom he asked for (`target`, and the path in a problem). */
  async function ask(who: Person, url: string, options: Parameters<typeof call>[2] = {}): Promise<LightMyRequestResponse> {
    const res = await call(h, url, { ...options, token: who.token });
    heard.get(who.id)?.push(res.body.replace(/"(target|instance)":"[^"]*"/g, ''));
    return res;
  }
  const get = (who: Person, url: string) => ask(who, url);
  const post = (who: Person, url: string, body: unknown) => ask(who, url, { method: 'POST', body });

  async function host(who: Person, title: string): Promise<string> {
    const res = await post(who, '/v1/social/plans', { purpose: 1, title, startsAt: new Date(Date.now() + 5 * HOUR).toISOString(), capacity: 9 });
    expect(res.statusCode, res.body).toBe(201);
    return socialPlanAnswerSchema.parse(res.json()).plan.id;
  }
  const swipe = (who: Person, to: Person, action: 'like' | 'superlike' | 'pass', more: Record<string, unknown> = {}) =>
    post(who, '/v1/swipes', { swipes: [{ target: to.publicUid, action, ...more }] });
  const resultOf = (res: LightMyRequestResponse) => {
    expect(res.statusCode, res.body).toBe(200);
    return swipesResponseSchema.parse(res.json()).results[0]!.result;
  };
  const write = (who: Person, to: Person) => post(who, '/v1/message-requests', { to: to.publicUid, body: wordsOf(who), clientId: randomUUID() });
  const wave = (who: Person, to: Person) => post(who, '/v1/social/waves', { to: to.publicUid });
  const join = (who: Person, plan: string) => post(who, `/v1/social/plans/${plan}/requests`, {});
  const block = (who: Person, to: Person) => post(who, '/v1/blocks', { target: to.publicUid });

  /** The Valkey commands of what runs meanwhile, by name. */
  async function commandsOf<T>(run: () => Promise<T>): Promise<{ result: T; commands: string[] }> {
    const commands: string[] = [];
    const spies = [...new Set([h.app.redis, h.app.cache])].map((client) => {
      const send = client.sendCommand.bind(client);
      return vi.spyOn(client, 'sendCommand').mockImplementation(((command: { name: string }, stream: never) => {
        commands.push(command.name);
        return send(command as never, stream);
      }) as never);
    });
    try {
      return { result: await run(), commands };
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }

  /** An act of hers, done with the guest, with `him` and with `other` in this order, each answer kept without what names the man. */
  async function does(name: string, act: (he: Man) => Promise<LightMyRequestResponse>): Promise<void> {
    const answers: Record<string, { status: number; body: string; statements: number; commands: string[] }> = {};
    for (const he of [guest, him, other]) {
      const { result: res, commands } = await commandsOf(() => act(he));
      expect(res.statusCode, `${name}: ${res.body}`).toBeLessThan(300);
      const body = res.body
        .replaceAll(he.publicUid, 'HE')
        .replaceAll(he.name, 'HE')
        .replace(/"(id|at)":"[^"]+"/g, '"$1":"-"')
        .replace(/"used":[0-9]+/g, '"used":0')
        .replace(/https:[^"]+/g, 'URL');
      answers[he.name] = { status: res.statusCode, body, statements: statements(res), commands: commands.sort() };
    }
    acts.set(name, answers);
  }

  const matched = async (a: Person, b: Person) => (await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM matches WHERE $1 IN (user_lo, user_hi) AND $2 IN (user_lo, user_hi)`, [a.id, b.id])).n === 1;
  const liked = async (from: Person, to: Person) => (await row<{ n: number }>(db, `SELECT count(*)::int AS n FROM likes WHERE actor_id = $1 AND target_id = $2`, [from.id, to.id])).n === 1;

  /** All that these people do with each other, once. */
  async function live(): Promise<void> {
    /** A like of all three, written and told by the worker before the next one, so each tells its own number. */
    const likes = { all: 0, open: 0 };
    const written = async (she: Woman) => {
      likes.all += 1;
      if (!hidesFrom(she.name)) likes.open += 1;
      await vi.waitFor(async () => {
        for (const he of [guest, him, other]) expect(await liked(she, he), `${she.name} to ${he.name}`).toBe(true);
        expect(eventsOf(realtime, other.publicUid, 'like')).toHaveLength(likes.all);
        // One too many is for the checks below to name.
        expect(eventsOf(realtime, him.publicUid, 'like').length).toBeGreaterThanOrEqual(likes.open);
      }, 15_000);
    };
    for (const name of [HIDES, OPEN]) {
      const found = her('found', name);
      await does(`${name}: a like after a look`, (he) => swipe(found, he, 'like', { opened: true, comment: wordsOf(found) }));
      await written(found);
      await does(`${name}: a first message`, (he) => write(found, he));
      await does(`${name}: a wave`, (he) => wave(found, he));
      await does(`${name}: a request to join`, (he) => join(found, he.plan));
      await does(`${name}: a super like`, (he) => swipe(her('passed', name), he, 'superlike', { opened: true }));
      await written(her('passed', name));
      await does(`${name}: a like`, (he) => swipe(her('friend', name), he, 'like'));
      await written(her('friend', name));
      for (const role of ROLES) await does(`${name}: a look at his profile (${role})`, (he) => get(her(role, name), `/v1/profiles/${he.publicUid}`));
      expect((await post(found, '/v1/me/referral/claim', { code: him.code })).statusCode).toBe(204);
      expect((await post(her('passed', name), '/v1/me/referral/claim', { code: other.code })).statusCode).toBe(204);
    }
    for (const he of [him, other]) {
      for (const name of [HIDES, OPEN]) {
        const answers = {
          pass: await swipe(he, her('passed', name), 'pass'),
          quick: await swipe(he, her('quick', name), 'pass', { quick: true }),
          block: await block(he, her('blocked', name)),
          like: await swipe(he, her('asked', name), 'like', { opened: true }),
          write: await write(he, her('asked', name)),
          wave: await wave(he, her('asked', name)),
          join: await join(he, her('asked', name).plan),
          back: await swipe(he, her('friend', name), 'like'),
        };
        for (const [act, res] of Object.entries(answers)) {
          if (he === him && name === HIDES) tried.set(act, res);
          else expect(res.statusCode, `${he.name}, ${act}, ${name}: ${res.body}`).toBeLessThan(300);
        }
      }
    }
    await vi.waitFor(async () => {
      for (const he of [him, other]) for (const name of [HIDES, OPEN]) for (const role of ['asked', 'friend'] as const) expect(await liked(he, her(role, name))).toBe(true);
    }, 15_000);
    await countTheMap();
  }

  async function countTheMap(): Promise<void> {
    await h.redis.del(h.app.keys.jobLease('maint-social-map'));
    await runs(maintQueue, 'social-map', {});
  }

  /** A job as the worker runs it. */
  const runs = (queue: { process(job: never, context: never): Promise<unknown> }, name: string, data: Record<string, unknown>) =>
    queue.process({ name, id: `${name}.test`, data, opts: {}, attemptsMade: 0, timestamp: Date.now() } as never, pipeline.context as never);

  /** Runs what the API queued to make a person's lists; whether there was any. */
  async function prepare(who: Person): Promise<boolean> {
    const queued = jobs.jobs.filter((job) => job.queue === 'deck' && job.data['userId'] === who.id);
    for (const job of queued) {
      jobs.jobs.splice(jobs.jobs.indexOf(job), 1);
      await runs(deckQueue(), job.name, job.data);
    }
    return queued.length > 0;
  }

  /** A page as its person comes to read it: asked for again once what it waits for is made. */
  async function open(who: Person, url: string): Promise<unknown> {
    let res = await get(who, url);
    if (await prepare(who)) res = await get(who, url);
    expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
    return res.json();
  }

  /** What was prepared for a person is over, as after some hours. */
  async function expire(who: Person): Promise<void> {
    const { keys } = h.app;
    const prepared = [keys.deckQueue(who.id), keys.deckMeta(who.id), keys.socialHome(who.id)];
    for (const list of [keys.exploreList(who.id, 'x'), keys.socialList(who.id, 'x')]) prepared.push(...(await h.redis.keys(`${list.slice(0, -1)}*`)));
    await h.redis.del(...prepared);
  }

  // ─── The places ────────────────────────────────────────────────────────

  const names = (people: readonly { name: string }[]) => people.map((p) => p.name);
  const PLACES: readonly Place[] = [
    { name: 'the deck', route: '/v1/deck', role: 'found', read: async (he) => ({ people: names(deckPageSchema.parse(await open(he, '/v1/deck?limit=30')).cards) }) },
    ...TABS.map(
      (tab): Place => ({
        name: `Explore: ${tab}`,
        route: '/v1/explore/{tab}',
        role: 'found',
        read: async (he) => ({ people: names(explorePageSchema.parse(await open(he, `/v1/explore/${tab}?limit=30`)).cards) }),
      }),
    ),
    {
      name: 'the likes, their total and their placeholders',
      route: '/v1/likes',
      role: 'found',
      locked: true,
      counts: [1, 2],
      read: async (he) => {
        const page = likesPageSchema.parse(await open(he, '/v1/likes?limit=50'));
        expect(page.items).toHaveLength(page.total);
        expect(page.nextCursor).toBeNull();
        return { people: names(page.items.flatMap((i) => (i.liker ? [i.liker] : []))), count: page.total };
      },
    },
    {
      name: 'Second Look',
      route: '/v1/likes/second-look',
      role: 'passed',
      locked: true,
      counts: [1, 2],
      read: async (he) => {
        const page = likesPageSchema.parse(await open(he, '/v1/likes/second-look?limit=50'));
        expect(page.items).toHaveLength(page.total);
        return { people: names(page.items.flatMap((i) => (i.liker ? [i.liker] : []))), count: page.total };
      },
    },
    {
      name: 'the quick passes',
      route: '/v1/likes/second-look',
      role: 'quick',
      locked: true,
      counts: [1, 2],
      read: async (he) => {
        const page = quickPassesPageSchema.parse(await open(he, '/v1/likes/second-look?kind=quick&limit=50'));
        expect(page.items).toHaveLength(page.total);
        return { people: names(page.items.flatMap((i) => (i.card ? [i.card] : []))), count: page.total };
      },
    },
    {
      name: 'the visitors and their total',
      route: '/v1/views',
      role: 'found',
      locked: true,
      // Everybody opened his profile; the ones he blocked are out of it.
      counts: [5, 10],
      read: async (he) => {
        const page = viewsPageSchema.parse(await open(he, '/v1/views?limit=50'));
        expect(page.items).toHaveLength(page.total);
        return { people: names(page.items.flatMap((i) => (i.viewer ? [i.viewer] : []))), count: page.total };
      },
    },
    {
      name: 'a profile opened by its id or a link',
      route: '/v1/profiles/{publicUid}',
      role: 'found',
      read: async (he) => {
        const people: string[] = [];
        for (const name of [HIDES, OPEN]) {
          const she = her('found', name);
          const res = await call(h, `/v1/profiles/${she.publicUid}`, { token: he.token });
          if (res.statusCode === 200) people.push(she.name);
          else expect(refusal(res)).toEqual(refusal(await call(h, `/v1/profiles/${nobody()}`, { token: he.token })));
        }
        return { people };
      },
    },
    {
      name: 'the opening question of somebody',
      route: '/v1/profiles/{publicUid}/opener',
      role: 'found',
      read: async (he) => {
        const people: string[] = [];
        for (const name of [HIDES, OPEN]) {
          const she = her('found', name);
          const res = await ask(he, `/v1/profiles/${she.publicUid}/opener`);
          if (res.statusCode === 200) {
            expect(profileOpenerSchema.parse(json(res)).opener).toEqual({ text: questionOf(she.name) });
            people.push(she.name);
          } else expect(refusal(res)).toEqual(refusal(await call(h, `/v1/profiles/${nobody()}/opener`, { token: he.token })));
        }
        return { people };
      },
    },
    {
      name: 'the first messages he got',
      route: '/v1/message-requests',
      role: 'found',
      read: async (he) => ({ people: names(messageRequestsPageSchema.parse(await open(he, '/v1/message-requests?box=inbox&limit=50')).items.map((i) => i.peer)) }),
    },
    {
      name: 'the first messages he sent',
      route: '/v1/message-requests',
      role: 'asked',
      read: async (he) => ({ people: names(messageRequestsPageSchema.parse(await open(he, '/v1/message-requests?box=sent&limit=50')).items.map((i) => i.peer)) }),
    },
    { name: 'the people he blocked', route: '/v1/blocks', role: 'blocked', read: async (he) => ({ people: names(blockListSchema.parse(await open(he, '/v1/blocks')).items.map((i) => i.user)) }) },
    { name: 'social mode: people near', route: '/v1/social/people', role: 'found', read: async (he) => ({ people: names(socialPeoplePageSchema.parse(await open(he, '/v1/social/people?limit=30')).cards) }) },
    {
      name: 'social mode: the people of a cell',
      route: '/v1/social/people',
      role: 'found',
      read: async (he) => ({ people: names(socialPeoplePageSchema.parse(await open(he, `/v1/social/people?cell=${cellIdToHex(NEAR)}&limit=30`)).cards) }),
    },
    {
      name: 'social mode: the numbers of the map',
      route: '/v1/social/map',
      role: 'found',
      // The twelve women; six of them hide.
      counts: [6, 12],
      read: async (he) => ({ count: socialMapSchema.parse(await open(he, `/v1/social/map?bbox=${BOX}`)).cells.find((cell) => cell.id === cellIdToHex(NEAR))?.count ?? 0 }),
    },
    { name: 'social mode: who waved', route: '/v1/social/waves', role: 'found', read: async (he) => ({ people: names(socialWavesPageSchema.parse(await open(he, '/v1/social/waves')).cards) }) },
    { name: 'plans near him', route: '/v1/social/plans', role: 'found', read: async (he) => ({ people: names(socialPlansPageSchema.parse(await open(he, '/v1/social/plans?limit=30')).plans.map((plan) => plan.host)) }) },
    {
      name: 'plans he asked to join',
      route: '/v1/social/plans/mine',
      role: 'asked',
      read: async (he) => ({ people: names(socialMyPlansSchema.parse(await open(he, '/v1/social/plans/mine')).joined.map((plan) => plan.host)) }),
    },
    {
      name: 'who asked to join his plan',
      route: '/v1/social/plans/{id}/requests',
      role: 'found',
      read: async (he) => ({ people: names(socialPlanRequestsSchema.parse(await open(he, `/v1/social/plans/${he.plan}/requests`)).requests.map((request) => request.user)) }),
    },
    {
      name: 'how many wait at his plan',
      route: '/v1/social/plans/mine',
      role: 'found',
      counts: [1, 2],
      read: async (he) => ({ count: socialMyPlansSchema.parse(await open(he, '/v1/social/plans/mine')).hosting[0]?.pending ?? 0 }),
    },
  ];
  /** Lists of a conversation the two have, where a hidden number changes nothing. */
  const TALKING = [
    '/v1/conversations',
    '/v1/conversations/{id}/presence',
    '/v1/conversations/{id}/messages',
    '/v1/conversations/{id}/media/{mediaId}',
    '/v1/calls/{id}',
  ];
  /** Counts who came with his code: its own test below. */
  const INVITES = '/v1/me/referral';
  /** Read routes that show, name and count nobody but the reader. */
  const ABOUT_THE_READER = [
    '/healthz',
    '/readyz',
    '/gif/{id}/{variant}',
    '/v1/cities',
    '/v1/config',
    '/v1/devices/current/news',
    '/v1/explore',
    '/v1/gifs',
    '/v1/help',
    '/v1/me',
    '/v1/me/consents',
    '/v1/me/deletion/preflight',
    '/v1/me/entitlements',
    '/v1/me/export',
    '/v1/me/hidden-contacts',
    '/v1/me/moderation',
    '/v1/me/opener',
    '/v1/me/reports',
    '/v1/me/sessions',
    '/v1/me/settings',
    '/v1/me/sign-in',
    '/v1/me/social',
    '/v1/me/verification',
    '/v1/origins',
    '/v1/pictures/{file}',
    '/v1/store/products',
    '/v1/support/tickets',
    '/v1/support/tickets/{id}/messages',
  ];

  /** A refusal, less the path it repeats and its own request's id. */
  const refusal = (res: LightMyRequestResponse) => ({ ...json(res), status: res.statusCode, instance: null, requestId: null, statements: statements(res) });

  /** He reads what the man nobody hides from reads, less the women who hide from him; and he does find the one who does not. */
  async function findsAllBut(place: Place, he: Man, hides: (name: string) => boolean): Promise<void> {
    const all = everyone.get(place.name)!;
    const his = await place.read(he);
    if (all.people) {
      expect(ofWomen(his.people!).filter(hides), `${he.name} finds who hides from him`).toEqual([]);
      expect(ofWomen(his.people!)).toEqual(ofWomen(all.people).filter((name) => !hides(name)));
      expect(ofWomen(his.people!).length).toBeGreaterThan(0);
    }
    if (place.counts) expect(his.count).toBe(place.counts[0]);
  }
  async function findsAll(place: Place, he: Man): Promise<void> {
    const all = everyone.get(place.name)!;
    const his = await place.read(he);
    if (all.people) expect(ofWomen(his.people!)).toEqual(ofWomen(all.people));
    if (place.counts) expect(his.count).toBe(place.counts[1]);
  }

  // ─── What the women read ───────────────────────────────────────────────

  /** Every list, count and answer of hers, as it comes. */
  async function reads(she: Woman): Promise<Record<string, string>> {
    const urls = [
      '/v1/deck?limit=30',
      '/v1/explore',
      ...TABS.map((tab) => `/v1/explore/${tab}?limit=30`),
      '/v1/likes',
      '/v1/likes/second-look',
      '/v1/likes/second-look?kind=quick',
      '/v1/views',
      ...[him, other, guest].flatMap((he) => [`/v1/profiles/${he.publicUid}`, `/v1/profiles/${he.publicUid}/opener`]),
      '/v1/message-requests?box=inbox',
      '/v1/message-requests?box=sent',
      '/v1/conversations',
      '/v1/blocks',
      '/v1/social/people?limit=30',
      `/v1/social/people?cell=${cellIdToHex(HOME)}&limit=30`,
      `/v1/social/map?bbox=${BOX}`,
      '/v1/social/waves',
      '/v1/social/plans?limit=30',
      '/v1/social/plans/mine',
      `/v1/social/plans/${she.plan}/requests`,
      '/v1/me',
      '/v1/me/social',
      '/v1/me/settings',
      '/v1/me/entitlements',
      '/v1/me/referral',
      '/v1/me/reports',
      '/v1/config?store=bazaar&locale=fa',
    ];
    const answers: Record<string, string> = {};
    for (const url of urls) {
      const res = await call(h, url, { token: she.token });
      answers[url] = `${res.statusCode}, ${statements(res)} statements: ${res.body.replace(/"requestId":"[^"]+"/, '')}`;
    }
    return answers;
  }
  async function allRead(): Promise<Record<string, Record<string, string>>> {
    const limits = await h.redis.keys(`${h.prefix}rl:*`);
    if (limits.length > 0) await h.redis.del(...limits);
    const answers: Record<string, Record<string, string>> = {};
    for (const she of women.values()) answers[she.name] = await reads(she);
    return answers;
  }
  /** Her lists made, and her answers no longer costing what only a first read costs. */
  async function settled(): Promise<Record<string, Record<string, string>>> {
    for (let round = 0; round < 3; round += 1) {
      await allRead();
      for (const she of women.values()) await prepare(she);
    }
    return allRead();
  }

  const hide = async (she: Woman, phone: string) => {
    const res = await post(she, '/v1/me/hidden-contacts', { phone });
    expect(res.statusCode, res.body).toBe(200);
    return res;
  };

  let field = 0;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startHarness(db, {}, { realtime, jobs, media, authServices: { smsSenders: Object.values(sms), google, authSettings: settings } });
    auth = { app: h.app, prefix: h.prefix, sms, google, settings, logs: h.logs, close: () => h.close() };
    await h.redis.set(h.app.keys.likesReady(), '1');
    field = (
      await row<{ id: number }>(db, `INSERT INTO profile_field_defs (type, key, max_choices, options) VALUES (2, 'travel', 3, '[{"id": 1}, {"id": 2}]') RETURNING id::int AS id`)
    ).id;
    const { value: tabs } = await row<{ value: unknown[] }>(db, `SELECT value FROM app_config WHERE key = 'explore.tabs'`);
    await setAppConfig(h, 'explore.tabs', [...tabs, { id: 'weekly', kind: 'collection', goal: null, feature: null, enabled: true, label: { en: 'Weekly' } }]);
    await setAppConfig(h, 'explore.collections', [{ id: 'travelers', enabled: true, label: { en: 'Travelers' }, field: 'travel', options: [1, 2], from: null, until: null }]);
    await setAppConfig(h, 'social.settings', {
      enabled: true,
      purposes: [{ id: 1, enabled: true, label: { en: 'Sport', fa: 'ورزش' } }],
      map: null,
      daily_waves: 50,
      list_radius_km: 25,
      plans: { enabled: true, max_open: 3, daily_requests: 20 },
    });
    await setAppConfig(h, 'referral.settings', {
      enabled: true,
      qualify: 'approved',
      inviter_reward: { item: 'super_like', quantity: 2 },
      invitee_reward: { item: 'boost', quantity: 1 },
      cap_per_30_days: 10,
      claim_days: 7,
      pending_days: 30,
    });
    pipeline = await startPipeline(h, realtime);
    chat = await startChatPipeline(h, realtime);

    for (const role of ROLES) for (const name of [HIDES, OPEN]) women.set(`${name} ${role}`, await woman(name, role));
    // Before he exists.
    const his = number();
    for (const she of hiding()) await hide(she, his);
    expect(await row(db, `SELECT count(*)::int AS n, count(viewer_id)::int AS held FROM hidden_contacts`)).toEqual({ n: 6, held: 0 });

    guest = await man('Gil', number());
    him = await man('Bo', his);
    other = await man('Cal', number());
    await live();
    for (const place of PLACES) everyone.set(place.name, await place.read(other));
    await setPlan(other, 'free');
    for (const place of PLACES.filter((p) => p.locked)) {
      await place.read(other);
      everyone.get(place.name)!.locked = heard.get(other.id)!.at(-1)!;
    }
    await setPlan(other, 'plus');
  }, 180_000);

  afterAll(async () => {
    await pipeline?.stop();
    await chat?.stop();
    await h?.close();
    await db?.drop();
  });

  it('holds every read route of the app: a place, a conversation, or nothing about others', async () => {
    const document = json(await call(h, '/openapi.json')) as { paths: Record<string, Record<string, unknown>> };
    const read = Object.entries(document.paths)
      .filter(([path, methods]) => 'get' in methods && !path.startsWith('/v1/admin'))
      .map(([path]) => path);
    const known = new Set([...PLACES.map((place) => place.route), ...TALKING, INVITES, ...ABOUT_THE_READER]);
    // A new one that shows, names or counts other people is a place and gets its check in PLACES; one that shows its reader alone is named in ABOUT_THE_READER.
    expect(read.filter((route) => !known.has(route)), 'routes this suite knows nothing of').toEqual([]);
    expect([...known].filter((route) => !read.includes(route)), 'routes that are gone').toEqual([]);
    const tabs = h.app.cfg.get().app['explore.tabs'].filter((tab) => tab.enabled && tab.kind !== 'visitors');
    expect(tabs.map((tab) => tab.id).sort()).toEqual([...TABS].sort());
  });

  it.each(PLACES)('shows a man nobody hides from both women in $name', (place) => {
    const read = everyone.get(place.name)!;
    if (read.people) expect(read.people).toEqual(expect.arrayContaining([her(place.role).name, her(place.role, OPEN).name]));
    if (place.counts) expect(read.count).toBe(place.counts[1]);
    // Without the plan one of them at least is a tone, and the one who will hide is found by hers.
    if (place.locked) expect([darkTone, her(place.role).publicUid].some((mark) => read.locked!.includes(mark))).toBe(true);
  });

  describe('a number hidden before he existed', () => {
    it('is his from the moment he signs up', async () => {
      expect(await row(db, `SELECT count(*)::int AS n FROM hidden_contacts WHERE viewer_id = $1`, [him.id])).toEqual({ n: 6 });
    });

    it.each(PLACES)('keeps them out of $name', (place) => findsAllBut(place, him, hidesFrom));

    it.each(PLACES.filter((place) => place.locked))('counts none of them and leaves no placeholder in $name on a free plan', async (place) => {
      await setPlan(him, 'free');
      try {
        const read = await place.read(him);
        expect(read.count).toBe(place.counts![0]);
        expect(read.people!.filter(hidesFrom)).toEqual([]);
        const answer = heard.get(him.id)!.at(-1)!;
        expect([lightTone, her(place.role, OPEN).publicUid].some((mark) => answer.includes(mark))).toBe(true);
        expect(answer).not.toContain(darkTone);
      } finally {
        await setPlan(him, 'plus');
      }
    });

    it('counts only who does not hide from him among the invited', async () => {
      expect(await row(db, `SELECT count(*)::int AS n FROM referrals WHERE inviter_id = $1`, [him.id])).toEqual({ n: 2 });
      expect(referralInfoSchema.parse(await open(him, INVITES))).toMatchObject({ invited: 1, rewarded: 0 });
      expect(referralInfoSchema.parse(await open(other, INVITES))).toMatchObject({ invited: 2 });
    });

    it('answers what he does with a kept id as if nobody were there, and makes no match of it', async () => {
      const she = her('asked');
      const [none, nowhere] = [{ publicUid: nobody() } as Person, h.app.ids.nextId()];
      for (const act of ['write', 'wave', 'join']) expect(json(tried.get(act)!), act).toMatchObject({ status: 404, code: 'not_found' });
      // Once for what is read on a first request, then her and nobody in turn.
      await write(him, none);
      expect(refusal(await write(him, she))).toEqual(refusal(await write(him, none)));
      expect(refusal(await wave(him, she))).toEqual(refusal(await wave(him, none)));
      expect(refusal(await join(him, she.plan))).toEqual(refusal(await join(him, nowhere)));
      // A like and a pass take what they are given, as for anybody; the like back is no match.
      expect(resultOf(tried.get('like')!)).toBe('liked');
      expect(resultOf(tried.get('back')!)).toBe('liked');
      expect(tried.get('block')!.statusCode).toBe(204);
      expect(await row(db, `SELECT count(*)::int AS n FROM matches WHERE $1 IN (user_lo, user_hi)`, [him.id])).toEqual({ n: 1 });
      expect(names(conversationsPageSchema.parse(await open(him, '/v1/conversations')).items.map((c) => c.peer))).toEqual([her('friend', OPEN).name]);
      expect(names(conversationsPageSchema.parse(await open(other, '/v1/conversations')).items.map((c) => c.peer)).sort()).toEqual([her('friend', OPEN).name, her('friend').name]);
    });

    it('tells him nothing of what they do, and counts none of it in what he is told', async () => {
      const told = JSON.stringify(realtime.on(userChannel(him.publicUid)));
      for (const she of hiding()) for (const mark of she.marks) expect(told.includes(mark), `${she.name}: ${mark}`).toBe(false);
      // The like, the super like and the like of the others: one more each time, never two.
      const totals = (he: Man) => eventsOf(realtime, he.publicUid, 'like').map((e) => (e.d as { total: number }).total);
      expect(totals(him)).toEqual([1, 2, 3]);
      expect(totals(other)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(eventsOf(realtime, him.publicUid, 'request')).toHaveLength(1);
      expect(eventsOf(realtime, other.publicUid, 'request')).toHaveLength(2);
      expect(JSON.stringify(realtime.on(userChannel(other.publicUid)))).toContain(her('found').publicUid);
      // All of it is kept, as hers.
      for (const role of ['found', 'passed', 'friend'] as const) expect(await liked(her(role), him)).toBe(true);
      for (const table of ['message_requests', 'social_waves']) expect(await row(db, `SELECT count(*)::int AS n FROM ${table} WHERE from_id = $1 AND to_id = $2`, [her('found').id, him.id]), table).toEqual({ n: 1 });
      const pushed = (he: Man, type: string, kind?: string) => jobs.jobs.filter((job) => job.queue === 'push' && job.data['userId'] === he.id && job.data['type'] === type && (kind === undefined || job.data['kind'] === kind));
      expect([pushed(him, 'request').length, pushed(other, 'request').length]).toEqual([1, 2]);
      for (const kind of ['wave', 'plan_request']) expect(pushed(him, 'social', kind), kind).toHaveLength(1);

      // The push says how many likes wait: for him one less.
      const total = async (he: Man) => {
        pipeline.push.sent.length = 0;
        await runs(pushQueue, 'send', { type: 'like', userId: he.id });
        expect(pipeline.push.sent.map((sent) => sent.token)).toEqual([`push-${he.name}`]);
        return (pipeline.push.sent[0]!.payload as { data: Record<string, string> }).data['total'];
      };
      expect([await total(him), await total(other)]).toEqual(['1', '2']);
    });

    it('answers them the same whether the man may see them or not, in as many statements and steps', () => {
      expect(acts.size).toBe(24);
      for (const [act, answers] of acts) {
        const { [him.name]: his, [other.name]: theirs } = answers;
        expect(his, act).toEqual(theirs);
      }
      // And as it answers those who hide from nobody.
      for (const [act, answers] of acts) if (act.startsWith(HIDES)) expect(answers[him.name]!.body, act).toBe(acts.get(act.replace(HIDES, OPEN))![him.name]!.body.replaceAll(OPEN, HIDES));
    });

    it('shows him to them wherever it shows them the other man', async () => {
      const read = await settled();
      const places = new Set<string>();
      for (const she of hiding()) {
        const profile = (he: Man) => read[she.name]![`/v1/profiles/${he.publicUid}`]!.slice(0, 20);
        expect(profile(him), she.name).toBe(profile(other));
        for (const [url, answer] of Object.entries(read[she.name]!)) {
          const [his, theirs] = [him, other].map((he) => answer.includes(he.publicUid));
          // What he could not do is not there: he opened no profile of theirs, and his first message, his wave and his request found nobody. And they made no match.
          const undone = (she.role === 'found' && url === '/v1/views') || (she.role === 'asked' && (url.startsWith('/v1/message-requests') || url.endsWith('/waves') || url.endsWith('/requests')));
          if (undone || she.role === 'friend' || url.startsWith('/v1/profiles')) continue;
          expect(his, `${she.name}, ${url}`).toBe(theirs);
          if (his) places.add(url.split('?')[0]!);
        }
      }
      expect([...places].sort()).toEqual(
        ['/v1/deck', ...TABS.map((tab) => `/v1/explore/${tab}`), '/v1/likes', '/v1/views', '/v1/message-requests', '/v1/social/people', '/v1/social/plans', '/v1/social/plans/mine'].sort(),
      );
    });

    it('never let a word of them into any of his answers', () => {
      const answers = heard.get(him.id)!;
      expect(answers.length).toBeGreaterThan(50);
      const text = answers.join('\n');
      expect(text).toContain(her('found', OPEN).publicUid);
      for (const she of hiding()) for (const mark of she.marks) expect(text.includes(mark), `${she.name}: ${mark}`).toBe(false);
    });
  });

  describe('a member they hide from now on', () => {
    let before: Record<string, Record<string, string>>;
    let after: Record<string, Record<string, string>>;
    const rowIds = new Map<string, string>();
    /** What hiding him published and queued. */
    let published: unknown[] = [];
    let queued: unknown[] = [];
    /** How many answers he had when they hid his number. */
    let from = 0;

    beforeAll(async () => {
      before = await settled();
      const until = realtime.published.length;
      jobs.jobs.length = 0;
      for (const she of hiding()) rowIds.set(she.name, String(json(await hide(she, other.number))['id']));
      from = heard.get(other.id)!.length;
      published = realtime.published.slice(until);
      queued = jobs.jobs.map((job) => job.data);
      after = await allRead();
    }, 120_000);

    it('tells nobody of it, and queues one job for each that names the row alone', () => {
      expect(published).toEqual([]);
      expect(queued).toEqual([...rowIds.values()].map((contactId) => ({ contactId })));
    });

    it('changes no byte and no statement of what they read', () => {
      expect(Object.keys(after)).toHaveLength(12);
      for (const she of women.values()) for (const [url, answer] of Object.entries(before[she.name]!)) expect(after[she.name]![url], `${she.name}, ${url}`).toBe(answer);
      // They do read about the men: nothing above is empty for all of them.
      expect(after[her('found').name]!['/v1/social/people?limit=30']).toContain(other.publicUid);
      expect(after[her('asked').name]!['/v1/likes']).toContain(other.publicUid);
      expect(after[her('asked').name]!['/v1/views']).toContain(other.publicUid);
      expect(after[her('asked').name]!['/v1/message-requests?box=inbox']).toContain(other.publicUid);
      expect(after[her('asked').name]!['/v1/social/waves']).toContain(other.publicUid);
      expect(after[her('asked').name]![`/v1/social/plans/${her('asked').plan}/requests`]).toContain(other.publicUid);
      expect(after[her('quick').name]!['/v1/deck?limit=30']).toContain(other.publicUid);
      for (const tab of TABS) expect(after[her('quick').name]![`/v1/explore/${tab}?limit=30`], tab).toContain(other.publicUid);
    });

    it('takes them out of what was prepared for him at once, before anything is made anew', async () => {
      const prepared = ['/v1/deck?limit=30', ...TABS.map((tab) => `/v1/explore/${tab}?limit=30`), '/v1/social/people?limit=30', `/v1/social/people?cell=${cellIdToHex(NEAR)}&limit=30`, '/v1/social/plans?limit=30'];
      for (const url of prepared) {
        const res = await get(other, url);
        expect(res.statusCode).toBe(200);
        for (const she of hiding()) expect(res.body.includes(she.publicUid), `${url}: ${she.name}`).toBe(false);
      }
      // The deck keeps the others meanwhile.
      expect((await get(other, '/v1/deck?limit=30')).body).toContain(her('found', OPEN).publicUid);
    });

    it('drops them once more when a refill that had read them before was still writing', async () => {
      const { keys, cache } = h.app;
      const she = her('found');
      await cache.rpush(keys.deckQueue(other.id), she.id);
      await cache.set(keys.exploreList(other.id, 'top'), JSON.stringify({ b: Date.now() + 1, e: [[she.id, 1, 3, 0]] }), 'EX', 60);
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(await runs(safetyQueue, 'hidden-lists', { contactId: rowIds.get(she.name) })).toEqual({ done: true });
      expect(await cache.lrange(keys.deckQueue(other.id), 0, -1)).not.toContain(she.id);
      expect((await get(other, '/v1/explore/top?limit=30')).body).not.toContain(she.publicUid);
    });

    it.each(PLACES)('keeps them out of $name', (place) => findsAllBut(place, other, hidesFrom));

    it('leaves the number of his invited as it was: one that fell would tell', async () => {
      expect(referralInfoSchema.parse(await open(other, INVITES))).toMatchObject({ invited: 2 });
    });

    it('keeps the conversation two of them already have, for both', async () => {
      const friend = her('friend');
      const list = conversationsPageSchema.parse(await open(other, '/v1/conversations')).items;
      const talk = list.find((c) => c.peer.id === friend.publicUid)!;
      expect(talk).toBeDefined();
      expect(conversationsPageSchema.parse(await open(friend, '/v1/conversations')).items.map((c) => c.id)).toContain(talk.id);
      for (const [writes, reads] of [[other, friend], [friend, other]] as const) {
        const told = eventsOf(realtime, reads.publicUid, 'message').length;
        const sent = await post(writes, `/v1/conversations/${talk.id}/messages`, { clientId: randomUUID(), kind: 'text', body: wordsOf(writes) });
        expect(sent.statusCode, sent.body).toBe(201);
        await vi.waitFor(async () => {
          expect(eventsOf(realtime, reads.publicUid, 'message').length).toBeGreaterThan(told);
          const page = messagesPageSchema.parse((await call(h, `/v1/conversations/${talk.id}/messages`, { token: reads.token })).json());
          expect(JSON.stringify(page.items)).toContain(wordsOf(writes));
        }, 10_000);
      }
      // Each opens the other's profile from the conversation.
      expect((await call(h, `/v1/profiles/${friend.publicUid}`, { token: other.token })).statusCode).toBe(200);
      expect((await call(h, `/v1/profiles/${other.publicUid}`, { token: friend.token })).statusCode).toBe(200);
    });

    it('lets him do nothing with what he still has on his screen', async () => {
      const inbox = await row<{ id: string }>(db, `SELECT id::text FROM message_requests WHERE from_id = $1 AND to_id = $2`, [her('found').id, other.id]);
      const accepted = await post(other, `/v1/message-requests/${inbox.id}/accept`, {});
      expect(accepted.statusCode).toBe(404);
      expect(refusal(accepted)).toEqual(refusal(await post(other, `/v1/message-requests/${h.app.ids.nextId()}/accept`, {})));
      const answer = await post(other, `/v1/social/plans/${other.plan}/requests/${her('found').publicUid}`, { decision: 'accept' });
      expect(answer.statusCode).toBe(404);
      const waved = await wave(other, her('found'));
      expect(refusal(waved)).toEqual(refusal(await wave(other, { publicUid: nobody() } as Person)));
      expect(await matched(other, her('found'))).toBe(false);
    });

    it('let no word of them into his answers since, but in the conversation he has', () => {
      const answers = heard.get(other.id)!.slice(from);
      expect(answers.length).toBeGreaterThan(40);
      const text = answers.join('\n');
      for (const she of hiding()) {
        if (she.role === 'friend') continue;
        for (const mark of she.marks) expect(text.includes(mark), `${she.name}: ${mark}`).toBe(false);
      }
    });
  });

  describe('the numbers they no longer hide', () => {
    it('changes no byte and no statement of what they read either', async () => {
      const before = await settled();
      const published = realtime.published.length;
      jobs.jobs.length = 0;
      for (const [i, she] of hiding().entries()) {
        // One by one for some, all at once for the others.
        const kept = json(await call(h, '/v1/me/hidden-contacts', { token: she.token }))['items'] as { id: string }[];
        expect(kept).toHaveLength(2);
        const urls = i % 2 === 0 ? kept.map((item) => `/v1/me/hidden-contacts/${item.id}`) : ['/v1/me/hidden-contacts'];
        for (const url of urls) expect((await call(h, url, { method: 'DELETE', token: she.token })).statusCode).toBe(204);
      }
      expect(realtime.published).toHaveLength(published);
      expect(jobs.jobs).toEqual([]);
      const after = await allRead();
      for (const she of women.values()) for (const [url, answer] of Object.entries(before[she.name]!)) expect(after[she.name]![url], `${she.name}, ${url}`).toBe(answer);
      await expire(other);
      await expire(him);
    }, 60_000);

    it.each(PLACES)('bring them back into $name', (place) => findsAll(place, other));

    // What he tried while they hid from him (a first message, a request to join) never happened.
    it.each(PLACES.filter((place) => place.role !== 'asked' && place.role !== 'friend' && place.role !== 'found'))('bring them back into $name for the one they hid from before he joined', (place) => findsAll(place, him));

    it('bring what they did meanwhile to him: the like, the look, the message, the wave and the request that waited unseen', async () => {
      for (const name of ['the visitors and their total', 'the first messages he got', 'social mode: who waved', 'who asked to join his plan', 'the deck', 'plans near him', 'a profile opened by its id or a link']) {
        const read = await PLACES.find((place) => place.name === name)!.read(him);
        expect(read.people, name).toEqual(expect.arrayContaining([her('found').name, her('found', OPEN).name]));
      }
      expect((await PLACES.find((place) => place.route === '/v1/likes')!.read(him)).people).toContain(her('found').name);
    });
  });

  describe('a number that changes hands', () => {
    let next = '';
    let newcomer: Man;

    beforeAll(async () => {
      // The six hide the number he has, the other six one that nobody has.
      next = number();
      for (const role of ROLES) {
        await hide(her(role), other.number);
        await hide(her(role, OPEN), next);
      }
      for (const place of PLACES) await place.read(other);
      const before = await settled();
      jobs.jobs.length = 0;
      const start = await post(other, '/v1/me/phone/start', { phone: next, locale: 'fa' });
      expect(start.statusCode, start.body).toBe(200);
      const verified = await post(other, '/v1/me/phone/verify', { challengeId: json(start)['challengeId'], code: sms.kavenegar.codeFor(next) });
      expect(verified.statusCode, verified.body).toBe(204);
      expect(jobs.jobs.filter((job) => job.queue === 'safety').map((job) => job.data)).toEqual([{ userId: other.id }]);
      const after = await allRead();
      for (const she of women.values()) for (const [url, answer] of Object.entries(before[she.name]!)) expect(after[she.name]![url], `${she.name}, ${url}`).toBe(answer);
    }, 120_000);

    it('takes what was prepared for him under the old number away at once', async () => {
      for (const url of ['/v1/deck?limit=30', ...TABS.map((tab) => `/v1/explore/${tab}?limit=30`), '/v1/social/people?limit=30', '/v1/social/plans?limit=30']) {
        const res = await get(other, url);
        for (const role of ROLES) expect(res.body.includes(her(role, OPEN).publicUid), `${url}: ${role}`).toBe(false);
      }
    });

    it.each(PLACES)('changes whom he finds in $name: those who hid the old number, not those who hid the new one', (place) => findsAllBut(place, other, (name) => !hidesFrom(name)));

    it('hides those who hid the old number from whoever signs up with it next', async () => {
      newcomer = await man('Dan', other.number);
      expect(newcomer.id).not.toBe(other.id);
      for (const name of ['the deck', ...TABS.map((tab) => `Explore: ${tab}`), 'a profile opened by its id or a link', 'social mode: people near', 'social mode: the people of a cell', 'plans near him']) {
        const { people } = await PLACES.find((place) => place.name === name)!.read(newcomer);
        expect(people!.filter(hidesFrom), name).toEqual([]);
        expect(people, name).toContain(her('found', OPEN).name);
      }
      expect((await PLACES.find((place) => place.route === '/v1/social/map')!.read(newcomer)).count).toBe(6);
    });
  });

  it('makes a match when she likes the one she hides from and he had liked her before: her own wish', async () => {
    const she = her('asked');
    await hide(she, him.number);
    expect(await row(db, `SELECT can_see($1, $2, 1) AS his`, [him.id, she.id])).toEqual({ his: false });
    const res = await swipe(she, him, 'like');
    expect(resultOf(res)).toBe('matched');
    await vi.waitFor(() => {
      for (const he of [him, she]) expect(eventsOf(realtime, he.publicUid, 'conversation').length).toBeGreaterThan(0);
    }, 15_000);
    expect(names(conversationsPageSchema.parse(await open(him, '/v1/conversations')).items.map((c) => c.peer))).toContain(she.name);
  });

  it('makes none when he likes one who hides from him and had liked him: his answer is that of any like, and she hears nothing', async () => {
    // The women of the other name hide the number he has now.
    const she = her('found', OPEN);
    expect(await row(db, `SELECT can_see($1, $2, 1) AS his`, [other.id, she.id])).toEqual({ his: false });
    const [told, before] = [realtime.on(userChannel(she.publicUid)).length, likesPageSchema.parse(await open(she, '/v1/likes'))];
    const answer = await swipe(other, she, 'like');
    expect(resultOf(answer)).toBe('liked');
    expect(json(answer)['results']).toEqual([{ target: she.publicUid, result: 'liked' }]);
    await vi.waitFor(async () => expect(await liked(other, she)).toBe(true), 10_000);
    // The worker had its turn with it too.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await matched(other, she)).toBe(false);
    expect(realtime.on(userChannel(she.publicUid))).toHaveLength(told);
    expect(likesPageSchema.parse(await open(she, '/v1/likes'))).toEqual(before);
  });

  it('fills a page and counts right with more than a hundred of them ahead of it', async () => {
    // A crowd that hides from him, each with a super like that waits for him.
    const crowd = 130;
    const { ids } = await row<{ ids: string[] }>(
      db,
      `WITH made AS (
         INSERT INTO users (id, status, birth_date, gender, country) SELECT id_next(), 3, DATE '1996-01-01', 1, 'IR' FROM generate_series(1, $1) RETURNING id
       ) SELECT array_agg(id::text) AS ids FROM made`,
      [crowd],
    );
    await db.sql.query(`INSERT INTO profiles (user_id, display_name, text_state) SELECT unnest($1::bigint[]), $2, 2`, [ids, `${HIDES} of the crowd`]);
    await db.sql.query(
      `INSERT INTO hidden_contacts (id, owner_id, viewer_id, subject_hash) SELECT id_next(), x, $2, (SELECT subject_hash FROM auth_identities WHERE user_id = $2 AND provider = 1) FROM unnest($1::bigint[]) AS x`,
      [ids, him.id],
    );
    const before = likesPageSchema.parse(await open(him, '/v1/likes?limit=50'));
    expect(before.total).toBeGreaterThanOrEqual(2);
    // Super likes come first in the list, so the whole crowd stands ahead of the page.
    await h.redis.sadd(h.app.keys.likesInSuper(him.id, likeWeek(Date.now())), ...ids);
    const res = await get(him, `/v1/likes?limit=${before.total}`);
    const page = likesPageSchema.parse(res.json());
    expect(page.total).toBe(before.total);
    expect(page.items.map((i) => i.liker?.id)).toEqual(before.items.map((i) => i.liker?.id));
    expect(page.nextCursor).toBeNull();
    expect(res.body).not.toContain('crowd');
    // Page by page: each is full, and the cursor after the last one ends.
    const paged: (string | undefined)[] = [];
    let cursor: string | null = null;
    do {
      const next: ReturnType<typeof likesPageSchema.parse> = likesPageSchema.parse((await get(him, `/v1/likes?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)).json());
      expect(next.items).toHaveLength(1);
      paged.push(next.items[0]!.liker?.id);
      cursor = next.nextCursor;
    } while (cursor !== null && paged.length < 10);
    expect(paged).toEqual(before.items.map((i) => i.liker?.id));
  });

  it('keeps a block and a hidden number apart, whichever is lifted', async () => {
    const [she, he] = [her('quick', OPEN), him];
    const hisProfile = () => call(h, `/v1/profiles/${he.publicUid}`, { token: she.token });
    const herProfile = () => call(h, `/v1/profiles/${she.publicUid}`, { token: he.token });
    expect([(await hisProfile()).statusCode, (await herProfile()).statusCode]).toEqual([200, 200]);
    await hide(she, he.number);
    // Her block list knows nothing of it.
    expect(blockListSchema.parse(await open(she, '/v1/blocks')).items).toEqual([]);
    expect((await block(she, he)).statusCode).toBe(204);
    expect([(await hisProfile()).statusCode, (await herProfile()).statusCode]).toEqual([404, 404]);
    expect((await call(h, `/v1/blocks/${he.publicUid}`, { method: 'DELETE', token: she.token })).statusCode).toBe(204);
    expect([(await hisProfile()).statusCode, (await herProfile()).statusCode]).toEqual([200, 404]);
    // The other way round: the number goes, the block stays.
    expect((await block(she, he)).statusCode).toBe(204);
    expect((await call(h, '/v1/me/hidden-contacts', { method: 'DELETE', token: she.token })).statusCode).toBe(204);
    expect([(await hisProfile()).statusCode, (await herProfile()).statusCode]).toEqual([404, 404]);
    expect(blockListSchema.parse(await open(she, '/v1/blocks')).items.map((i) => i.user.id)).toEqual([he.publicUid]);
  });

  it('kept every number out of every answer and every log line', () => {
    const [log, bodies] = [h.logs.join('\n'), h.bodies.join('\n')];
    expect(log.length).toBeGreaterThan(10_000);
    for (const he of [him, other, guest]) {
      const local = he.number.slice(3);
      expect(log.includes(local), `${he.name}, log`).toBe(false);
      expect(bodies.includes(local), `${he.name}, answers`).toBe(false);
    }
  });
});
