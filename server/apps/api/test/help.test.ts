import { adminHelpListSchema, adminHelpOrderResultSchema, adminHelpResultSchema, helpDocumentSchema, problemSchemaFor, type AdminHelpArticle } from '@app/shared';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, json, migratedDatabase, row, startHarness, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, lastAudit, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The help page: the panel's articles (drafts, revisions, publish and take
 * back, order, delete of a draft, the cap of 300 published, the text rules,
 * the audit rows) and `GET /v1/help` (its shape, the store's articles, the
 * English fallback, the ETag and 304, the cached document rebuilt after a
 * save, the rate limit).
 */

const HELP_TARGET = 25;

describe.skipIf(!hasInfrastructure)('help articles and GET /v1/help', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let editor: AdminSession;
  let marketing: AdminSession;
  let moderator: AdminSession;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    editor = await adminAs(h, 'admin');
    marketing = await adminAs(h, 'marketing');
    moderator = await adminAs(h, 'moderator');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  const as = (who: AdminSession, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    admin(h, url, method === 'GET' || method === 'DELETE' ? body : (body ?? {}), { token: who.accessToken, method });
  const go = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => as(editor, method, url, body);
  const articleOf = (res: LightMyRequestResponse) => adminHelpResultSchema.parse(res.json());
  const errors = (res: LightMyRequestResponse) => {
    problemSchemaFor('field_invalid').parse(res.json());
    return (json(res)['errors'] as { pointer: string; code: string }[]).map((e) => `${e.pointer} ${e.code}`);
  };
  const reason = (res: LightMyRequestResponse) => (json(res)['reason'] as string | undefined) ?? null;

  async function draft(body: Record<string, unknown>): Promise<AdminHelpArticle> {
    const res = await go('POST', '/v1/admin/help', body);
    expect(res.statusCode, res.body).toBe(201);
    return articleOf(res).article;
  }

  async function publish(a: AdminHelpArticle): Promise<AdminHelpArticle> {
    const res = await go('POST', `/v1/admin/help/${a.id}/publish`, { baseRev: a.rev });
    expect(res.statusCode, res.body).toBe(200);
    return articleOf(res).article;
  }

  const page = (store: 'play' | 'bazaar', locale: 'fa' | 'en' | 'tr', headers: Record<string, string> = {}) => call(h, `/v1/help?store=${store}&locale=${locale}`, { headers });
  const version = async () => Number(await h.redis.get(h.app.keys.helpVersion()));

  const EN = (question: string) => ({ question, answer: `${question}: the answer.\nA second line.` });

  it('serves an empty document before anything is published', async () => {
    const res = await page('bazaar', 'fa');
    expect(res.statusCode, res.body).toBe(200);
    const doc = helpDocumentSchema.strict().parse(res.json());
    expect(doc.topics).toEqual([]);
    expect(res.headers.etag).toBe(`"${doc.v}"`);
    expect(res.headers['cache-control']).toBe('public, max-age=3600');
    expect(statements(res)).toBe(1);
  });

  it('keeps drafts with their revisions and audit rows, and refuses a stale rev', async () => {
    const before = await version();
    const res = await go('POST', '/v1/admin/help', { topic: 'account' });
    expect(res.statusCode, res.body).toBe(201);
    expect(statements(res)).toBe(2);
    const created = articleOf(res);
    expect(created.sideEffects).toBe('done');
    expect(created.article).toMatchObject({ rev: 1, topic: 'account', store: null, status: 'draft', texts: {}, createdBy: { id: String(editor.account.id) } });
    expect(await version()).toBeGreaterThan(before);
    expect((await lastAudit(db, { action: 'help.create', targetType: HELP_TARGET, targetId: created.article.id }))?.detail).toEqual({
      after: { topic: 'account', store: null, texts: {} },
    });

    const same = await go('PATCH', `/v1/admin/help/${created.article.id}`, { baseRev: 1, topic: 'account' });
    expect(same.statusCode, same.body).toBe(200);
    expect(statements(same)).toBe(1);
    expect(Object.keys(same.json())).toEqual(['article']);

    const changed = await go('PATCH', `/v1/admin/help/${created.article.id}`, {
      baseRev: 1,
      texts: { en: { question: '  How do I change my number?  ', answer: 'Open Settings.\nThen Account.' }, fa: { question: '', answer: '' } },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(statements(changed)).toBe(2);
    const a = articleOf(changed);
    expect(a.sideEffects).toBe('done');
    expect(a.article).toMatchObject({ rev: 2, texts: { en: { question: 'How do I change my number?', answer: 'Open Settings.\nThen Account.' } } });
    expect(Object.keys(a.article.texts)).toEqual(['en']);
    expect((await lastAudit(db, { action: 'help.update', targetType: HELP_TARGET, targetId: a.article.id }))?.detail).toMatchObject({
      status: 'draft',
      changed: ['texts'],
      before: { texts: {} },
    });

    const stale = await go('PATCH', `/v1/admin/help/${a.article.id}`, { baseRev: 1, topic: 'privacy' });
    expect(stale.statusCode).toBe(409);
    expect(reason(stale)).toBe('stale');
    expect((await go('GET', '/v1/admin/help/99999999')).statusCode).toBe(404);
    expect((await go('GET', '/v1/admin/help/99999999999')).statusCode).toBe(404);
    const got = await go('GET', `/v1/admin/help/${a.article.id}`);
    expect(statements(got)).toBe(1);
    expect(articleOf(got).article).toEqual(a.article);
  });

  it('checks the texts: a pair, one line, no format characters, no store named outside its own subscriptions article', async () => {
    expect(errors(await go('POST', '/v1/admin/help', { topic: 'profile', texts: { en: { question: 'A question', answer: '  ' } } }))).toEqual(['/texts/en text_pair']);
    expect((await go('POST', '/v1/admin/help', { topic: 'profile', texts: { en: { question: 'Two\nlines', answer: 'An answer' } } })).statusCode).toBe(400);
    expect((await go('POST', '/v1/admin/help', { topic: 'profile', texts: { en: { question: 'Hidden\u202emark', answer: 'An answer' } } })).statusCode).toBe(400);
    expect((await go('POST', '/v1/admin/help', { topic: 'profile', texts: { en: { question: 'A question', answer: 'Bell\u0007' } } })).statusCode).toBe(400);
    expect((await go('POST', '/v1/admin/help', { topic: 'profile', texts: { en: { question: 'x'.repeat(161), answer: 'An answer' } } })).statusCode).toBe(400);
    // ZWNJ in Persian words is kept.
    const persian = await draft({ topic: 'profile', texts: { fa: { question: 'چطور عکس‌هایم را عوض کنم؟', answer: 'از صفحهٔ نمایه.' } } });
    expect(persian.texts.fa?.question).toBe('چطور عکس‌هایم را عوض کنم؟');

    const named = await go('POST', '/v1/admin/help', { topic: 'account', texts: { en: { question: 'Where is the app?', answer: 'Update it from Google Play.' } } });
    expect(named.statusCode).toBe(422);
    expect(errors(named)).toEqual(['/texts/en/answer store_named']);
    // The subscriptions article of one store may name that store, never the other.
    const own = await draft({ topic: 'subscriptions', store: 'play', texts: { en: { question: 'How do I cancel?', answer: 'Cancel in Google Play, under Subscriptions.' } } });
    expect(own.store).toBe('play');
    expect(errors(await go('POST', '/v1/admin/help', { topic: 'subscriptions', store: 'play', texts: { en: { question: 'Cafe Bazaar?', answer: 'An answer' } } }))).toEqual([
      '/texts/en/question store_named',
    ]);
    expect(errors(await go('POST', '/v1/admin/help', { topic: 'subscriptions', texts: { en: { question: 'How do I cancel?', answer: 'In Google Play.' } } }))).toEqual([
      '/texts/en/answer store_named',
    ]);
    // Moving it to another store or topic is checked the same way, and leaves nothing.
    const moved = await go('PATCH', `/v1/admin/help/${own.id}`, { baseRev: own.rev, store: 'bazaar' });
    expect(errors(moved)).toEqual(['/texts/en/answer store_named']);
    expect(errors(await go('PATCH', `/v1/admin/help/${own.id}`, { baseRev: own.rev, topic: 'privacy' }))).toEqual(['/texts/en/answer store_named']);
    expect(articleOf(await go('GET', `/v1/admin/help/${own.id}`)).article).toMatchObject({ rev: own.rev, store: 'play', topic: 'subscriptions' });
  });

  it('publishes a draft with a text, takes it back, and keeps a published one written', async () => {
    const empty = await draft({ topic: 'safety' });
    const refused = await go('POST', `/v1/admin/help/${empty.id}/publish`, { baseRev: empty.rev });
    expect(errors(refused)).toEqual(['/texts text_required']);
    expect(articleOf(await go('GET', `/v1/admin/help/${empty.id}`)).article.status).toBe('draft');

    const a = await draft({ topic: 'safety', texts: { en: EN('What happens after I report someone?') } });
    const res = await go('POST', `/v1/admin/help/${a.id}/publish`, { baseRev: a.rev });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(2);
    const published = articleOf(res);
    expect(published).toMatchObject({ sideEffects: 'done', article: { status: 'published', rev: a.rev + 1 } });
    expect((await lastAudit(db, { action: 'help.publish', targetType: HELP_TARGET, targetId: a.id }))?.detail).toEqual({ topic: 'safety', store: null, languages: ['en'] });

    const again = await go('POST', `/v1/admin/help/${a.id}/publish`, { baseRev: published.article.rev });
    expect(again.statusCode).toBe(409);
    expect(reason(again)).toBe('stale');
    // A published article keeps a language.
    expect(errors(await go('PATCH', `/v1/admin/help/${a.id}`, { baseRev: published.article.rev, texts: {} }))).toEqual(['/texts text_required']);

    const back = await go('POST', `/v1/admin/help/${a.id}/unpublish`, { baseRev: published.article.rev });
    expect(back.statusCode, back.body).toBe(200);
    expect(articleOf(back).article.status).toBe('draft');
    expect(await lastAudit(db, { action: 'help.unpublish', targetType: HELP_TARGET, targetId: a.id })).not.toBeNull();
    const twice = await go('POST', `/v1/admin/help/${a.id}/unpublish`, { baseRev: articleOf(back).article.rev });
    expect(reason(twice)).toBe('stale');
  });

  it('serves the published articles of the store, in the language asked for or English, with an ETag, and rebuilds after a save', async () => {
    await db.sql.query(`DELETE FROM help_articles`);
    const both = await publish(await draft({ topic: 'account', texts: { en: EN('Change my number'), fa: { question: 'تغییر شماره', answer: 'از تنظیمات.' } } }));
    const englishOnly = await publish(await draft({ topic: 'account', texts: { en: EN('Pause my account') } }));
    const persianOnly = await publish(await draft({ topic: 'privacy', texts: { fa: { question: 'حریم خصوصی', answer: 'پاسخ.' } } }));
    const play = await publish(await draft({ topic: 'subscriptions', store: 'play', texts: { en: EN('Cancel in Google Play') } }));
    const bazaar = await publish(await draft({ topic: 'subscriptions', store: 'bazaar', texts: { en: EN('Cancel in Cafe Bazaar') } }));
    await draft({ topic: 'safety', texts: { en: EN('A draft nobody sees') } });

    const fa = await page('bazaar', 'fa');
    expect(fa.statusCode, fa.body).toBe(200);
    expect(statements(fa)).toBe(1);
    const doc = helpDocumentSchema.strict().parse(fa.json());
    expect(doc.topics.map((t) => [t.topic, t.articles.map((x) => x.id)])).toEqual([
      ['account', [Number(both.id), Number(englishOnly.id)]],
      ['subscriptions', [Number(bazaar.id)]],
      ['privacy', [Number(persianOnly.id)]],
    ]);
    expect(doc.topics[0]?.articles[0]).toEqual({ id: Number(both.id), question: 'تغییر شماره', answer: 'از تنظیمات.' });
    expect(doc.topics[0]?.articles[1]).toEqual({ id: Number(englishOnly.id), question: 'Pause my account', answer: 'Pause my account: the answer.\nA second line.' });

    // English: the Persian-only article has no fallback; the play build sees its own subscriptions article.
    const en = helpDocumentSchema.parse((await page('play', 'en')).json());
    expect(en.topics.map((t) => [t.topic, t.articles.map((x) => x.id)])).toEqual([
      ['account', [Number(both.id), Number(englishOnly.id)]],
      ['subscriptions', [Number(play.id)]],
    ]);
    expect(en.topics[0]?.articles[0]?.question).toBe('Change my number');
    // Turkish falls back to English per article.
    const tr = helpDocumentSchema.parse((await page('play', 'tr')).json());
    expect(tr.topics[0]?.articles[0]?.question).toBe('Change my number');

    // Cached: no statement, the same body; a matching ETag answers 304.
    const cached = await page('bazaar', 'fa');
    expect(statements(cached)).toBe(0);
    expect(cached.body).toBe(fa.body);
    const etag = String(fa.headers.etag);
    expect(etag).toBe(`"${doc.v}"`);
    const revalidated = await page('bazaar', 'fa', { 'if-none-match': etag });
    expect(revalidated.statusCode).toBe(304);
    expect(statements(revalidated)).toBe(0);
    expect(revalidated.headers.etag).toBe(etag);
    expect(revalidated.body).toBe('');
    expect(await h.redis.ttl(h.app.keys.helpDocument(doc.v, 'bazaar', 'fa'))).toBeGreaterThan(7 * 86_400 - 60);

    // A save moves the version: the old ETag no longer matches, and the next read builds once.
    const changed = await go('PATCH', `/v1/admin/help/${englishOnly.id}`, { baseRev: englishOnly.rev, texts: { en: EN('Pause or hide my account') } });
    expect(changed.statusCode, changed.body).toBe(200);
    const after = await page('bazaar', 'fa', { 'if-none-match': etag });
    expect(after.statusCode).toBe(200);
    expect(statements(after)).toBe(1);
    expect(after.headers.etag).not.toBe(etag);
    expect(helpDocumentSchema.parse(after.json()).topics[0]?.articles[1]?.question).toBe('Pause or hide my account');
    expect(statements(await page('bazaar', 'fa'))).toBe(0);

    // Taken back: gone from the page.
    const current = articleOf(await go('GET', `/v1/admin/help/${persianOnly.id}`)).article;
    expect((await go('POST', `/v1/admin/help/${persianOnly.id}/unpublish`, { baseRev: current.rev })).statusCode).toBe(200);
    expect(helpDocumentSchema.parse((await page('bazaar', 'fa')).json()).topics.map((t) => t.topic)).toEqual(['account', 'subscriptions']);
  });

  it('orders a topic as a whole, and refuses an order that is not the whole topic', async () => {
    await db.sql.query(`DELETE FROM help_articles`);
    const one = await publish(await draft({ topic: 'matching', texts: { en: EN('One') } }));
    const two = await draft({ topic: 'matching', texts: { en: EN('Two') } });
    const three = await publish(await draft({ topic: 'matching', texts: { en: EN('Three') } }));
    expect([one.position, two.position, three.position]).toEqual([1, 2, 3]);

    const res = await go('POST', '/v1/admin/help/order', { topic: 'matching', ids: [three.id, one.id, two.id] });
    expect(res.statusCode, res.body).toBe(200);
    expect(statements(res)).toBe(2);
    const ordered = adminHelpOrderResultSchema.parse(res.json());
    expect(ordered.sideEffects).toBe('done');
    expect(ordered.items.map((i) => [i.id, i.position])).toEqual([
      [three.id, 1],
      [one.id, 2],
      [two.id, 3],
    ]);
    expect((await lastAudit(db, { action: 'help.order', targetType: HELP_TARGET }))?.detail).toEqual({
      topic: 'matching',
      before: [one.id, two.id, three.id],
      after: [three.id, one.id, two.id],
      moved: [one.id, two.id, three.id].sort((a, b) => Number(a) - Number(b)),
    });
    const listed = adminHelpListSchema.parse((await go('GET', '/v1/admin/help?topic=matching')).json());
    expect(listed.items.map((i) => i.id)).toEqual([three.id, one.id, two.id]);
    expect(listed.items[0]?.questions).toEqual({ en: 'Three' });
    expect(helpDocumentSchema.parse((await page('play', 'en')).json()).topics[0]?.articles.map((a) => a.id)).toEqual([Number(three.id), Number(one.id)]);

    // The same order again: nothing written, no row.
    const audits = (await auditRows(db, { action: 'help.order' })).length;
    const same = await go('POST', '/v1/admin/help/order', { topic: 'matching', ids: [three.id, one.id, two.id] });
    expect(same.statusCode).toBe(200);
    expect(statements(same)).toBe(1);
    expect((await auditRows(db, { action: 'help.order' })).length).toBe(audits);

    for (const ids of [[three.id, one.id], [three.id, one.id, two.id, '424242'], [three.id, one.id, '99999999999']]) {
      const refused = await go('POST', '/v1/admin/help/order', { topic: 'matching', ids });
      expect(refused.statusCode).toBe(409);
      expect(reason(refused)).toBe('stale');
    }
    expect((await go('POST', '/v1/admin/help/order', { topic: 'matching', ids: [one.id, one.id, two.id] })).statusCode).toBe(400);
    // A new topic puts an article at that topic's end.
    const movedRes = await go('PATCH', `/v1/admin/help/${two.id}`, { baseRev: two.rev, topic: 'account' });
    expect(articleOf(movedRes).article).toMatchObject({ topic: 'account', position: 1 });
  });

  it('deletes a draft only', async () => {
    const live = await publish(await draft({ topic: 'chat_calls', texts: { en: EN('Calls') } }));
    const refused = await go('DELETE', `/v1/admin/help/${live.id}`);
    expect(refused.statusCode).toBe(409);
    expect(reason(refused)).toBe('stale');
    const gone = await draft({ topic: 'chat_calls', texts: { en: EN('Going') } });
    const res = await go('DELETE', `/v1/admin/help/${gone.id}`);
    expect(res.statusCode, res.body).toBe(204);
    expect(statements(res)).toBe(2);
    expect((await go('GET', `/v1/admin/help/${gone.id}`)).statusCode).toBe(404);
    expect((await go('DELETE', `/v1/admin/help/${gone.id}`)).statusCode).toBe(404);
    expect((await lastAudit(db, { action: 'help.delete', targetType: HELP_TARGET, targetId: gone.id }))?.detail).toMatchObject({
      before: { topic: 'chat_calls', store: null, texts: { en: EN('Going') } },
    });
  });

  it('publishes at most 300 at once', async () => {
    const { n } = await row<{ n: number }>(db, `SELECT count(*)::integer AS n FROM help_articles WHERE status = 2`);
    await db.sql.query(
      `INSERT INTO help_articles (topic, position, status, texts) SELECT 3, 100 + g, 2, '{"en": {"question": "Q", "answer": "A"}}' FROM generate_series(1, $1::integer) g`,
      [300 - n],
    );
    const a = await draft({ topic: 'sign_in', texts: { en: EN('One too many') } });
    const res = await go('POST', `/v1/admin/help/${a.id}/publish`, { baseRev: a.rev });
    expect(res.statusCode).toBe(409);
    expect(reason(res)).toBe('too_many');
    expect(articleOf(await go('GET', `/v1/admin/help/${a.id}`)).article).toMatchObject({ status: 'draft', rev: a.rev });
    const list = adminHelpListSchema.parse((await go('GET', '/v1/admin/help?status=published')).json());
    expect(list.published).toBe(300);
    expect(list.publishedMax).toBe(300);
    await db.sql.query(`DELETE FROM help_articles WHERE position > 100`);
    expect((await go('POST', `/v1/admin/help/${a.id}/publish`, { baseRev: a.rev })).statusCode).toBe(200);
  });

  it('lets content.read list and content.write change; nobody else', async () => {
    const listed = await as(marketing, 'GET', '/v1/admin/help');
    expect(listed.statusCode).toBe(200);
    expect(statements(listed)).toBe(1);
    expect((await as(marketing, 'POST', '/v1/admin/help', { topic: 'account' })).statusCode).toBe(403);
    expect((await as(moderator, 'GET', '/v1/admin/help')).statusCode).toBe(403);
    expect((await as(editor, 'GET', '/v1/admin/help?topic=nope')).statusCode).toBe(400);
  });

  it('limits reads per address', async () => {
    const fresh = await startHarness(db);
    try {
      expect((await call(fresh, '/v1/help?store=appstore&locale=en')).statusCode).toBe(400);
      let last = 0;
      for (let i = 0; i < 61; i += 1) last = (await call(fresh, '/v1/help?store=play&locale=en')).statusCode;
      expect(last).toBe(429);
    } finally {
      await fresh.close();
    }
  });
});
