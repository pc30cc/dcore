import { adminFieldResultSchema, adminPromptResultSchema, configSchema, deckPageSchema, meSchema, profileCardSchema } from '@app/shared';
import { CdnUrlSigner, FakeObjectStorage, cellCentre, homeCell, writeDeck, type MediaStore } from '@app/shared/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, row, seedUser, type TestDatabase } from './accountSupport.js';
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
 * ETags move.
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
