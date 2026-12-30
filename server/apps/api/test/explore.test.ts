import { PLATFORM_TIME_ZONE, explorePageSchema, exploreTabsSchema, isBirthday, profileCardSchema, zonedDate } from '@app/shared';
import { DeckFlag, addSeen, cellCentre, homeCell } from '@app/shared/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, migratedDatabase, problemExt, row, seedUser, setAppConfig, startHarness, statements, type Harness, type TestDatabase } from './accountSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Explore against PostgreSQL and Valkey: the tab list (names in the
 * request's language, a tab behind a plan feature locked until the plan has
 * it), a tab's pages read from the list the worker prepared (no statement
 * when the cards are cached), a build asked for while there is none, people
 * hidden since skipped, the week's collection (listed only while there is
 * one, named after it, its list only that collection's), and the tabs that
 * are not served here.
 */

const CELL = homeCell({ lat: 41.03, lng: 28.98 });
const NEAR = homeCell({ lat: 41.05, lng: 29.02 });

describe.skipIf(!hasInfrastructure)('Explore', () => {
  let db: TestDatabase;
  let h: Harness;
  const jobs = new MemoryJobProducer();
  const rawIds: string[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startHarness(db, {}, { jobs });
  }, 60_000);
  afterAll(async () => {
    for (const id of rawIds) for (const body of h?.bodies ?? []) expect(body.includes(`"${id}"`), `raw id ${id} in a response`).toBe(false);
    await h?.close();
    await db?.drop();
  });
  beforeEach(() => {
    jobs.jobs.length = 0;
  });

  /** An active person with a location, preferences and two approved photos (in discovery). */
  async function person(options: { name: string; gender?: number; interestedIn?: number; cell?: string }) {
    const user = await seedUser(h, { name: options.name, gender: options.gender ?? 1, interestedIn: options.interestedIn ?? 4, country: 'TR' });
    rawIds.push(user.id);
    const cell = options.cell ?? NEAR;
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
    const { version } = await row<{ version: number }>(db, `SELECT version FROM profiles WHERE user_id = $1`, [user.id]);
    return { ...user, version };
  }

  async function viewer(name = 'Viewer') {
    return person({ name, gender: 2, interestedIn: 2, cell: CELL });
  }

  async function grantPlus(userId: string): Promise<void> {
    await db.sql.query(`INSERT INTO subscriptions (user_id, started_at, expires_at, plan_id, store, status) VALUES ($1, now(), now() + interval '30 days', 2, 0, 4)`, [userId]);
    await h.app.cache.del(h.app.keys.entitlements(userId, 2));
  }

  async function prepare(owner: string, entries: [string, number, number | null, number][], builtAt = Date.now()): Promise<number> {
    await h.app.cache.set(h.app.keys.exploreList(owner, 'top'), JSON.stringify({ b: builtAt, e: entries }), 'EX', 600);
    return builtAt;
  }

  it('lists the enabled tabs in the request language, the visitors tab locked until the plan has profile views', async () => {
    const me = await viewer();
    const fa = await call(h, '/v1/explore', { token: me.token, headers: { 'accept-language': 'fa' } });
    expect(fa.statusCode, fa.body).toBe(200);
    const tabs = exploreTabsSchema.parse(fa.json()).tabs;
    expect(tabs.map((t) => t.id)).toEqual(['top', 'online', 'nearby', 'new', 'visitors', 'marriage', 'birthday']);
    expect(tabs[0]).toEqual({ id: 'top', kind: 'top', label: 'برترین‌ها' });
    expect(tabs[4]).toEqual({ id: 'visitors', kind: 'visitors', label: 'بازدیدکنندگان', locked: true, feature: 'profile_views' });
    expect(tabs[5]).toMatchObject({ kind: 'goal', label: 'ازدواج' });
    expect(tabs[6]).toEqual({ id: 'birthday', kind: 'birthday', label: 'تولدشونه!' });

    await grantPlus(me.id);
    const en = exploreTabsSchema.parse((await call(h, '/v1/explore', { token: me.token, headers: { 'accept-language': 'en' } })).json()).tabs;
    expect(en[4]).toEqual({ id: 'visitors', kind: 'visitors', label: 'Visitors', feature: 'profile_views' });
    expect(en[0]!.label).toBe('Top picks');
  });

  it('says on a card that it is their birthday only on the day and only when they show it, and never sends the date', async () => {
    const me = await viewer();
    const now = Date.now();
    const bornToday = [-2, -1, 0, 1, 2]
      .map((n) => {
        const day = new Date(now + n * 86_400_000);
        day.setUTCFullYear(1996);
        return day.toISOString().slice(0, 10);
      })
      .find((date) => isBirthday(date, now))!;
    const other = new Date(Date.parse(bornToday) + 30 * 86_400_000).toISOString().slice(0, 10);
    const born = async (name: string, date: string, shown: boolean) => {
      const someone = await person({ name });
      await db.sql.query(`UPDATE users SET birth_date = $2 WHERE id = $1`, [someone.id, date]);
      await db.sql.query(`UPDATE profiles SET show_birthday = $2 WHERE user_id = $1`, [someone.id, shown]);
      const { version } = await row<{ version: number }>(db, `SELECT version FROM profiles WHERE user_id = $1`, [someone.id]);
      if (shown) expect(version).toBeGreaterThan(someone.version);
      return [someone.id, version, 1.2, 0] as [string, number, number, number];
    };
    await prepare(me.id, [await born('Today', bornToday, true), await born('Quiet', bornToday, false), await born('Later', other, true)]);
    const page = await call(h, '/v1/explore/top', { token: me.token });
    const cards = explorePageSchema.parse(page.json()).cards;
    expect(cards.map((card) => [card.name, card.birthday])).toEqual([['Today', true], ['Quiet', undefined], ['Later', undefined]]);
    expect(page.body).not.toContain(bornToday);
    expect(page.body).not.toContain('"bd"');
  });

  it('asks the worker for a list while there is none and says it is being built', async () => {
    const me = await viewer();
    const first = await call(h, '/v1/explore/top', { token: me.token });
    expect(first.statusCode, first.body).toBe(200);
    expect(explorePageSchema.parse(first.json())).toEqual({ cards: [], building: true });
    expect(jobs.jobs).toHaveLength(1);
    expect(jobs.jobs[0]).toMatchObject({ queue: 'deck', name: 'explore', data: { userId: me.id, tab: 'top', store: 2 } });
    expect(jobs.jobs[0]!.id).toMatch(new RegExp(`^explore\\.${me.id}\\.top\\.[0-9]+$`));
    await call(h, '/v1/explore/top', { token: me.token });
    // One build per person, tab and 30-second slot.
    expect(jobs.jobs.length).toBeLessThanOrEqual(2);
  });

  it('pages through the prepared list, skipping people hidden since, with no statement once the cards are cached', async () => {
    const me = await viewer();
    const a = await person({ name: 'Ada' });
    const b = await person({ name: 'Bea' });
    const c = await person({ name: 'Cem' });
    const gone = await person({ name: 'Gone' });
    const builtAt = await prepare(me.id, [
      [a.id, a.version, 1.2, DeckFlag.likesYou | DeckFlag.activeRecently],
      [gone.id, gone.version, 2, 0],
      [b.id, b.version, 3.4, 0],
      [c.id, c.version, 8, 0],
    ]);
    await h.redis.zadd(h.app.keys.accountsHidden(), Date.now(), gone.id);

    const cold = await call(h, '/v1/explore/top?limit=2', { token: me.token });
    expect(cold.statusCode, cold.body).toBe(200);
    expect(cold.headers['cache-control']).toBe('private, no-store');
    const first = explorePageSchema.parse(cold.json());
    for (const card of first.cards) profileCardSchema.strict().parse(card);
    expect(first.cards.map((card) => card.name)).toEqual(['Ada', 'Bea']);
    expect(first.cards[0]).toMatchObject({ id: a.publicUid, likesYou: true, activeRecently: true, distance: { km: 2, lessThan: true } });
    expect(first.nextCursor).toBeDefined();

    const second = await call(h, `/v1/explore/top?limit=2&cursor=${first.nextCursor}`, { token: me.token });
    expect(statements(second)).toBe(1); // Cem's card, built only for the page that shows it
    const page2 = explorePageSchema.parse(second.json());
    expect(page2.cards.map((card) => card.name)).toEqual(['Cem']);
    expect(page2.nextCursor).toBeUndefined();

    const warm = await call(h, '/v1/explore/top?limit=2', { token: me.token });
    expect(statements(warm)).toBe(0);
    expect(jobs.jobs).toEqual([]);

    // A cursor of a list built again since goes on at its place in the new one; a broken one is refused.
    await prepare(me.id, [[b.id, b.version, 3.4, 0], [a.id, a.version, 1.2, 0], [gone.id, gone.version, 2, 0], [c.id, c.version, 8, 0]], builtAt + 1);
    expect(explorePageSchema.parse((await call(h, `/v1/explore/top?cursor=${first.nextCursor}`, { token: me.token })).json()).cards.map((card) => card.name)).toEqual(['Cem']);
    expect((await call(h, '/v1/explore/top?cursor=bad!', { token: me.token })).statusCode).toBe(400);
  });

  it('answers with a list some minutes old at once, less the people swiped since, and has it built again', async () => {
    const me = await viewer();
    const a = await person({ name: 'Ada' });
    const b = await person({ name: 'Bea' });
    const hourOld = Date.now() - 3_600_000;
    await prepare(me.id, [[a.id, a.version, 1.2, 0], [b.id, b.version, 3.4, 0]], hourOld);
    await addSeen(h.app.cache, h.app.keys, me.id, [a.id], { returnDays: 30 });
    const page = explorePageSchema.parse((await call(h, '/v1/explore/top', { token: me.token })).json());
    expect(page.cards.map((card) => card.name)).toEqual(['Bea']);
    expect(page.building).toBeUndefined();
    expect(jobs.jobs).toHaveLength(1);
    expect(jobs.jobs[0]).toMatchObject({ queue: 'deck', name: 'explore', data: { userId: me.id, tab: 'top' } });
  });

  it('serves no list from before the person’s preferences changed, or from another day’s birthdays', async () => {
    const me = await viewer();
    const a = await person({ name: 'Ada' });
    await prepare(me.id, [[a.id, a.version, 1.2, 0]]);
    expect(explorePageSchema.parse((await call(h, '/v1/explore/top', { token: me.token })).json()).cards).toHaveLength(1);
    const patched = await call(h, '/v1/me/preferences', { method: 'PATCH', token: me.token, body: { ageMax: 40 } });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(explorePageSchema.parse((await call(h, '/v1/explore/top', { token: me.token })).json())).toEqual({ cards: [], building: true });

    const yesterday = Date.now() - 86_400_000;
    await h.app.cache.set(h.app.keys.exploreList(a.id, 'birthday'), JSON.stringify({ b: yesterday, e: [[me.id, me.version, 1, 0]] }), 'EX', 600);
    expect(explorePageSchema.parse((await call(h, '/v1/explore/birthday', { token: a.token })).json())).toEqual({ cards: [], building: true });
  });

  describe('the week’s collection', () => {
    const TRAVELERS = { id: 'travelers', enabled: true, label: { en: 'Travelers', fa: 'اهل سفر' }, field: 'travel', options: [1, 2], from: null, until: null };
    const WEEKLY = { id: 'weekly', kind: 'collection', goal: null, feature: null, enabled: true, label: { en: 'Weekly' } };
    let tabsBefore: unknown[];

    beforeAll(async () => {
      tabsBefore = (await row<{ value: unknown[] }>(db, `SELECT value FROM app_config WHERE key = 'explore.tabs'`)).value;
      await setAppConfig(h, 'explore.tabs', [...tabsBefore, WEEKLY]);
    });
    afterAll(async () => {
      await setAppConfig(h, 'explore.tabs', tabsBefore);
      await setAppConfig(h, 'explore.collections', []);
    });

    it('is a tab only while there is one, named after it, until the week or its window ends', async () => {
      const me = await viewer();
      await setAppConfig(h, 'explore.collections', [{ ...TRAVELERS, enabled: false }]);
      const none = exploreTabsSchema.parse((await call(h, '/v1/explore', { token: me.token })).json()).tabs;
      expect(none.map((t) => t.id)).not.toContain('weekly');
      expect(problemExt('not_found', (await call(h, '/v1/explore/weekly', { token: me.token })).json())).toBeTruthy();
      expect(jobs.jobs).toEqual([]);

      await setAppConfig(h, 'explore.collections', [TRAVELERS]);
      const fa = exploreTabsSchema.parse((await call(h, '/v1/explore', { token: me.token, headers: { 'accept-language': 'fa' } })).json()).tabs;
      const weekly = fa.find((t) => t.id === 'weekly')!;
      expect(weekly).toMatchObject({ kind: 'collection', label: 'اهل سفر' });
      // The end of the ISO week: Monday 00:00 in the platform's zone (UTC+3:30), a Sunday 20:30 in UTC, within a week.
      const until = Date.parse(weekly.until!);
      expect(weekly.until).toMatch(/T20:30:00\.000Z$/);
      expect(new Date(until).getUTCDay()).toBe(0);
      expect(until - Date.now()).toBeGreaterThan(0);
      expect(until - Date.now()).toBeLessThanOrEqual(7 * 86_400_000);
      // No Turkish name: the English one.
      const tr = exploreTabsSchema.parse((await call(h, '/v1/explore', { token: me.token, headers: { 'accept-language': 'tr' } })).json()).tabs;
      expect(tr.find((t) => t.id === 'weekly')!.label).toBe('Travelers');

      // A collection whose window holds today comes first, until the end of its last day.
      const today = zonedDate(Date.now(), PLATFORM_TIME_ZONE);
      await setAppConfig(h, 'explore.collections', [TRAVELERS, { ...TRAVELERS, id: 'today', label: { en: 'Only today' }, from: today, until: today }]);
      const windowed = exploreTabsSchema.parse((await call(h, '/v1/explore', { token: me.token, headers: { 'accept-language': 'en' } })).json()).tabs.find((t) => t.id === 'weekly')!;
      expect(windowed).toMatchObject({ label: 'Only today', until: `${today}T20:30:00.000Z` });
    });

    it('serves only the list built for this week’s collection; a cursor into another one ends the paging', async () => {
      const me = await viewer();
      const a = await person({ name: 'Ada' });
      const b = await person({ name: 'Bea' });
      await setAppConfig(h, 'explore.collections', [TRAVELERS]);
      const key = h.app.keys.exploreList(me.id, 'weekly');
      const builtAt = Date.now();
      await h.app.cache.set(key, JSON.stringify({ b: builtAt, e: [[a.id, a.version, 1, 0], [b.id, b.version, 2, 0]], c: 'travelers' }), 'EX', 600);
      const first = await call(h, '/v1/explore/weekly?limit=1', { token: me.token });
      expect(first.statusCode, first.body).toBe(200);
      expect(statements(first)).toBeLessThanOrEqual(2);
      const page = explorePageSchema.parse(first.json());
      expect(page.cards.map((card) => card.name)).toEqual(['Ada']);
      expect(jobs.jobs).toEqual([]);

      // Last week's list (another collection): its cursor ends the paging, a first page asks for this week's.
      await h.app.cache.set(key, JSON.stringify({ b: builtAt, e: [[a.id, a.version, 1, 0], [b.id, b.version, 2, 0]], c: 'last_week' }), 'EX', 600);
      expect(explorePageSchema.parse((await call(h, `/v1/explore/weekly?limit=1&cursor=${page.nextCursor}`, { token: me.token })).json())).toEqual({ cards: [] });
      expect(explorePageSchema.parse((await call(h, '/v1/explore/weekly', { token: me.token })).json())).toEqual({ cards: [], building: true });
      expect(jobs.jobs).toHaveLength(1);
      expect(jobs.jobs[0]).toMatchObject({ queue: 'deck', name: 'explore', data: { userId: me.id, tab: 'weekly' } });
    });
  });

  it('serves no visitors, unknown or disabled tab here, and a tab behind a feature only with it', async () => {
    const me = await viewer();
    expect(problemExt('not_found', (await call(h, '/v1/explore/visitors', { token: me.token })).json())).toBeTruthy();
    expect(problemExt('not_found', (await call(h, '/v1/explore/nothing', { token: me.token })).json())).toBeTruthy();
    const { value: before } = await row<{ value: unknown[] }>(db, `SELECT value FROM app_config WHERE key = 'explore.tabs'`);
    try {
      await setAppConfig(h, 'explore.tabs', [
        ...before.slice(1),
        { id: 'top', kind: 'top', goal: null, feature: null, enabled: false, label: { en: 'Top' } },
        { id: 'paid', kind: 'top', goal: null, feature: 'second_look', enabled: true, label: { en: 'Paid' } },
      ]);
      expect(problemExt('not_found', (await call(h, '/v1/explore/top', { token: me.token })).json())).toBeTruthy();
      const locked = await call(h, '/v1/explore/paid', { token: me.token });
      expect(locked.statusCode).toBe(403);
      expect(problemExt('entitlement_required', locked.json())).toMatchObject({ feature: 'second_look' });
      const tabs = exploreTabsSchema.parse((await call(h, '/v1/explore', { token: me.token })).json()).tabs;
      expect(tabs.map((t) => t.id)).not.toContain('top');
      expect(tabs.find((t) => t.id === 'paid')).toMatchObject({ locked: true, feature: 'second_look' });
      await grantPlus(me.id);
      expect((await call(h, '/v1/explore/paid', { token: me.token })).json()).toEqual({ cards: [], building: true });
    } finally {
      await setAppConfig(h, 'explore.tabs', before);
    }
  });

  it('needs a finished account with a place', async () => {
    const onboarding = await seedUser(h, { status: 1 });
    expect(problemExt('onboarding_incomplete', (await call(h, '/v1/explore/top', { token: onboarding.token })).json())).toBeTruthy();
    const nowhere = await seedUser(h, { name: 'Lost', interestedIn: 2 });
    expect(problemExt('location_required', (await call(h, '/v1/explore/top', { token: nowhere.token })).json())).toBeTruthy();
    expect((await call(h, '/v1/explore')).statusCode).toBe(401);
    expect(jobs.jobs).toEqual([]);
  });
});
