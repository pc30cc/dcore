import { HIDDEN_CONTACTS_DEFAULT, configSchema, hiddenContactSchema, hiddenContactsSchema } from '@app/shared';
import { FakeRealtimePublisher, hashDomains, safetyJobAttempts, utcDay } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { call, json, migratedDatabase, problemExt, row, rows, seedUser, setAppConfig, startHarness, statements, type Harness, type SeededUser, type TestDatabase } from './accountSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * Hidden from people I know, the routes (`/v1/me/hidden-contacts`): what a
 * person reads back (an id and a time), the refusals and the two limits, the
 * switch, a Valkey failure and its retry; and what must never be told: a
 * number that belongs to a member and one that belongs to nobody get the
 * same answer for the same work, and no answer, log line, job or key holds a
 * number or its hash. Who then does not find whom: `hiddenPlaces.test.ts`.
 */

const ROUTE = '/v1/me/hidden-contacts';
const LATER = '900719925474099';

let counter = 0;
/** A fresh Iranian mobile number, ten digits after the country's code. */
function number(): string {
  counter += 1;
  return `+98935${String((Date.now() + counter * 104_729) % 10_000_000).padStart(7, '0')}`;
}

/** The ways a number may be written in a text: with its country code, as dialled at home, and the bare ten digits. */
function written(e164: string): string[] {
  const local = e164.slice(3);
  return [e164, e164.slice(1), `0${local}`, local];
}

describe.skipIf(!hasInfrastructure)('hidden contacts: the routes', () => {
  let db: TestDatabase;
  let h: Harness;
  const jobs = new MemoryJobProducer();
  const realtime = new FakeRealtimePublisher();
  /** Every number this suite hid or tried to. */
  const numbers: string[] = [];

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startHarness(db, {}, { jobs, realtime });
    await db.sql.query(`INSERT INTO app_config (key, value) VALUES ('safety.hide', $1::jsonb)`, [JSON.stringify(HIDDEN_CONTACTS_DEFAULT)]);
  }, 90_000);
  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });
  beforeEach(() => {
    jobs.jobs.length = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    jobs.failWith = null;
  });

  const fresh = (): string => {
    const e164 = number();
    numbers.push(e164);
    return e164;
  };
  const person = (options: Parameters<typeof seedUser>[1] = {}) => seedUser(h, { name: 'Nia', gender: 1, interestedIn: 4, ...options });
  /** An account that signs in with a number. */
  async function member(e164: string): Promise<SeededUser> {
    const user = await seedUser(h, { name: 'Bo', gender: 2, interestedIn: 2 });
    await signsInWith(user, e164);
    return user;
  }
  async function signsInWith(user: SeededUser, e164: string): Promise<void> {
    const [subject] = h.app.secrets.hasher.hashAll(hashDomains.phone, e164);
    await db.sql.query(`INSERT INTO auth_identities (id, user_id, provider, hash_kid, subject_hash) VALUES ($1, $2, 1, $3, $4)`, [h.app.ids.nextId(), user.id, subject!.kid, subject!.hash]);
  }
  const hide = (user: SeededUser, phone: unknown) => call(h, ROUTE, { method: 'POST', token: user.token, body: { phone } });
  const list = async (user: SeededUser) => {
    const res = await call(h, ROUTE, { token: user.token });
    expect(res.statusCode, res.body).toBe(200);
    return hiddenContactsSchema.strict().parse(res.json()).items;
  };
  const hidden = async (user: SeededUser, phone: string) => {
    const res = await hide(user, phone);
    expect(res.statusCode, res.body).toBe(200);
    return hiddenContactSchema.strict().parse(res.json());
  };
  const remove = (user: SeededUser, id?: string) => call(h, id === undefined ? ROUTE : `${ROUTE}/${id}`, { method: 'DELETE', token: user.token });
  const rowsOf = (user: SeededUser) =>
    rows<{ id: string; viewer_id: string | null }>(db, `SELECT id::text, viewer_id::text FROM hidden_contacts WHERE owner_id = $1 ORDER BY id DESC`, [user.id]);
  const usedToday = async (user: SeededUser) => Number((await h.redis.get(h.app.keys.quota('hide', user.id, utcDay(Date.now())))) ?? 0);
  const limits = (value: Record<string, unknown>) => setAppConfig(h, 'safety.hide', { ...HIDDEN_CONTACTS_DEFAULT, ...value });

  it('answers a number by its row alone, lists the newest first, and keeps one row per number however it is written', async () => {
    const nia = await person();
    expect(await list(nia)).toEqual([]);
    const [first, second] = [fresh(), fresh()];
    const one = await hidden(nia, first);
    const two = await hidden(nia, second);
    expect(await list(nia)).toEqual([two, one]);
    expect(Math.abs(Date.parse(two.createdAt) - Date.now())).toBeLessThan(60_000);

    // The same number, typed as people type: the row it has, not another one.
    const persian = first.replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]!);
    for (const again of [first, `00${first.slice(1)}`, `${first.slice(0, 3)} ${first.slice(3, 6)} ${first.slice(6)}`, persian]) expect(await hidden(nia, again)).toEqual(one);
    expect(await list(nia)).toEqual([two, one]);

    const read = await call(h, ROUTE, { token: nia.token });
    expect(read.headers['cache-control']).toBe('private, no-store');
    expect(statements(read)).toBe(1);
  });

  it('gives a member’s number and a stranger’s the same answer for the same work', async () => {
    const nia = await person();
    const [taken, free] = [fresh(), fresh()];
    const holder = await member(taken);
    await hidden(nia, fresh());

    /** The answer, the statements, the Valkey commands (each account and row by its part, not its id) and the job. */
    const watched = async (phone: string) => {
      const commands: string[][] = [];
      const clients = [...new Set([h.app.redis, h.app.cache])];
      const spies = clients.map((client) => {
        const send = client.sendCommand.bind(client);
        return vi.spyOn(client, 'sendCommand').mockImplementation(((command: { name: string; args: unknown[] }, stream: never) => {
          commands.push([command.name, ...command.args.map(String)]);
          return send(command as never, stream);
        }) as never);
      });
      jobs.jobs.length = 0;
      const res = await hide(nia, phone);
      for (const spy of spies) spy.mockRestore();
      const { id } = hiddenContactSchema.parse(res.json());
      const part = (text: string) =>
        text
          .replaceAll(nia.id, 'OWNER')
          .replaceAll(holder.id, 'HOLDER')
          .replaceAll(id, 'ROW')
          .replace(/^(.*:(?:deck|deckm|xplo|soco|socme)):0$/, '$1:HOLDER')
          .replace(/[0-9]{13,}/g, 'TIME');
      const queued = jobs.jobs.map((job) => ({ ...job, id: part(job.id).replace(/\.[0-9]+$/, '.SLOT'), data: JSON.parse(part(JSON.stringify(job.data))) as unknown }));
      const headers = Object.fromEntries(Object.entries(res.headers).filter(([name]) => !['date', 'x-request-id', 'x-ratelimit-remaining', 'x-ratelimit-reset'].includes(name)));
      return {
        answer: { status: res.statusCode, headers, body: part(res.body).replace(/"createdAt":"[^"]+"/, '"createdAt":"TIME"'), length: res.body.length, statements: statements(res) },
        commands: commands.map((command) => command.map(part).join(' ')),
        queued,
      };
    };

    const [member1, stranger1] = [await watched(taken), await watched(free)];
    expect(stranger1).toEqual(member1);
    // What was compared is the whole of it: one statement, the holder's lists cleared, one delayed job that names the row alone.
    expect(member1.answer).toMatchObject({ status: 200, statements: 1, body: '{"id":"ROW","createdAt":"TIME"}' });
    for (const [name, key] of [['lrem', 'deck:HOLDER'], ['hdel', 'deckm:HOLDER'], ['set', 'xplo:HOLDER'], ['set', 'soco:HOLDER'], ['del', 'socme:HOLDER']]) {
      expect(member1.commands.some((command) => command.startsWith(`${name} `) && command.includes(`${key}`)), `${name} ${key}`).toBe(true);
    }
    expect(member1.queued).toEqual([
      { queue: 'safety', name: 'hidden-lists', id: 'hidden-lists.ROW.SLOT', data: { contactId: 'ROW' }, options: { delayMs: 32_000, attempts: safetyJobAttempts.hiddenLists.attempts, backoffMs: safetyJobAttempts.hiddenLists.backoffMs } },
    ]);

    // Hidden already: alike again.
    const [member2, stranger2] = [await watched(taken), await watched(free)];
    expect(stranger2).toEqual(member2);
    expect(member2.answer).toEqual(member1.answer);

    // And refused: a member's number she does not hide yet tells no more than a stranger's.
    await limits({ max: 3 });
    const [other, nobody] = [fresh(), fresh()];
    await member(other);
    const refused = [await hide(nia, other), await hide(nia, nobody)].map((res) => ({ status: res.statusCode, body: { ...json(res), requestId: null }, statements: statements(res) }));
    expect(refused[1]).toEqual(refused[0]);
    expect(refused[0]).toMatchObject({ status: 422, body: { code: 'limit_reached', limit: 3 }, statements: 1 });
    await limits({});

    // The list and its removal say nothing of it either.
    expect((await rowsOf(nia)).filter((r) => r.viewer_id !== null)).toHaveLength(1);
    for (const item of await list(nia)) expect(Object.keys(item).sort()).toEqual(['createdAt', 'id']);
    const removed = await Promise.all((await list(nia)).map((item) => remove(nia, item.id)));
    expect(new Set(removed.map((res) => `${res.statusCode} ${res.body} ${statements(res)}`))).toEqual(new Set(['204  1']));
  });

  it('refuses the person’s own number and a number that is none', async () => {
    const nia = await person();
    const own = fresh();
    await signsInWith(nia, own);
    for (const phone of [own, `00${own.slice(1)}`]) {
      const res = await hide(nia, phone);
      expect(res.statusCode).toBe(422);
      expect(json(res)).toMatchObject({ code: 'phone_own' });
    }
    for (const phone of ['+98', '09351234567', '+982188776655', 'my brother', '+1415', '   ']) {
      const res = await hide(nia, phone);
      expect(res.statusCode, phone).toBe(400);
      expect(json(res)).toMatchObject({ code: 'phone_invalid' });
      expect(statements(res), phone).toBe(0);
    }
    for (const body of [{}, { phone: '' }, { phone: 9_891_212_345 }, { phone: `+98912${'1'.repeat(60)}` }]) {
      const res = await call(h, ROUTE, { method: 'POST', token: nia.token, body });
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(await rowsOf(nia)).toEqual([]);
    // None of them was a new number of the day.
    expect(await usedToday(nia)).toBe(0);
  });

  it('allows so many new numbers a day, counting only new ones, and so many in all', async () => {
    await limits({ per_day: 3, max: 5 });
    const nia = await person();
    const day = [fresh(), fresh(), fresh()];
    const first = await hidden(nia, day[0]!);
    // The same one again, a bad one, and one removed and hidden again (that is a new row).
    await hidden(nia, day[0]!);
    await hide(nia, 'nothing');
    expect(await usedToday(nia)).toBe(1);
    await hidden(nia, day[1]!);
    await hidden(nia, day[2]!);
    expect(await usedToday(nia)).toBe(3);

    const over = await hide(nia, fresh());
    expect(over.statusCode).toBe(429);
    expect(problemExt('quota_exceeded', json(over))).toMatchObject({ feature: 'hidden_contacts', canBuy: false });
    const resetsAt = String(json(over)['resetsAt']);
    expect(Date.parse(resetsAt)).toBeGreaterThan(Date.now());
    expect(resetsAt).toMatch(/T00:00:00\.000Z$/);
    // One that is hidden already is still answered, and so is what else she does with her list.
    expect(await hidden(nia, day[0]!)).toEqual(first);
    expect(await list(nia)).toHaveLength(3);

    // The next day: two more, then the list is full, and a full list uses up nothing of the day.
    await h.redis.del(h.app.keys.quota('hide', nia.id, utcDay(Date.now())));
    await hidden(nia, fresh());
    await hidden(nia, fresh());
    const full = await hide(nia, fresh());
    expect(full.statusCode).toBe(422);
    expect(problemExt('limit_reached', json(full))).toMatchObject({ limit: 5 });
    expect(await usedToday(nia)).toBe(2);
    // One goes, one fits.
    expect((await remove(nia, first.id)).statusCode).toBe(204);
    await hidden(nia, fresh());
    expect(await list(nia)).toHaveLength(5);

    // Two at the same moment for the one place that is left: one of them fits.
    await remove(nia, (await list(nia))[0]!.id);
    await h.redis.del(h.app.keys.quota('hide', nia.id, utcDay(Date.now())));
    const race = await Promise.all([hide(nia, fresh()), hide(nia, fresh())]);
    expect(race.map((res) => res.statusCode).sort()).toEqual([200, 422]);
    expect(await rowsOf(nia)).toHaveLength(5);
    await limits({});
  });

  it('limits how often a day a number may be tried at all', async () => {
    const nia = await person();
    const res = await hide(nia, fresh());
    expect(res.headers['x-ratelimit-limit']).toBe('100');
    await limits({ per_day: 60 });
    expect((await hide(nia, fresh())).headers['x-ratelimit-limit']).toBe('300');
    await limits({ per_day: 1 });
    expect((await hide(nia, fresh())).headers['x-ratelimit-limit']).toBe('100');
    await limits({});
    expect((await remove(nia)).headers['x-ratelimit-limit']).toBe('60');
  });

  it('removes one number or all of them, only the person’s own, and says nothing of one that is not there', async () => {
    const [nia, ava] = [await person(), await person({ name: 'Ava' })];
    const shared = fresh();
    const [mine, hers] = [await hidden(nia, shared), await hidden(ava, shared)];
    const other = await hidden(nia, fresh());
    expect(mine.id).not.toBe(hers.id);

    for (const id of [hers.id, LATER]) {
      const res = await remove(nia, id);
      expect([res.statusCode, res.body]).toEqual([204, '']);
    }
    expect(await list(ava)).toEqual([hers]);
    expect(await list(nia)).toEqual([other, mine]);
    expect((await remove(nia, 'none')).statusCode).toBe(400);

    expect((await remove(nia, mine.id)).statusCode).toBe(204);
    expect((await remove(nia, mine.id)).statusCode).toBe(204);
    expect(await list(nia)).toEqual([other]);
    await hidden(nia, fresh());
    expect((await remove(nia)).statusCode).toBe(204);
    expect((await remove(nia)).statusCode).toBe(204);
    expect(await list(nia)).toEqual([]);
    expect(await list(ava)).toEqual([hers]);
  });

  it('is open before the sign-up is over and while snoozed, and needs a full session', async () => {
    const phone = fresh();
    const holder = await member(phone);
    // Still signing up: hidden before anybody can see her at all.
    const signingUp = await seedUser(h, { status: 1 });
    await hidden(signingUp, phone);
    expect(await rowsOf(signingUp)).toMatchObject([{ viewer_id: holder.id }]);
    const snoozed = await person({ status: 4 });
    await hidden(snoozed, phone);
    expect(await list(snoozed)).toHaveLength(1);

    const suspended = await person({ status: 5, scope: 'restricted' });
    for (const res of [await hide(suspended, phone), await call(h, ROUTE, { token: suspended.token }), await remove(suspended), await remove(suspended, LATER)]) expect(res.statusCode).toBe(403);
    for (const res of [await call(h, ROUTE), await call(h, ROUTE, { method: 'POST', body: { phone } })]) expect(res.statusCode).toBe(401);
    expect(await rowsOf(suspended)).toEqual([]);
  });

  it('is told to the app, and off refuses every route while whoever is hidden stays hidden', async () => {
    const nia = await person();
    const phone = fresh();
    const holder = await member(phone);
    const kept = await hidden(nia, phone);
    const told = async () => configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=fa')).json()).hiddenContacts;
    expect(await told()).toEqual({ enabled: true, perDay: 20, max: 300 });

    await limits({ enabled: false, per_day: 7, max: 40 });
    expect(await told()).toEqual({ enabled: false, perDay: 7, max: 40 });
    jobs.jobs.length = 0;
    for (const res of [await hide(nia, fresh()), await hide(nia, phone), await call(h, ROUTE, { token: nia.token }), await remove(nia, kept.id), await remove(nia)]) {
      expect(res.statusCode).toBe(403);
      expect(json(res)).toMatchObject({ code: 'hidden_contacts_off' });
      expect(statements(res)).toBe(0);
    }
    expect(jobs.jobs).toEqual([]);
    expect(await row(db, `SELECT can_see($1, $2, 1) AS his, can_see($2, $1, 1) AS hers`, [holder.id, nia.id])).toEqual({ his: false, hers: true });
    await limits({});
    expect(await list(nia)).toEqual([kept]);
  });

  it('answers 503 when Valkey cannot take its side, and the same request again finishes it', async () => {
    const nia = await person();
    const phone = fresh();
    await member(phone);
    const again = async (res: LightMyRequestResponse) => {
      expect(res.statusCode, res.body).toBe(503);
      expect(res.headers['retry-after']).toBe('2');
      expect(json(res)).toMatchObject({ code: 'service_unavailable' });
    };
    // The queue is away: the number is hidden, and the answer says to ask again.
    jobs.failWith = new Error('down');
    await again(await hide(nia, phone));
    jobs.failWith = null;
    const [stored] = await rowsOf(nia);
    expect(jobs.jobs).toEqual([]);

    // The queue is back, the lists are not: the same.
    const failing = vi.spyOn(h.app.cache, 'pipeline').mockImplementation(() => {
      throw new Error(`write refused for deck:${nia.id}`);
    });
    await again(await hide(nia, phone));
    failing.mockRestore();
    expect(jobs.jobs).toHaveLength(1);

    const res = await hidden(nia, phone);
    expect(res.id).toBe(stored!.id);
    expect(await rowsOf(nia)).toHaveLength(1);
    expect(await usedToday(nia)).toBe(1);
  });

  it('gives the day’s number back when the database fails, and its error names no number', async () => {
    const nia = await person();
    const before = h.logs.length;
    await db.sql.query(`ALTER FUNCTION hidden_contact_add(bigint, bigint, bytea[], smallint, integer) RENAME TO hidden_contact_add_away`);
    try {
      expect((await hide(nia, fresh())).statusCode).toBeGreaterThanOrEqual(500);
    } finally {
      await db.sql.query(`ALTER FUNCTION hidden_contact_add_away(bigint, bigint, bytea[], smallint, integer) RENAME TO hidden_contact_add`);
    }
    expect(await usedToday(nia)).toBe(0);
    expect(h.logs.slice(before).join('\n')).toContain('database error 42883');
    await hidden(nia, fresh());
  });

  it('keeps every number of this suite to itself: no answer, log line, event, job, key or row holds one, nor its hash', async () => {
    expect(numbers.length).toBeGreaterThan(20);
    const keys = await h.redis.keys(`${h.prefix}*`);
    const values = await Promise.all(
      keys.map(async (key) => {
        const type = await h.redis.type(key);
        if (type === 'string') return h.redis.get(key);
        if (type === 'hash') return JSON.stringify(await h.redis.hgetall(key));
        if (type === 'set') return JSON.stringify(await h.redis.smembers(key));
        if (type === 'zset') return JSON.stringify(await h.redis.zrange(key, '0', '-1'));
        if (type === 'list') return JSON.stringify(await h.redis.lrange(key, 0, -1));
        return '';
      }),
    );
    const stored = await rows<{ line: string }>(db, `SELECT row_to_json(h)::text AS line FROM hidden_contacts h`);
    expect(stored.length).toBeGreaterThan(5);
    const places: Record<string, string> = {
      answers: h.bodies.join('\n'),
      logs: h.logs.join('\n'),
      events: JSON.stringify(realtime.published),
      jobs: JSON.stringify(jobs.jobs),
      keys: `${keys.join('\n')}\n${values.join('\n')}`,
      rows: stored.map((r) => r.line).join('\n'),
    };
    expect(places['logs']).toContain(ROUTE);
    for (const e164 of numbers) {
      for (const [place, text] of Object.entries(places)) for (const form of written(e164)) expect(text.includes(form), `${place} hold a number`).toBe(false);
      const [subject] = h.app.secrets.hasher.hashAll(hashDomains.phone, e164);
      for (const [place, text] of Object.entries(places)) {
        if (place === 'rows') continue;
        for (const form of ['hex', 'base64', 'base64url'] as const) expect(text.includes(subject!.hash.toString(form)), `${place} hold a hash`).toBe(false);
      }
    }
  });
});
