import { createPool, type Pool } from '@app/db';
import { adminFieldResultSchema, adminPromptResultSchema, configSchema, deckPageSchema, meSchema, profileCardSchema } from '@app/shared';
import {
  CATALOGUE_BUMP_GAP_MS,
  CdnUrlSigner,
  FIELDS_RESYNC_DELAY_MS,
  FIELDS_RESYNC_JOB_ID,
  FakeObjectStorage,
  FakeRealtimePublisher,
  cellCentre,
  homeCell,
  markProfilesChanged,
  readDeckHead,
  requestCatalogueBump,
  runRecordSchema,
  writeDeck,
  type MediaStore,
} from '@app/shared/server';
import { loadConfig as loadWorkerConfig, maintQueue, startWorker, type WorkerRuntime } from '@app/worker';
import { Queue } from 'bullmq';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, row, seedUser, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * A catalogue edit through the real card routes: a field made private and a
 * prompt turned off leave the cards other people read at once:
 * `GET /v1/profiles/:id` (built from the database) and `GET /v1/deck`
 * (served from the card cache, which still holds the earlier card while the
 * catalogue version bump waits behind its ten-minute gate, so the cached
 * card is filtered against the catalogue in memory). The person's own
 * `/v1/me` keeps both answers, and the configuration's and the own view's
 * ETags move. A field made sensitive while the walk waits behind the card
 * version gate: the save moves the waiting job to run within two minutes,
 * its answers leave every card until they are cleaned, and the run (the
 * worker's, on BullMQ) deletes those given without the consent and is
 * recorded for the jobs page.
 */

const CDN_KEY = 'content-test-cdn-signing-key-0123456789';
const NEAR = homeCell({ lat: 41.05, lng: 29.02 });
const CELL = homeCell({ lat: 41.03, lng: 28.98 });

describe.skipIf(!hasInfrastructure)('catalogue edits on cards (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  const jobs = new MemoryJobProducer();
  const media: MediaStore = {
    storage: new FakeObjectStorage(),
    privateBucket: 'uploads',
    mediaBucket: 'media',
    urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: CDN_KEY, scheme: 'hmac' }),
  };

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { jobs, media });
    owner = await adminAs(h, 'superadmin');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const go = (method: 'POST' | 'PATCH', url: string, body: unknown) => admin(h, url, body, { token: owner.accessToken, method });

  /** An active person in discovery: location, two approved photos, approved texts. */
  async function person(name: string, gender: number, interestedIn: number, cell: string) {
    const user = await seedUser(h, { name, gender, interestedIn, country: 'TR' });
    const centre = cellCentre(cell);
    await db.sql.query(`UPDATE profiles SET text_state = 2, about = 'Hello' WHERE user_id = $1`, [user.id]);
    await db.sql.query(
      `INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'TR', ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography)`,
      [user.id, cell, centre.lng, centre.lat],
    );
    for (let position = 0; position < 2; position += 1) {
      await db.sql.query(
        `INSERT INTO photos (id, user_id, position, status, width, height, blurhash, blob_ver) VALUES ($1, $2, $3, 3, 1080, 1350, 'L6PZfSi_.AyE', 1)`,
        [h.app.ids.nextId(), user.id, position],
      );
    }
    return user;
  }

  /** The app's document once this process has loaded the announced configuration. */
  async function loadedConfig() {
    for (let i = 0; i < 100; i += 1) {
      const res = await call(h, '/v1/config?store=play&locale=en');
      if (configSchema.parse(res.json()).v === Number((await h.redis.get(`${h.prefix}cfg:v`)) ?? '0')) return res;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('the configuration did not reload');
  }

  it('drops a field made private and a prompt turned off from cached cards at once, and keeps both in the own profile', async () => {
    const created = await go('POST', '/v1/admin/fields', {
      key: 'pets',
      kind: 'single',
      labels: { en: 'Pets', fa: 'حیوان خانگی' },
      options: [{ labels: { en: 'Cat' } }, { labels: { en: 'Dog' } }],
    });
    expect(created.statusCode, created.body).toBe(201);
    const field = adminFieldResultSchema.parse(created.json()).field;
    const madePrompt = await go('POST', '/v1/admin/prompts', { texts: { en: 'A small habit I love', fa: 'یک عادت کوچک' } });
    expect(madePrompt.statusCode, madePrompt.body).toBe(201);
    const prompt = adminPromptResultSchema.parse(madePrompt.json()).prompt;

    const ana = await person('Ana', 1, 4, NEAR);
    const ben = await person('Ben', 2, 4, CELL);
    await db.sql.query(`INSERT INTO profile_field_values (user_id, field_id, opt) VALUES ($1, $2, 1)`, [ana.id, field.id]);
    await db.sql.query(`INSERT INTO profile_prompts (user_id, position, prompt_id, status, answer) VALUES ($1, 0, $2, 2, 'Morning walks')`, [ana.id, prompt.id]);
    const { version } = await row<{ version: number }>(db, `SELECT version FROM profiles WHERE user_id = $1`, [ana.id]);
    await writeDeck(h.app.cache, h.app.keys, ben.id, { kept: [], front: [], back: [{ userId: ana.id, version, km: 2, flags: 0 }], builtAt: Date.now(), cursor: null, exhaustedAt: null });

    const shown = (card: unknown) => {
      const parsed = profileCardSchema.parse(card);
      return { fields: parsed.fields.map((f) => f.fieldId), prompts: parsed.prompts.map((p) => p.promptId) };
    };
    const profile = async () => call(h, `/v1/profiles/${ana.publicUid}`, { token: ben.token });
    const deck = async () => deckPageSchema.parse((await call(h, '/v1/deck', { token: ben.token })).json()).cards;

    // Before: the answers are on the card both routes serve (and cache).
    const before = await profile();
    expect(before.statusCode, before.body).toBe(200);
    expect(shown(before.json())).toEqual({ fields: [field.id], prompts: [prompt.id] });
    const firstDeck = await deck();
    expect(firstDeck.map((c) => c.id)).toEqual([ana.publicUid]);
    expect(shown(firstDeck[0])).toEqual({ fields: [field.id], prompts: [prompt.id] });
    const configTag = String((await loadedConfig()).headers['etag']);
    const meTag = String((await call(h, '/v1/me', { token: ana.token })).headers['etag']);

    // A bump in the last ten minutes holds the gate: the catalogue version cannot move now.
    await h.redis.set(`${h.prefix}cat:catv:gate`, '1', 'PX', 600_000);
    const catv = await h.redis.get(`${h.prefix}cfg:catv`);
    const priv = await go('PATCH', `/v1/admin/fields/${field.id}`, { baseRev: field.rev, public: false });
    expect(priv.statusCode, priv.body).toBe(200);
    const off = await go('PATCH', `/v1/admin/prompts/${prompt.id}`, { baseRev: prompt.rev, active: false });
    expect(off.statusCode, off.body).toBe(200);
    const after = await loadedConfig();
    expect(await h.redis.get(`${h.prefix}cfg:catv`)).toBe(catv);
    expect(await h.redis.get(`${h.prefix}cat:catv:pending`)).toBe('1');

    // After: the cached cards are served without them, by both routes.
    const later = await profile();
    expect(later.statusCode).toBe(200);
    expect(shown(later.json())).toEqual({ fields: [], prompts: [] });
    const laterDeck = await deck();
    expect(laterDeck.map((c) => c.id)).toEqual([ana.publicUid]);
    expect(shown(laterDeck[0])).toEqual({ fields: [], prompts: [] });

    // The person still sees both on their own profile; the documents' ETags moved.
    const me = await call(h, '/v1/me', { token: ana.token });
    expect(me.statusCode).toBe(200);
    const own = meSchema.parse(me.json()).profile!;
    expect(own.fields.map((f) => f.fieldId)).toContain(field.id);
    expect(own.prompts.map((p) => p.promptId)).toContain(prompt.id);
    expect(String(me.headers['etag'])).not.toBe(meTag);
    expect(String(after.headers['etag'])).not.toBe(configTag);
  });
});

describe.skipIf(!hasInfrastructure)('a field made sensitive while the walk waits for the gate (PostgreSQL, Valkey, BullMQ)', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  let pool: Pool;
  let worker: WorkerRuntime | null = null;
  let queue: Queue;
  const media: MediaStore = {
    storage: new FakeObjectStorage(),
    privateBucket: 'uploads',
    mediaBucket: 'media',
    urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: CDN_KEY, scheme: 'hmac' }),
  };

  beforeAll(async () => {
    db = await migratedDatabase();
    // No job producer given: the app's own, on BullMQ.
    h = await startAdminHarness(db, {}, { media });
    owner = await adminAs(h, 'superadmin');
    pool = createPool({ connectionString: db.url, applicationName: 'content-effects-worker', max: 2 });
    queue = new Queue('maint', { connection: h.redis, prefix: `${h.prefix}bull` });
  }, 120_000);

  afterAll(async () => {
    await worker?.stop();
    await queue?.close();
    await pool?.end();
    await h?.close();
    await db?.drop();
  });

  async function person(name: string) {
    const user = await seedUser(h, { name, gender: 1, interestedIn: 4, country: 'TR' });
    await db.sql.query(`UPDATE profiles SET text_state = 2, about = 'Hello' WHERE user_id = $1`, [user.id]);
    return user;
  }

  /** When the fixed job runs (ms), from BullMQ's delayed set; null when it is not delayed. */
  const dueAt = async () => {
    const score = await h.redis.zscore(queue.toKey('delayed'), FIELDS_RESYNC_JOB_ID);
    return score === null ? null : Math.floor(Number(score) / 0x1000);
  };

  it('runs the deletion within two minutes of the save, never behind the gate, and keeps the answers off cards meanwhile', async () => {
    const created = await admin(
      h,
      '/v1/admin/fields',
      { key: 'faith', kind: 'single', labels: { en: 'Faith', fa: 'باور' }, options: [{ labels: { en: 'One' } }, { labels: { en: 'Two' } }] },
      { token: owner.accessToken, method: 'POST' },
    );
    expect(created.statusCode, created.body).toBe(201);
    const field = adminFieldResultSchema.parse(created.json()).field;
    const ana = await person('Ana');
    const ben = await person('Ben');
    const viewer = await person('Cem');
    await db.sql.query(`INSERT INTO profile_field_values (user_id, field_id, opt) VALUES ($1, $3, 1), ($2, $3, 2)`, [ana.id, ben.id, field.id]);
    // Ben agreed to sensitive fields; Ana did not.
    await db.sql.query(`INSERT INTO user_consents (user_id, kind, version) VALUES ($1, 4, 1)`, [ben.id]);
    const shown = async (target: { publicUid: string }) => {
      const res = await call(h, `/v1/profiles/${target.publicUid}`, { token: viewer.token });
      expect(res.statusCode, res.body).toBe(200);
      return profileCardSchema.parse(res.json()).fields.map((f) => f.fieldId);
    };
    expect(await shown(ana)).toEqual([field.id]);
    expect(await shown(ben)).toEqual([field.id]);

    // A card bump in the last ten minutes holds the gate, one waits for it, and the walk is delayed until it opens (as the worker leaves it).
    await requestCatalogueBump(h.redis, h.app.keys);
    expect(await requestCatalogueBump(h.redis, h.app.keys)).toMatchObject({ pending: true });
    await queue.add('fields-resync', {}, { jobId: FIELDS_RESYNC_JOB_ID, delay: CATALOGUE_BUMP_GAP_MS, attempts: 3, removeOnComplete: true });
    const gate = (await dueAt())!;

    // Made sensitive: the waiting job is moved to two minutes from the save.
    const saved = Date.now();
    const res = await admin(h, `/v1/admin/fields/${field.id}`, { baseRev: field.rev, sensitive: true }, { token: owner.accessToken, method: 'PATCH' });
    expect(res.statusCode, res.body).toBe(200);
    expect(adminFieldResultSchema.parse(res.json())).toMatchObject({ field: { sensitive: true, purging: true }, sideEffects: 'done' });
    const due = (await dueAt())!;
    expect(due).toBeGreaterThanOrEqual(saved + FIELDS_RESYNC_DELAY_MS);
    expect(due).toBeLessThanOrEqual(Date.now() + FIELDS_RESYNC_DELAY_MS);
    expect(gate - due).toBeGreaterThan(CATALOGUE_BUMP_GAP_MS - FIELDS_RESYNC_DELAY_MS - 60_000);
    console.info(`fields-resync: due ${Math.round((due - saved) / 1000)} s after the save (the gate was ${Math.round((gate - saved) / 1000)} s away)`);

    // Meanwhile (once this process has the new catalogue) the field is on nobody's card.
    await expect.poll(async () => (await shown(ana)).length, { timeout: 5_000 }).toBe(0);
    expect(await shown(ben)).toEqual([]);

    // Its time comes (brought forward here: the test does not wait two minutes) and the worker runs it.
    await (await queue.getJob(FIELDS_RESYNC_JOB_ID))!.promote();
    await startTheWorker();
    const record = async () => {
      const raw = await h.redis.hget(`${h.prefix}ops:runs`, 'maint/fields-resync');
      return raw === null ? null : runRecordSchema.parse(JSON.parse(raw));
    };
    await expect.poll(record, { timeout: 15_000 }).not.toBeNull();
    // Ana's answer is gone, Ben's kept, the mark cleared; the run waits for the gate again, recorded with what it did.
    const left = await db.sql.query<{ user_id: string }>(`SELECT user_id::text FROM profile_field_values WHERE field_id = $1`, [field.id]);
    expect(left.rows.map((r) => r.user_id)).toEqual([ben.id]);
    expect((await row<{ purge_unconsented: boolean }>(db, `SELECT purge_unconsented FROM profile_field_defs WHERE id = $1`, [field.id])).purge_unconsented).toBe(false);
    const run = (await record())!;
    expect(run.summary).toMatchObject({ leased: true, purgedFields: 1, purgedUsers: 1, bumped: false });
    expect(run.summary['again']).toBeGreaterThan(0);
    expect(await (await queue.getJob(FIELDS_RESYNC_JOB_ID))?.getState()).toBe('delayed');
    // The mark is cleared: Ben's answer is on his card again; Ana has none.
    await expect.poll(async () => (await shown(ben)).length, { timeout: 5_000 }).toBe(1);
    expect(await shown(ana)).toEqual([]);
    await (await queue.getJob(FIELDS_RESYNC_JOB_ID))?.remove();
  }, 120_000);

  /** The worker's `maint` processor on BullMQ, started once. */
  async function startTheWorker() {
    if (worker) return;
    const config = loadWorkerConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      DATABASE_URL: db.url,
      REDIS_URL: h.app.config.redis.url,
      REDIS_KEY_PREFIX: h.prefix,
      ID_PUBLIC_KEY: h.app.config.ids.publicKey,
      ID_BILLING_KEY: h.app.config.ids.billingKey,
      WORKER_ID: 'content-effects-worker',
    });
    worker = await startWorker(config, {
      logger: pino({ level: 'silent' }),
      queues: [{ name: 'maint', concurrency: 1, process: maintQueue.process }],
      consumers: [],
      services: {
        pg: pool,
        cache: h.redis,
        ids: h.app.ids,
        keys: h.app.keys,
        publicIds: h.app.publicIds,
        realtime: new FakeRealtimePublisher(),
        media: null,
        photoModerator: { moderate: async () => ({ decision: 'review' }) } as never,
      },
    });
  }

  /** An active person in discovery: location, two approved photos, approved texts. */
  async function located(name: string, gender: number, interestedIn: number, cell: string) {
    const user = await seedUser(h, { name, gender, interestedIn, country: 'TR' });
    const centre = cellCentre(cell);
    await db.sql.query(`UPDATE profiles SET text_state = 2, about = 'Hello' WHERE user_id = $1`, [user.id]);
    await db.sql.query(
      `INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'TR', ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography)`,
      [user.id, cell, centre.lng, centre.lat],
    );
    for (let position = 0; position < 2; position += 1) {
      await db.sql.query(
        `INSERT INTO photos (id, user_id, position, status, width, height, blurhash, blob_ver) VALUES ($1, $2, $3, 3, 1080, 1350, 'L6PZfSi_.AyE', 1)`,
        [h.app.ids.nextId(), user.id, position],
      );
    }
    return user;
  }

  it('takes a person kept in a deck only by a sensitive answer given without the consent out of it once the answer is deleted', async () => {
    const created = await admin(
      h,
      '/v1/admin/fields',
      {
        key: 'creed',
        kind: 'single',
        labels: { en: 'Creed', fa: 'آیین' },
        options: [{ labels: { en: 'One' } }, { labels: { en: 'Two' } }],
        filterable: true,
        premiumFilter: false,
      },
      { token: owner.accessToken, method: 'POST' },
    );
    expect(created.statusCode, created.body).toBe(201);
    const field = adminFieldResultSchema.parse(created.json()).field;
    const eda = await located('Eda', 1, 4, NEAR);
    const dan = await located('Dan', 1, 4, NEAR);
    const viewer = await located('Can', 2, 4, CELL);
    await db.sql.query(`INSERT INTO profile_field_values (user_id, field_id, opt) VALUES ($1, $3, 1), ($2, $3, 1)`, [eda.id, dan.id, field.id]);
    // Dan agreed to sensitive fields; Eda did not.
    await db.sql.query(`INSERT INTO user_consents (user_id, kind, version) VALUES ($1, 4, 1)`, [dan.id]);
    // The viewer filters on the field (once this process has the new catalogue), and their deck was built under that filter.
    await expect
      .poll(async () => (await call(h, '/v1/me/preferences', { method: 'PATCH', token: viewer.token, body: { filters: { creed: [1] } } })).statusCode, { timeout: 5_000 })
      .toBe(200);
    const versions = await db.sql.query<{ user_id: string; version: number }>(`SELECT user_id::text, version FROM profiles WHERE user_id = ANY($1::bigint[])`, [[eda.id, dan.id]]);
    const versionOf = (id: string) => versions.rows.find((r) => r.user_id === id)!.version;
    await writeDeck(h.app.cache, h.app.keys, viewer.id, {
      kept: [],
      front: [],
      back: [eda, dan].map((p) => ({ userId: p.id, version: versionOf(p.id), km: 2, flags: 0 })),
      builtAt: Date.now(),
      cursor: null,
      exhaustedAt: null,
    });
    const deck = async () => {
      const res = await call(h, '/v1/deck', { token: viewer.token });
      expect(res.statusCode, res.body).toBe(200);
      return deckPageSchema.parse(res.json()).cards.map((c) => c.id);
    };
    expect(await deck()).toEqual([eda.publicUid, dan.publicUid]);

    // Made sensitive; the worker runs the deletion (brought forward here).
    const res = await admin(h, `/v1/admin/fields/${field.id}`, { baseRev: field.rev, sensitive: true }, { token: owner.accessToken, method: 'PATCH' });
    expect(res.statusCode, res.body).toBe(200);
    await startTheWorker();
    await (await queue.getJob(FIELDS_RESYNC_JOB_ID))?.promote().catch(() => undefined);
    await expect
      .poll(async () => (await db.sql.query(`SELECT 1 FROM profile_field_defs WHERE id = $1 AND NOT purge_unconsented`, [field.id])).rowCount, { timeout: 15_000 })
      .toBe(1);
    const left = await db.sql.query<{ user_id: string }>(`SELECT user_id::text FROM profile_field_values WHERE field_id = $1`, [field.id]);
    expect(left.rows.map((r) => r.user_id)).toEqual([dan.id]);

    // Eda was in this deck only for the answer now deleted: she leaves it (her card, built again, no longer passes the filter); Dan stays.
    expect(await deck()).toEqual([dan.publicUid]);
    expect(await deck()).toEqual([dan.publicUid]);
    await (await queue.getJob(FIELDS_RESYNC_JOB_ID))?.remove();
  }, 120_000);
});

describe.skipIf(!hasInfrastructure)('sensitive filters on rebuilt deck cards follow the refill (PostgreSQL, Valkey)', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  const media: MediaStore = {
    storage: new FakeObjectStorage(),
    privateBucket: 'uploads',
    mediaBucket: 'media',
    urls: new CdnUrlSigner({ baseUrl: 'https://cdn.test.invalid', signingKey: CDN_KEY, scheme: 'hmac' }),
  };

  beforeAll(async () => {
    db = await migratedDatabase();
    // Jobs only recorded: no worker moves the catalogue version between the reads below.
    h = await startAdminHarness(db, {}, { jobs: new MemoryJobProducer(), media });
    owner = await adminAs(h, 'superadmin');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  /** An active person in discovery who agreed to sensitive fields: location, two approved photos, approved texts. */
  async function located(name: string, gender: number, interestedIn: number, cell: string) {
    const user = await seedUser(h, { name, gender, interestedIn, country: 'TR' });
    const centre = cellCentre(cell);
    await db.sql.query(`UPDATE profiles SET text_state = 2, about = 'Hello' WHERE user_id = $1`, [user.id]);
    await db.sql.query(`INSERT INTO user_consents (user_id, kind, version) VALUES ($1, 4, 1)`, [user.id]);
    await db.sql.query(
      `INSERT INTO user_locations (user_id, home_h3, source, country, home_geo) VALUES ($1, $2, 1, 'TR', ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography)`,
      [user.id, cell, centre.lng, centre.lat],
    );
    for (let position = 0; position < 2; position += 1) {
      await db.sql.query(
        `INSERT INTO photos (id, user_id, position, status, width, height, blurhash, blob_ver) VALUES ($1, $2, $3, 3, 1080, 1350, 'L6PZfSi_.AyE', 1)`,
        [h.app.ids.nextId(), user.id, position],
      );
    }
    return user;
  }

  it('drops a rebuilt card only for a filter the refill applies: not one on a field turned off, nor a paid one without the plan; warm reads stay at 0 statements', async () => {
    const field = async (key: string) => {
      const res = await admin(
        h,
        '/v1/admin/fields',
        { key, kind: 'single', labels: { en: key }, options: [{ labels: { en: 'One' } }, { labels: { en: 'Two' } }], filterable: true, premiumFilter: false, sensitive: true },
        { token: owner.accessToken, method: 'POST' },
      );
      expect(res.statusCode, res.body).toBe(201);
      return adminFieldResultSchema.parse(res.json()).field;
    };
    // `kin` stays an active free filter; `vow` is turned off and `sect` made paid after the viewer saved filters on all three.
    const kin = await field('kin');
    const vow = await field('vow');
    const sect = await field('sect');
    const off = await located('Off', 1, 4, NEAR);
    const paid = await located('Paid', 1, 4, NEAR);
    const fails = await located('Fails', 1, 4, NEAR);
    const answers: [{ id: string }, number, number, number][] = [
      [off, 1, 2, 1], // fails only `vow`, the field turned off
      [paid, 1, 1, 2], // fails only `sect`, the paid filter
      [fails, 2, 1, 1], // fails `kin`, a filter that applies
    ];
    for (const [person, k, v, s] of answers) {
      await db.sql.query(`INSERT INTO profile_field_values (user_id, field_id, opt) VALUES ($1, $2, $3), ($1, $4, $5), ($1, $6, $7)`, [person.id, kin.id, k, vow.id, v, sect.id, s]);
    }
    const viewer = await located('Can', 2, 4, CELL);
    await expect
      .poll(async () => (await call(h, '/v1/me/preferences', { method: 'PATCH', token: viewer.token, body: { filters: { kin: [1], vow: [1], sect: [1] } } })).statusCode, {
        timeout: 5_000,
      })
      .toBe(200);
    const patch = async (id: number, rev: number, body: Record<string, unknown>) => {
      const res = await admin(h, `/v1/admin/fields/${id}`, { baseRev: rev, ...body }, { token: owner.accessToken, method: 'PATCH' });
      expect(res.statusCode, res.body).toBe(200);
    };
    await patch(vow.id, vow.rev, { active: false });
    await patch(sect.id, sect.rev, { premiumFilter: true });
    await expect
      .poll(() => {
        const fields = h.app.cfg.get().fieldsByKey;
        return [fields.get('vow')?.active, fields.get('sect')?.premiumFilter];
      }, { timeout: 5_000 })
      .toEqual([false, true]);

    // The queue was built under the filters; each person's card changed since, so each is built again.
    const versions = await db.sql.query<{ user_id: string; version: number }>(`SELECT user_id::text, version FROM profiles WHERE user_id = ANY($1::bigint[])`, [
      [off.id, paid.id, fails.id],
    ]);
    const versionOf = (id: string) => versions.rows.find((r) => r.user_id === id)!.version;
    await writeDeck(h.app.cache, h.app.keys, viewer.id, {
      kept: [],
      front: [],
      back: [off, paid, fails].map((p) => ({ userId: p.id, version: versionOf(p.id), km: 2, flags: 0 })),
      builtAt: Date.now() - 1_000,
      cursor: null,
      exhaustedAt: null,
    });
    await markProfilesChanged(h.redis, h.app.keys, [off.id, paid.id, fails.id]);
    const deck = async () => {
      const res = await call(h, '/v1/deck', { token: viewer.token });
      expect(res.statusCode, res.body).toBe(200);
      return { ids: deckPageSchema.parse(res.json()).cards.map((c) => c.id), statements: statements(res) };
    };

    // Within budget (the cards, and the viewer's plan once, cold): only the person failing the applied filter leaves.
    expect((await deck()).ids).toEqual([off.publicUid, paid.publicUid]);
    await expect.poll(async () => (await readDeckHead(h.app.cache, h.app.keys, viewer.id, 5)).entries.every((e) => e.checkedAt !== undefined)).toBe(true);
    // Warm: no statement, the same page.
    expect(await deck()).toEqual({ ids: [off.publicUid, paid.publicUid], statements: 0 });
    // Built again with the plan cached: only the card's statement.
    await markProfilesChanged(h.redis, h.app.keys, [paid.id]);
    expect(await deck()).toEqual({ ids: [off.publicUid, paid.publicUid], statements: 1 });
  }, 60_000);
});
