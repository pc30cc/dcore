import { readFileSync } from 'node:fs';
import { configSchema, type ConfigAnnouncement } from '@app/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, json, migratedDatabase, row, seedUser, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, lastAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * In-app announcements: the panel's drafts and their checks, revisions,
 * publish, end and delete, the cap of 10 live ones, the audit rows, the
 * configuration documents per store and locale, and the app's event report.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

interface Wire {
  id: string;
  rev: number;
  status: string;
  startsAt: string;
  endsAt: string;
  counts: { shown: number; tapped: number; dismissed: number } | null;
  [key: string]: unknown;
}

describe.skipIf(!hasInfrastructure)('admin announcements and the app side', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let chief: AdminSession;
  let marketing: AdminSession;
  let support: AdminSession;
  let counter = 0;
  const unique = (word: string) => `${word}${(counter += 1)}`;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    chief = await adminAs(h, 'superadmin');
    marketing = await adminAs(h, 'marketing');
    support = await adminAs(h, 'support');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const as = (who: AdminSession, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    admin(h, url, method === 'GET' || method === 'DELETE' ? body : (body ?? {}), { token: who.accessToken, method });

  const result = (res: Awaited<ReturnType<typeof as>>) => res.json<{ announcement: Wire; sideEffects?: string }>();

  async function draft(extra: Record<string, unknown> = {}, who: AdminSession = chief): Promise<Wire> {
    const res = await as(who, 'POST', '/v1/admin/announcements', {
      name: unique('Notice '),
      texts: { en: { title: 'Voice prompts', body: 'Answer with your voice.' } },
      ...extra,
    });
    expect(res.statusCode, res.body).toBe(201);
    return result(res).announcement;
  }

  async function publish(a: Wire, who: AdminSession = chief): Promise<Wire> {
    const res = await as(who, 'POST', `/v1/admin/announcements/${a.id}/publish`, { baseRev: a.rev });
    expect(res.statusCode, res.body).toBe(200);
    return result(res).announcement;
  }

  async function end(a: Wire): Promise<Wire> {
    const res = await as(chief, 'POST', `/v1/admin/announcements/${a.id}/end`, { baseRev: a.rev });
    expect(res.statusCode, res.body).toBe(200);
    return result(res).announcement;
  }

  /** Ends every live announcement (a test that needs room under the cap). */
  async function endAll(): Promise<void> {
    await db.sql.query(`UPDATE announcements SET status = 3, ended_at = now(), rev = rev + 1 WHERE status = 2`);
  }

  async function documentOf(store: 'play' | 'bazaar', locale: 'fa' | 'en' | 'tr'): Promise<ConfigAnnouncement[]> {
    await h.app.cfg.reload();
    const res = await call(h, `/v1/config?store=${store}&locale=${locale}`);
    expect(res.statusCode, res.body).toBe(200);
    return configSchema.strict().parse(res.json()).announcements;
  }

  const version = async () => Number((await h.redis.get(`${h.prefix}cfg:v`)) ?? 0);
  const errors = (res: Awaited<ReturnType<typeof as>>) => (json(res)['errors'] as { pointer: string; code: string }[]).map((e) => `${e.pointer} ${e.code}`);

  it('creates a draft with defaults, changes only what differs, and refuses a stale rev', async () => {
    const before = await version();
    const res = await as(marketing, 'POST', '/v1/admin/announcements', { name: 'Defaults' });
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(2);
    const created = result(res);
    const a = created.announcement;
    expect(created.sideEffects).toBe('done');
    expect(a).toMatchObject({ rev: 1, status: 'draft', kind: 'banner', store: null, texts: {}, link: null, dismissible: true, counts: null });
    expect(a['audience']).toEqual({ plans: 'any', minVersion: null, maxVersion: null });
    expect(Date.parse(a.endsAt) - Date.parse(a.startsAt)).toBe(7 * DAY);
    expect(a['createdBy']).toMatchObject({ id: String(marketing.account.id) });
    expect(await version()).toBeGreaterThan(before);
    const audit = await lastAudit(db, { action: 'announcement.create', targetType: 24, targetId: a.id });
    expect(audit?.detail).toMatchObject({ after: { name: 'Defaults', kind: 'banner', store: null } });

    const same = await as(marketing, 'PATCH', `/v1/admin/announcements/${a.id}`, { baseRev: 1, name: 'Defaults', dismissible: true });
    expect(same.statusCode, same.body).toBe(200);
    expect(statements(same)).toBe(1);
    const unchanged = result(same);
    expect(Object.keys(unchanged)).toEqual(['announcement']);
    expect(unchanged.announcement.rev).toBe(1);

    const changed = await as(marketing, 'PATCH', `/v1/admin/announcements/${a.id}`, {
      baseRev: 1,
      kind: 'dialog',
      texts: { fa: { title: ' تازه‌ها ', body: 'پاسخ صوتی بدهید.\nدر نمایه‌تان.', action: '  ' } },
      link: { to: 'likes', plan: 'plus' },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(statements(changed)).toBe(2);
    expect(result(changed).announcement).toMatchObject({
      rev: 2,
      kind: 'dialog',
      texts: { fa: { title: 'تازه‌ها', body: 'پاسخ صوتی بدهید.\nدر نمایه‌تان.' } },
      // A plan only goes with the plans page.
      link: { to: 'likes' },
    });
    const update = await lastAudit(db, { action: 'announcement.update', targetType: 24, targetId: a.id });
    expect(update?.detail).toMatchObject({ status: 'draft', changed: ['kind', 'texts', 'link'], before: { kind: 'banner', link: null }, after: { kind: 'dialog', link: { to: 'likes' } } });

    const stale = await as(marketing, 'PATCH', `/v1/admin/announcements/${a.id}`, { baseRev: 1, name: 'Late' });
    expect(stale.statusCode).toBe(409);
    expect(json(stale)['reason']).toBe('stale');
    expect((await as(marketing, 'PATCH', '/v1/admin/announcements/99999999', { baseRev: 1, name: 'Nobody' })).statusCode).toBe(404);
    expect((await as(marketing, 'GET', '/v1/admin/announcements/99999999999')).statusCode).toBe(404);
    expect((await as(support, 'POST', '/v1/admin/announcements', { name: 'Not mine' })).statusCode).toBe(403);
  });

  it('checks texts, the store, the link, the versions and the window at the field', async () => {
    const bad = await as(chief, 'POST', '/v1/admin/announcements', {
      name: unique('Bad '),
      store: 'play',
      texts: { en: { title: 'Now on Cafe Bazaar', body: 'x', action: 'Open myket' }, fa: { title: 'فقط عنوان', body: '' }, tr: { title: '', body: '', action: 'Tamam' } },
      link: { to: 'plans', plan: 'nope' },
      audience: { plans: 'paid', minVersion: 90, maxVersion: 80 },
    });
    expect(bad.statusCode, bad.body).toBe(422);
    expect(errors(bad)).toEqual(
      expect.arrayContaining([
        '/texts/en/title store_named',
        '/texts/en/action store_named',
        '/texts/fa text_pair',
        '/texts/tr text_pair',
        '/link/plan unknown_plan',
        '/audience/maxVersion version_range',
      ]),
    );
    // One store's announcement may name that store; one for both stores none.
    await draft({ store: 'play', texts: { en: { title: 'Rate us on Google Play', body: 'Thanks.' } } });
    const both = await as(chief, 'POST', '/v1/admin/announcements', { name: unique('Both '), texts: { en: { title: 'Rate us on Google Play', body: 'Thanks.' } } });
    expect(errors(both)).toEqual(['/texts/en/title store_named']);
    const address = await as(chief, 'POST', '/v1/admin/announcements', { name: unique('Link '), store: 'bazaar', texts: { en: { title: 'Update', body: 'See play.google.com/store' } } });
    expect(errors(address)).toEqual(['/texts/en/body store_named']);

    const backwards = await as(chief, 'POST', '/v1/admin/announcements', { name: unique('Window '), startsAt: at(DAY), endsAt: at(HOUR) });
    expect(errors(backwards)).toEqual(['/endsAt ends_before_start']);
    const long = await as(chief, 'POST', '/v1/admin/announcements', { name: unique('Window '), startsAt: at(HOUR), endsAt: at(HOUR + 91 * DAY) });
    expect(errors(long)).toEqual(['/endsAt ends_too_far']);

    // One end of the window changed alone is held against the stored other end, and nothing is written.
    const a = await draft({ startsAt: at(HOUR), endsAt: at(2 * DAY) });
    const early = await as(chief, 'PATCH', `/v1/admin/announcements/${a.id}`, { baseRev: a.rev, endsAt: at(0) });
    expect(errors(early)).toEqual(['/endsAt ends_before_start']);
    const far = await as(chief, 'PATCH', `/v1/admin/announcements/${a.id}`, { baseRev: a.rev, endsAt: at(95 * DAY) });
    expect(errors(far)).toEqual(['/endsAt ends_too_far']);
    const kept = await row<{ rev: number }>(db, `SELECT rev FROM announcements WHERE id = $1`, [a.id]);
    expect(kept.rev).toBe(a.rev);
    // A store changed alone is held against the stored texts.
    const named = await draft({ texts: { en: { title: 'New', body: 'Find it on Google Play' } }, store: 'play' });
    const moved = await as(chief, 'PATCH', `/v1/admin/announcements/${named.id}`, { baseRev: named.rev, store: 'bazaar' });
    expect(errors(moved)).toEqual(['/texts/en/body store_named']);
    expect((await row<{ store: number }>(db, `SELECT store FROM announcements WHERE id = $1`, [named.id])).store).toBe(1);

    // The lengths and characters are the wire's own (title 60, text 400, label 24, no control or format characters).
    for (const texts of [
      { en: { title: 'x'.repeat(61), body: 'x' } },
      { en: { title: 'x', body: 'x'.repeat(401) } },
      { en: { title: 'x', body: 'x', action: 'x'.repeat(25) } },
      { en: { title: 'a\u202Eb', body: 'x' } },
      { en: { title: 'a\nb', body: 'x' } },
      { en: { title: 'x', body: 'a\u0007b' } },
    ]) {
      const res = await as(chief, 'POST', '/v1/admin/announcements', { name: unique('Long '), texts });
      expect(res.statusCode, JSON.stringify(texts)).toBe(400);
    }
    // ZWNJ is Persian's, and line breaks belong in a text.
    await draft({ texts: { fa: { title: 'می‌خواهید؟', body: 'یک\nدو' } } });
    expect((await as(chief, 'POST', '/v1/admin/announcements', { name: unique('Copy '), copyFrom: a.id, kind: 'dialog' })).statusCode).toBe(400);
  });

  it('copies an announcement as a new draft', async () => {
    const source = await publish(await draft({ kind: 'dialog', store: 'bazaar', link: { to: 'plans', plan: 'plus' }, dismissible: false }));
    const res = await as(chief, 'POST', '/v1/admin/announcements', { name: 'The copy', copyFrom: source.id });
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(2);
    const copy = result(res).announcement;
    expect(copy).toMatchObject({ name: 'The copy', status: 'draft', rev: 1, kind: 'dialog', store: 'bazaar', link: { to: 'plans', plan: 'plus' }, dismissible: false, texts: source['texts'] });
    expect(copy).not.toHaveProperty('publishedAt');
    expect((await lastAudit(db, { action: 'announcement.create', targetType: 24, targetId: copy.id }))?.detail).toEqual({ copyFrom: source.id, name: 'The copy' });
    expect((await as(chief, 'POST', '/v1/admin/announcements', { name: 'No source', copyFrom: '99999999' })).statusCode).toBe(404);
    await end(source);
  });

  it('publishes after the whole check, with a past start moved to now', async () => {
    const empty = await draft({ texts: {} });
    const refused = await as(chief, 'POST', `/v1/admin/announcements/${empty.id}/publish`, { baseRev: empty.rev });
    expect(errors(refused)).toEqual(['/texts text_required']);
    // Nothing of the refused publish is kept.
    expect((await row<{ status: number; rev: number }>(db, `SELECT status, rev FROM announcements WHERE id = $1`, [empty.id]))).toEqual({ status: 1, rev: empty.rev });

    const over = await draft({ startsAt: at(-3 * DAY), endsAt: at(-DAY) });
    expect(errors(await as(chief, 'POST', `/v1/admin/announcements/${over.id}/publish`, { baseRev: over.rev }))).toEqual(['/endsAt ends_in_past']);

    const before = await version();
    const a = await draft({ startsAt: at(-DAY), endsAt: at(DAY) });
    const res = await as(marketing, 'POST', `/v1/admin/announcements/${a.id}/publish`, { baseRev: a.rev });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(2);
    const published = result(res);
    expect(published.sideEffects).toBe('done');
    expect(published.announcement).toMatchObject({ status: 'published', rev: a.rev + 1, publishedBy: { id: String(marketing.account.id) }, counts: { shown: 0, tapped: 0, dismissed: 0 } });
    expect(Math.abs(Date.parse(published.announcement.startsAt) - Date.now())).toBeLessThan(60_000);
    expect(await version()).toBeGreaterThan(before);
    expect((await lastAudit(db, { action: 'announcement.publish', targetType: 24, targetId: a.id }))?.detail).toMatchObject({ kind: 'banner', store: null, languages: ['en'] });

    const again = await as(chief, 'POST', `/v1/admin/announcements/${a.id}/publish`, { baseRev: published.announcement.rev });
    expect(json(again)['reason']).toBe('announcement_locked');
    const staleDraft = await draft();
    expect(json(await as(chief, 'POST', `/v1/admin/announcements/${staleDraft.id}/publish`, { baseRev: staleDraft.rev + 1 }))['reason']).toBe('stale');

    // A future start is kept.
    const later = await publish(await draft({ startsAt: at(2 * DAY), endsAt: at(3 * DAY) }));
    expect(Date.parse(later.startsAt)).toBeGreaterThan(Date.now() + DAY);
    await end(later);
    await end(published.announcement);
  });

  it('changes a published one with the published checks, ends it, and keeps an ended one as it was', async () => {
    const live = await publish(await draft());
    const renamed = await as(chief, 'PATCH', `/v1/admin/announcements/${live.id}`, { baseRev: live.rev, endsAt: at(5 * DAY), texts: { en: { title: 'Changed', body: 'Still here.' } } });
    expect(renamed.statusCode, renamed.body).toBe(200);
    const after = result(renamed);
    expect(after.announcement).toMatchObject({ status: 'published', rev: live.rev + 1 });
    expect(after.sideEffects).toBe('done');
    const emptied = await as(chief, 'PATCH', `/v1/admin/announcements/${live.id}`, { baseRev: after.announcement.rev, texts: {} });
    expect(errors(emptied)).toEqual(['/texts text_required']);
    const ended = await as(chief, 'PATCH', `/v1/admin/announcements/${live.id}`, { baseRev: after.announcement.rev, startsAt: at(-2 * DAY), endsAt: at(-HOUR) });
    expect(errors(ended)).toEqual(['/endsAt ends_in_past']);

    const draftOnly = await draft();
    expect(json(await as(chief, 'POST', `/v1/admin/announcements/${draftOnly.id}/end`, { baseRev: draftOnly.rev }))['reason']).toBe('announcement_locked');
    expect(json(await as(chief, 'POST', `/v1/admin/announcements/${live.id}/end`, { baseRev: live.rev }))['reason']).toBe('stale');
    const res = await as(chief, 'POST', `/v1/admin/announcements/${live.id}/end`, { baseRev: after.announcement.rev });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(2);
    const gone = result(res).announcement;
    expect(gone).toMatchObject({ status: 'ended', endedBy: { id: String(chief.account.id) } });
    expect((await lastAudit(db, { action: 'announcement.end', targetType: 24, targetId: live.id }))?.detail).toMatchObject({ name: live['name'] });

    const locked = await as(chief, 'PATCH', `/v1/admin/announcements/${live.id}`, { baseRev: gone.rev, name: 'Too late' });
    expect(locked.statusCode).toBe(409);
    expect(json(locked)['reason']).toBe('announcement_locked');
    expect(json(await as(chief, 'POST', `/v1/admin/announcements/${live.id}/end`, { baseRev: gone.rev }))['reason']).toBe('announcement_locked');
  });

  it('deletes drafts only', async () => {
    const live = await publish(await draft());
    const refused = await as(chief, 'DELETE', `/v1/admin/announcements/${live.id}`);
    expect(refused.statusCode).toBe(409);
    expect(json(refused)['reason']).toBe('announcement_locked');
    await end(live);

    const a = await draft();
    const res = await as(marketing, 'DELETE', `/v1/admin/announcements/${a.id}`);
    expect(res.statusCode, res.body).toBe(204);
    expect(statements(res)).toBe(2);
    expect((await lastAudit(db, { action: 'announcement.delete', targetType: 24, targetId: a.id }))?.detail).toMatchObject({ before: { name: a['name'] } });
    expect((await as(marketing, 'DELETE', `/v1/admin/announcements/${a.id}`)).statusCode).toBe(404);
    expect((await as(marketing, 'GET', `/v1/admin/announcements/${a.id}`)).statusCode).toBe(404);
  });

  it('keeps at most 10 published and not past their end', async () => {
    await endAll();
    const live: Wire[] = [];
    for (let i = 0; i < 10; i += 1) live.push(await publish(await draft()));
    const eleventh = await draft();
    const res = await as(chief, 'POST', `/v1/admin/announcements/${eleventh.id}/publish`, { baseRev: eleventh.rev });
    expect(res.statusCode, res.body).toBe(409);
    expect(json(res)['reason']).toBe('too_many');
    expect((await row<{ status: number }>(db, `SELECT status FROM announcements WHERE id = $1`, [eleventh.id])).status).toBe(1);
    // One past its end no longer counts, and extending it needs room again.
    await db.sql.query(`UPDATE announcements SET starts_at = now() - interval '2 days', ends_at = now() - interval '1 hour' WHERE id = $1`, [live[0]!.id]);
    const room = await publish(eleventh);
    const back = await as(chief, 'PATCH', `/v1/admin/announcements/${live[0]!.id}`, { baseRev: live[0]!.rev, startsAt: at(-HOUR), endsAt: at(DAY) });
    expect(json(back)['reason']).toBe('too_many');
    await end(room);
    expect((await as(chief, 'PATCH', `/v1/admin/announcements/${live[0]!.id}`, { baseRev: live[0]!.rev, startsAt: at(-HOUR), endsAt: at(DAY) })).statusCode).toBe(200);
    await endAll();
  });

  it('lists newest first by status, a page at a time', async () => {
    const a = await draft();
    const b = await draft({ texts: { fa: { title: 'سلام', body: 'متن' }, en: { title: 'Hi', body: 'Text' } } });
    const res = await as(marketing, 'GET', '/v1/admin/announcements?status=draft&limit=1');
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(1);
    const first = res.json<{ items: { id: string; languages: string[]; status: string }[]; nextCursor: string | null }>();
    expect(first.items).toEqual([expect.objectContaining({ id: b.id, status: 'draft', languages: ['en', 'fa'] })]);
    const next = (await as(marketing, 'GET', `/v1/admin/announcements?status=draft&limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`)).json<{ items: { id: string }[] }>();
    expect(next.items.map((i) => i.id)).toEqual([a.id]);
    const ended = (await as(marketing, 'GET', '/v1/admin/announcements?status=ended&limit=50')).json<{ items: { status: string }[] }>();
    expect(ended.items.length).toBeGreaterThan(0);
    expect(new Set(ended.items.map((i) => i.status))).toEqual(new Set(['ended']));
    expect((await as(marketing, 'GET', '/v1/admin/announcements?status=sending')).statusCode).toBe(400);
  });

  it('puts the live ones in each document of their store with a text in its locale, newest start first', async () => {
    await endAll();
    const playOnly = await publish(
      await draft({
        kind: 'dialog',
        store: 'play',
        texts: { en: { title: 'Play news', body: 'For Play.', action: 'Open' }, fa: { title: 'خبر', body: 'برای همه.' } },
        link: { to: 'plans', plan: 'plus' },
        audience: { plans: 'free', minVersion: 40, maxVersion: null },
        startsAt: at(-HOUR),
        endsAt: at(2 * DAY),
        dismissible: false,
      }),
    );
    const everyone = await publish(await draft({ texts: { en: { title: 'Everyone', body: 'Both builds.' } }, startsAt: at(HOUR), endsAt: at(DAY) }));
    const hidden = await draft({ texts: { en: { title: 'Draft', body: 'Not yet.' } } });
    const over = await end(await publish(await draft({ texts: { en: { title: 'Over', body: 'Ended.' } } })));

    const playEn = await documentOf('play', 'en');
    expect(playEn.map((a) => a.id)).toEqual([Number(everyone.id), Number(playOnly.id)]);
    expect(playEn[1]).toEqual({
      id: Number(playOnly.id),
      kind: 'dialog',
      title: 'Play news',
      body: 'For Play.',
      action: 'Open',
      link: { to: 'plans', plan: 'plus' },
      startsAt: playOnly.startsAt,
      endsAt: playOnly.endsAt,
      dismissible: false,
      plans: 'free',
      minVersion: 40,
    });
    expect(playEn[0]).toEqual({ id: Number(everyone.id), kind: 'banner', title: 'Everyone', body: 'Both builds.', startsAt: everyone.startsAt, endsAt: everyone.endsAt, dismissible: true, plans: 'any' });
    expect((await documentOf('play', 'fa')).map((a) => [a.id, a.title])).toEqual([[Number(playOnly.id), 'خبر']]);
    expect(await documentOf('play', 'tr')).toEqual([]);
    expect((await documentOf('bazaar', 'en')).map((a) => a.id)).toEqual([Number(everyone.id)]);
    expect(await documentOf('bazaar', 'fa')).toEqual([]);
    for (const absent of [hidden, over]) expect(playEn.map((a) => a.id)).not.toContain(Number(absent.id));
    await endAll();
  });

  it('says on which pages a banner stands, and never of a dialog', async () => {
    await endAll();
    const audience = { plans: 'any', minVersion: null, maxVersion: null, places: ['home', 'chats'] };
    const texts = { fa: { title: 'یلداتان مبارک', body: 'امشب همه‌ی سوپرلایک‌ها دو برابر است.' } };
    const banner = await publish(await draft({ texts, audience }));
    const dialog = await publish(await draft({ kind: 'dialog', texts, audience }));
    expect(banner['audience']).toEqual(audience);
    const shown = await documentOf('bazaar', 'fa');
    expect(shown.find((a) => a.id === Number(banner.id))?.places).toEqual(['home', 'chats']);
    expect(shown.find((a) => a.id === Number(dialog.id))).not.toHaveProperty('places');

    // Its pages change while it runs; the same page twice or none at all is refused.
    const moved = await as(marketing, 'PATCH', `/v1/admin/announcements/${banner.id}`, { baseRev: banner.rev, audience: { ...audience, places: ['likes'] } });
    expect(moved.statusCode, moved.body).toBe(200);
    expect((await documentOf('bazaar', 'fa')).find((a) => a.id === Number(banner.id))?.places).toEqual(['likes']);
    for (const places of [[], ['likes', 'likes'], ['settings']]) {
      const refused = await as(marketing, 'PATCH', `/v1/admin/announcements/${banner.id}`, { baseRev: result(moved).announcement.rev, audience: { ...audience, places } });
      expect(refused.statusCode, JSON.stringify(places)).toBe(400);
    }
    await endAll();
  });

  it('counts events of live announcements by person, always 204 with no statement, and shows the counts', async () => {
    await endAll();
    const live = await publish(await draft({ endsAt: at(2 * DAY) }));
    const waiting = await draft();
    await h.app.cfg.reload();
    const person: SeededUser = await seedUser(h);
    const other: SeededUser = await seedUser(h);
    const report = (who: SeededUser, id: string, body?: unknown) =>
      call(h, `/v1/announcements/${id}/events`, { method: 'POST', token: who.token, ...(body === undefined ? {} : { body }) });
    const quiet = async (label: string, res: Awaited<ReturnType<typeof report>>) => {
      expect(res.statusCode, `${label}: ${res.body}`).toBe(204);
      expect(statements(res), label).toBe(0);
    };
    const fixture = JSON.parse(readFileSync(new URL('../../../packages/shared/fixtures/requests/announcement-event.json', import.meta.url), 'utf8')) as Record<string, unknown>;

    await quiet('the fixture', await report(person, live.id, fixture));
    await quiet('shown twice', await report(person, live.id, { event: 'shown' }));
    await quiet('another person', await report(other, live.id, { event: 'shown' }));
    await quiet('tapped', await report(person, live.id, { event: 'tapped' }));
    await quiet('an unknown event', await report(person, live.id, { event: 'liked' }));
    await quiet('no body', await report(person, live.id));
    await quiet('a draft', await report(person, waiting.id, { event: 'shown' }));
    await quiet('no such id', await report(person, '99999', { event: 'shown' }));
    await quiet('an id beyond the column', await report(person, '9999999999', { event: 'shown' }));

    const k = h.app.keys;
    expect(await h.redis.pfcount(k.announcementEvents(live.id, 'shown'))).toBe(2);
    expect(await h.redis.pfcount(k.announcementEvents(live.id, 'tapped'))).toBe(1);
    expect(await h.redis.exists(k.announcementEvents(live.id, 'dismissed'), k.announcementEvents(waiting.id, 'shown'), k.announcementEvents('99999', 'shown'))).toBe(0);
    // Kept 30 days after the end.
    const ttl = await h.redis.pttl(k.announcementEvents(live.id, 'shown'));
    expect(Math.abs(ttl - (Date.parse(live.endsAt) + 30 * DAY - Date.now()))).toBeLessThan(60_000);

    const read = await as(marketing, 'GET', `/v1/admin/announcements/${live.id}`);
    expect(statements(read)).toBe(1);
    expect(result(read).announcement.counts).toEqual({ shown: 2, tapped: 1, dismissed: 0 });

    // Ended: no longer in the live list, nothing more counts; the counts stay readable.
    await end(live);
    await h.app.cfg.reload();
    await quiet('ended', await report(other, live.id, { event: 'dismissed' }));
    expect(await h.redis.exists(k.announcementEvents(live.id, 'dismissed'))).toBe(0);
    expect(result(await as(marketing, 'GET', `/v1/admin/announcements/${live.id}`)).announcement.counts).toEqual({ shown: 2, tapped: 1, dismissed: 0 });

    // Signed out: refused before the route.
    expect((await call(h, `/v1/announcements/${live.id}/events`, { method: 'POST', body: { event: 'shown' } })).statusCode).toBe(401);
  });
});
