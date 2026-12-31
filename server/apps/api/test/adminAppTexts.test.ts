import { adminAppTextHistorySchema, adminAppTextPageSchema, adminAppTextResultSchema, appTextGroups, configSchema, type AdminAppText } from '@app/shared';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { i18nTargetId } from '../src/admin/textTarget.js';
import { textCatalogue } from '../src/services/textCatalogue.js';
import { call, migratedDatabase, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The app's and the server's texts in the admin panel: the merged list
 * (paged by its own order, searched, filtered, orphans listed), an override
 * and its rules (format specifiers, placeholders, store names, locked
 * texts), the reset, the history out of the audit log, and what the app's
 * configuration serves: app texts only, per build, never a locked or
 * misfit one.
 */

const TEXT_TARGET = 13;

describe.skipIf(!hasInfrastructure)('admin: app texts', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let owner: AdminSession;
  let marketing: AdminSession;
  let moderator: AdminSession;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    owner = await adminAs(h, 'superadmin');
    marketing = await adminAs(h, 'marketing');
    moderator = await adminAs(h, 'moderator');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const as =
    (session: AdminSession) =>
    (method: 'GET' | 'PUT' | 'DELETE', url: string, body?: unknown): Promise<LightMyRequestResponse> =>
      admin(h, url, body, { token: session.accessToken, method });
  const go = (method: 'GET' | 'PUT' | 'DELETE', url: string, body?: unknown) => as(owner)(method, url, body);
  const put = (locale: string, key: string, value: string) => go('PUT', `/v1/admin/i18n/${locale}/${key}`, { value });
  const issue = (res: LightMyRequestResponse) => (res.json<{ errors?: { code: string; pointer: string; in: string }[] }>().errors ?? [])[0];
  const page = async (query: string) => {
    const res = await go('GET', `/v1/admin/i18n?${query}`);
    expect(res.statusCode, res.body).toBe(200);
    return { ...adminAppTextPageSchema.parse(res.json()), statements: statements(res) };
  };
  const config = async (store: 'play' | 'bazaar', locale: 'en' | 'fa' | 'tr') => {
    for (let i = 0; i < 100; i += 1) {
      const doc = configSchema.parse((await call(h, `/v1/config?store=${store}&locale=${locale}`)).json());
      if (doc.v === Number((await h.redis.get(`${h.prefix}cfg:v`)) ?? '0')) return doc;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('the configuration did not reload');
  };

  it('lists every text of the catalogue in one statement, paged in its own order', async () => {
    const seen: AdminAppText[] = [];
    let cursor: string | null = null;
    do {
      const query = `locale=en&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const got = await page(query);
      expect(got.statements).toBe(1);
      seen.push(...got.items);
      cursor = got.nextCursor;
    } while (cursor !== null);
    expect(seen.map((t) => t.key)).toEqual(textCatalogue().entries.map((e) => e.key));
    expect(new Set(seen.map((t) => t.key)).size).toBe(seen.length);
    const order = seen.map((t) => appTextGroups.indexOf(t.group));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // App and server texts both, with what an override must keep.
    expect(seen.find((t) => t.key === 'app.deck_filters')).toMatchObject({ source: 'app', group: 'deck', default: 'Filters', override: null, locked: false, max: 1000 });
    expect(seen.find((t) => t.key === 'app.auth_code_sent_to')?.placeholders).toEqual(['%1$s']);
    expect(seen.find((t) => t.key === 'push.match.named')).toMatchObject({ source: 'server', group: 'push', placeholders: ['{name}'], max: 300 });
    expect(seen.find((t) => t.key === 'app.paywall_terms')?.locked).toBe(true);
    expect(seen.find((t) => t.key === 'app.store_name')).toMatchObject({ default: 'Google Play', storeDefaults: { bazaar: 'Cafe Bazaar' } });
    expect(seen.find((t) => t.key === 'app.chat_push_missing_body')?.storeDefaults.bazaar).toBe('New messages arrive only while the app is open.');
  });

  it('searches in any script’s digits, by group, and only the changed ones', async () => {
    const found = await page('locale=fa&q=۱۸&limit=100');
    expect(found.items.map((t) => t.key)).toContain('app.auth_closed_body');
    expect((await page('locale=en&q=FILTERS&limit=100')).items.map((t) => t.key)).toContain('app.deck_filters');
    const push = await page('locale=en&group=push&limit=100');
    expect(push.items.length).toBe(46);
    expect(push.items.every((t) => t.key.startsWith('push.'))).toBe(true);
    expect((await page('locale=tr&changed=true')).items).toEqual([]);
    expect((await go('GET', '/v1/admin/i18n?locale=xx')).statusCode).toBe(400);
  });

  it('stores an override in two statements with its audit row, and the app gets it in its build’s document', async () => {
    const res = await put('en', 'app.deck_filters', 'Search filters');
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(2);
    const { text, sideEffects } = adminAppTextResultSchema.parse(res.json());
    expect(sideEffects).toBe('done');
    expect(text).toMatchObject({ key: 'app.deck_filters', default: 'Filters', override: { value: 'Search filters', updatedBy: { id: String(owner.account.id) } } });
    const rows = await auditRows(db, { action: 'app_text.set', targetType: TEXT_TARGET, targetId: i18nTargetId('en', 'app.deck_filters') });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toEqual({ locale: 'en', key: 'app.deck_filters', before: null, after: 'Search filters' });
    expect((await config('play', 'en')).strings).toMatchObject({ deck_filters: 'Search filters' });
    expect((await config('bazaar', 'en')).strings).toMatchObject({ deck_filters: 'Search filters' });
    // Another language keeps its default.
    expect((await config('play', 'fa')).strings['deck_filters']).toBeUndefined();

    // The same value again writes nothing and records nothing.
    const again = await put('en', 'app.deck_filters', 'Search filters');
    expect(again.statusCode).toBe(200);
    expect(await auditRows(db, { action: 'app_text.set', targetType: TEXT_TARGET, targetId: i18nTargetId('en', 'app.deck_filters') })).toHaveLength(1);

    // One build's own override wins there; the other build keeps the shared one.
    const play = await put('en', 'app.play.deck_filters', 'Filters on Google Play');
    expect(play.statusCode, play.body).toBe(200);
    expect(adminAppTextResultSchema.parse(play.json()).text).toMatchObject({
      key: 'app.deck_filters',
      override: { value: 'Search filters' },
      storeOverrides: { play: { value: 'Filters on Google Play' } },
    });
    expect((await config('play', 'en')).strings['deck_filters']).toBe('Filters on Google Play');
    expect((await config('bazaar', 'en')).strings['deck_filters']).toBe('Search filters');
    const changed = await page('locale=en&changed=true');
    expect(changed.items.map((t) => t.key)).toEqual(['app.deck_filters']);
  });

  it('refuses what the app could not show, and the texts nobody overrides', async () => {
    const refused = async (key: string, value: string, code: string, pointer = '/value') => {
      const res = await put('en', key, value);
      expect(res.statusCode, `${key} ${res.body}`).toBe(422);
      expect(issue(res)).toMatchObject({ code, pointer });
    };
    await refused('app.paywall_terms', 'Rules', 'text_locked', '/key');
    await refused('app.bazaar.paywall_terms', 'Rules', 'text_locked', '/key');
    await refused('app.privacy_only_us_1', 'Phone', 'text_locked', '/key');
    // The age confirm, the deletion grace state, the renewal line and the price buttons.
    await refused('app.onboarding_birthday_confirm_title', 'Continue?', 'text_locked', '/key');
    await refused('app.restore_body_date', 'Your account is gone.', 'text_locked', '/key');
    await refused('app.restricted_billing', 'Your subscription is paused.', 'text_locked', '/key');
    await refused('app.paywall_cta', 'Continue', 'text_locked', '/key');
    await refused('app.packs_buy_store_price', 'Buy', 'text_locked', '/key');
    await refused('app.deck_filters', '   ', 'empty');
    await refused('app.deck_filters', 'x'.repeat(1001), 'too_long');
    await refused('app.deck_filters', 'Fil\u0007ters', 'control_chars');
    await refused('app.deck_filters', 'Filters', 'same_as_default');
    await refused('app.auth_code_sent_to', 'Sent to %2$s.', 'format_invalid');
    await refused('app.auth_code_sent_to', 'Sent to %1$d.', 'format_invalid');
    await refused('app.auth_code_sent_to', 'Sent to 100% of you', 'format_invalid');
    await refused('push.match.named', 'You matched {first}.', 'placeholder_unknown');
    await refused('push.match.title', 'x'.repeat(121), 'too_long');
    // A store's name only in the text of that store's build.
    await refused('app.deck_filters', 'Filters, as on Cafe Bazaar', 'store_named');
    await refused('app.bazaar.deck_filters', 'Filters from Google Play', 'store_named');
    await refused('app.store_name', 'Cafe Bazaar', 'store_named');
    await refused('app.play.store_name', 'Myket', 'store_named');
    expect((await put('en', 'app.bazaar.store_name', 'Cafe Bazaar app store')).statusCode).toBe(422);
    expect((await put('en', 'app.bazaar.store_name', 'کافه‌بازار شما')).statusCode).toBe(200);
    expect((await put('en', 'app.auth_code_sent_to', 'We sent it to %1$s.')).statusCode).toBe(200);
    expect((await put('en', 'push.match.named', '{name} likes you too.')).statusCode).toBe(200);
    // Keys the catalogue lacks, or that are not keys at all.
    expect((await put('en', 'app.no_such_text', 'Hello')).statusCode).toBe(404);
    expect((await put('en', 'app.play.no_such_text', 'Hello')).statusCode).toBe(404);
    expect((await put('en', 'push.nope.title', 'Hello')).statusCode).toBe(404);
    expect((await put('en', 'Bad-Key', 'Hello')).statusCode).toBe(400);
    expect((await go('PUT', '/v1/admin/i18n/en/app.deck_filters', { value: 'x', extra: 1 })).statusCode).toBe(400);
  });

  it('takes a sentence with a number as one text, which keeps its number, with words of its own for one only where the language has them', async () => {
    const listed = async (locale: string) => (await page(`locale=${locale}&q=likes_views_strip&limit=100`)).items;
    const likes = async (locale: string) => (await page(`locale=${locale}&q=paywall_likes__one&limit=100`)).items;
    // Persian words one viewer another way than several, and has the same words for any number of likes.
    expect((await listed('fa')).map((t) => [t.key, t.count, t.placeholders])).toEqual([
      ['app.likes_views_strip', 'other', ['%1$s']],
      ['app.likes_views_strip__one', 'one', ['%1$s']],
    ]);
    expect(await likes('fa')).toEqual([]);
    expect((await likes('en')).map((t) => [t.key, t.count, t.default])).toEqual([['app.paywall_likes__one', 'one', '%1$s person likes you']]);
    expect((await page('locale=fa&q=app.deck_filters&limit=100')).items.find((t) => t.key === 'app.deck_filters')?.count).toBeNull();

    const without = await put('fa', 'app.paywall_benefit_superlikes', 'سوپرلایک در هر هفته');
    expect(without.statusCode, without.body).toBe(422);
    expect(issue(without)).toMatchObject({ code: 'number_missing', pointer: '/value' });
    expect((await put('fa', 'app.paywall_benefit_superlikes', 'هر هفته %1$s سوپرلایک')).statusCode).toBe(200);
    expect((await put('fa', 'app.likes_views_strip__one', '%1$s نفر سر زده')).statusCode).toBe(200);
    // Nothing reads Persian words for one like: there is no such text.
    expect((await put('fa', 'app.paywall_likes__one', '%1$s نفر')).statusCode).toBe(404);
    expect((await put('en', 'app.paywall_months', '%1$s years')).statusCode).toBe(422);
    expect((await put('en', 'app.paywall_months__one', '%1$s year')).statusCode).toBe(422);
    const { strings } = await config('bazaar', 'fa');
    expect(strings).toMatchObject({ paywall_benefit_superlikes: 'هر هفته %1$s سوپرلایک', likes_views_strip__one: '%1$s نفر سر زده' });

    // A row written by hand without the number never reaches a phone, and one nobody reads can still be reset.
    await db.sql.query(
      `INSERT INTO i18n_strings (brand_id, locale, key, value) VALUES (0, 'fa', 'app.packs_quantity_dm', 'چند پیام'), (0, 'fa', 'app.paywall_likes__one', '%1$s نفر')`,
    );
    await h.app.cfg.announce();
    expect((await config('bazaar', 'fa')).strings['packs_quantity_dm']).toBeUndefined();
    expect((await likes('fa')).map((t) => t.key)).toEqual(['app.paywall_likes__one']);
    for (const key of ['app.packs_quantity_dm', 'app.paywall_likes__one', 'app.paywall_benefit_superlikes', 'app.likes_views_strip__one']) {
      expect((await go('DELETE', `/v1/admin/i18n/fa/${key}`)).statusCode, key).toBe(204);
    }
    expect(await likes('fa')).toEqual([]);
  });

  it('never serves a locked, misfit or server override as an app string', async () => {
    await db.sql.query(
      `INSERT INTO i18n_strings (brand_id, locale, key, value) VALUES
         (0, 'tr', 'app.paywall_terms', 'El yazısı'), (0, 'tr', 'app.bazaar.settings_delete', 'Sil'),
         (0, 'tr', 'app.auth_code_sent_to', 'Gönderildi %2$s'), (0, 'tr', 'app.play.store_name', 'Market'),
         (0, 'tr', 'push.match.title', 'Eşleştin'), (0, 'tr', 'catalog.intention.serious', 'Ciddi'),
         (0, 'tr', 'app.gone_text', 'Eski')`,
    );
    await h.app.cfg.announce();
    const play = await config('play', 'tr');
    expect(play.strings).toEqual({ store_name: 'Market' });
    const bazaar = await config('bazaar', 'tr');
    expect(bazaar.strings).toEqual({});
    // The panel lists the hand-written rows (the locked one locked, the unknown one with no default) so they can be reset.
    const changed = (await page('locale=tr&changed=true&limit=100')).items;
    expect(changed.find((t) => t.key === 'app.paywall_terms')).toMatchObject({ locked: true, override: { value: 'El yazısı' } });
    expect(changed.find((t) => t.key === 'app.gone_text')).toMatchObject({ default: null, override: { value: 'Eski' } });
    const reset = await go('DELETE', '/v1/admin/i18n/tr/app.gone_text');
    expect(reset.statusCode).toBe(204);
    expect((await page('locale=tr&changed=true&limit=100')).items.find((t) => t.key === 'app.gone_text')).toBeUndefined();
  });

  it('resets to the default (204, its audit row) and keeps the history newest first, keyset paged', async () => {
    const key = 'app.deck_exhausted_title';
    expect((await put('fa', key, 'یکم')).statusCode).toBe(200);
    expect((await put('fa', key, 'دوم')).statusCode).toBe(200);
    const reset = await go('DELETE', `/v1/admin/i18n/fa/${key}`);
    expect(reset.statusCode).toBe(204);
    expect(statements(reset)).toBe(2);
    const resetRows = await auditRows(db, { action: 'app_text.reset', targetType: TEXT_TARGET, targetId: i18nTargetId('fa', key) });
    expect(resetRows.at(-1)!.detail).toEqual({ locale: 'fa', key, before: 'دوم', after: null });
    const nothing = await go('DELETE', `/v1/admin/i18n/fa/${key}`);
    expect(nothing.statusCode).toBe(404);

    const first = await go('GET', `/v1/admin/i18n/fa/${key}/history?limit=2`);
    expect(first.statusCode).toBe(200);
    expect(statements(first)).toBe(1);
    const one = adminAppTextHistorySchema.parse(first.json());
    expect(one.items.map((c) => [c.action, c.before, c.after])).toEqual([
      ['app_text.reset', 'دوم', null],
      ['app_text.set', 'یکم', 'دوم'],
    ]);
    expect(one.items[0]!.admin?.id).toBe(String(owner.account.id));
    expect(one.nextCursor).not.toBeNull();
    const rest = adminAppTextHistorySchema.parse((await go('GET', `/v1/admin/i18n/fa/${key}/history?limit=2&cursor=${encodeURIComponent(one.nextCursor!)}`)).json());
    expect(rest.items.map((c) => [c.action, c.before, c.after])).toEqual([['app_text.set', null, 'یکم']]);
    expect(rest.nextCursor).toBeNull();
    // Another language's history is its own.
    expect(adminAppTextHistorySchema.parse((await go('GET', `/v1/admin/i18n/en/${key}/history`)).json()).items).toEqual([]);
  });

  it('lets marketing read and not write, and the moderator neither', async () => {
    expect((await as(marketing)('GET', '/v1/admin/i18n?locale=en')).statusCode).toBe(200);
    expect((await as(marketing)('GET', '/v1/admin/i18n/en/app.deck_filters/history')).statusCode).toBe(200);
    expect((await as(marketing)('PUT', '/v1/admin/i18n/en/app.deck_filters', { value: 'Mine' })).statusCode).toBe(403);
    expect((await as(marketing)('DELETE', '/v1/admin/i18n/en/app.deck_filters')).statusCode).toBe(403);
    expect((await as(moderator)('GET', '/v1/admin/i18n?locale=en')).statusCode).toBe(403);
  });
});
