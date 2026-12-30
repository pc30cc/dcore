import { adminTermStarterResultSchema, bannedTermMatch, bannedTermScope, bannedTermSeverity, STARTER_TERMS, type AdminTermStarterResult, type StarterTerm } from '@app/shared';
import type { FastifyReply, FastifyRequest, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BannedTerms, checkTerm } from '../src/services/bannedTerms.js';
import { MemoryJobProducer } from '../src/services/jobs.js';
import { migratedDatabase, rows, statements, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, startAdminHarness, type AdminHarness, type AdminSession } from './adminSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * `POST /v1/admin/terms/starter`: the starter terms the table does not hold
 * (by term, match and language) added active in one transaction, with one
 * audit row of counts and the terms announced; a press that adds nothing
 * writes and announces nothing; a term already there is kept as it is. The
 * terms' write permission and the second factor. Every starter term passes
 * the rule a term typed in by hand passes, and the matcher reads the list as
 * meant: each term in a sentence of its language, and none of a set of
 * everyday texts.
 */

const NONE_TARGET = 0;

const severityIn = (entry: StarterTerm, place: keyof StarterTerm['places']) => {
  const severity = entry.places[place];
  return severity === undefined ? 0 : bannedTermSeverity.code(severity);
};

/** A word's rows in the table: one per severity, with the bits of its places, the mildest first. */
const STARTER_ROWS = STARTER_TERMS.flatMap((entry) =>
  bannedTermSeverity.codes
    .map((severity) => ({
      matchKind: bannedTermMatch.code(entry.match),
      severity,
      scope: bannedTermScope.names.filter((name) => severityIn(entry, name) === severity).reduce((sum, name) => sum + bannedTermScope.code(name), 0),
      locale: entry.locale,
      term: entry.term,
    }))
    .filter((r) => r.scope !== 0),
).map((r, i) => ({ id: i + 1, ...r }));

describe('the starter terms against the matcher', () => {
  const terms = new BannedTerms(STARTER_ROWS);

  it('passes the rule of a term typed in by hand, every one', () => {
    for (const entry of STARTER_TERMS) {
      const result = checkTerm(entry.term, entry.match);
      expect(result.ok, entry.term).toBe(true);
    }
  });

  it('finds each term in a sentence of its language, at its severity in each place', () => {
    for (const entry of STARTER_TERMS) {
      const text = `well, ${entry.term} again!`;
      for (const place of bannedTermScope.names) expect(terms.severity(text, place, entry.locale), `${entry.locale} ${entry.term} ${place}`).toBe(severityIn(entry, place));
    }
  });

  it('leaves everyday texts alone', () => {
    const everyday: [locale: string, text: string][] = [
      ['en', 'I loved the trail, see you at the cafe at six'],
      ['en', 'Idiotic weather today, but the losers of the quiz bought the coffee'],
      ['en', 'I grew up near Scunthorpe and studied finance'],
      ['en', 'Saving money for a trip to Japan; my investment is in books'],
      ['en', 'Escorting my grandmother to the theatre tonight'],
      ['tr', 'Hafta sonu yürüyüşe gidelim mi?'],
      ['tr', 'Defolu bir ürün aldım, iade ettim'],
      ['tr', 'Amasya yolunda bir kahve içelim'],
      ['tr', 'Yatırım bankacılığında çalışıyorum'],
      ['fa', 'سلام، از آشنایی با شما خوشحالم'],
      ['fa', 'شرط می بندم که قهوه دوست داری'],
      ['fa', 'درآمد ماهانه ام را خرج سفر می کنم'],
      ['fa', 'سگ دارم و پدرم عاشقش است'],
    ];
    for (const [locale, text] of everyday) expect(terms.severity(text, 'messages', locale), `${locale}: ${text}`).toBe(0);
  });
});

describe.skipIf(!hasInfrastructure)('admin: the starter terms', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  let moderator: AdminSession;

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db, {}, { jobs: new MemoryJobProducer() });
    moderator = await adminAs(h, 'moderator');
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  beforeEach(async () => {
    await db.sql.query('DELETE FROM banned_terms');
  });

  const press = (session: AdminSession = moderator): Promise<LightMyRequestResponse> => admin(h, '/v1/admin/terms/starter', {}, { token: session.accessToken, method: 'POST' });
  const pressed = async (): Promise<{ res: LightMyRequestResponse; result: AdminTermStarterResult }> => {
    const res = await press();
    expect(res.statusCode, res.body).toBe(200);
    return { res, result: adminTermStarterResultSchema.parse(res.json()) };
  };
  const version = async () => Number((await h.redis.get(`${h.prefix}cfg:v`)) ?? '0');
  const stored = () =>
    rows<{ term: string; match_kind: number; severity: number; scope: number; locale: string | null; is_active: boolean }>(
      db,
      'SELECT term, match_kind, severity, scope, locale, is_active FROM banned_terms ORDER BY id',
    );
  /** The process loads the announced terms in the background: wait for it. */
  async function loaded(check: () => boolean): Promise<void> {
    for (let i = 0; i < 300; i += 1) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('the terms did not reload');
  }

  it('adds every term to an empty table in one transaction, audits the counts and announces them', async () => {
    const before = await version();
    const { res, result } = await pressed();
    // The lock, the rows and the audit row, however many words there are.
    expect(statements(res)).toBeLessThanOrEqual(3);
    expect(result.sideEffects).toBe('done');
    expect(result.skipped).toBe(0);
    expect(result.terms.map((t) => [t.term, t.match, t.places, t.locale, t.active])).toEqual(STARTER_TERMS.map((e) => [e.term, e.match, e.places, e.locale, true]));
    for (const term of result.terms) expect(term.createdBy).toMatchObject({ id: String(moderator.account.id) });
    expect((await stored()).map((r) => [r.term, r.match_kind, r.severity, r.scope, r.locale, r.is_active])).toEqual(
      STARTER_ROWS.map((r) => [r.term, r.matchKind, r.severity, r.scope, r.locale, true]),
    );

    // One audit row, counts only: no term in it.
    const audit = await auditRows(db, { action: 'safety.terms_starter_load' });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ target_type: NONE_TARGET, target_id: null, admin_id: moderator.account.id });
    expect(audit[0]!.detail).toEqual({ added: STARTER_TERMS.length, skipped: 0 });

    // Announced: this process (and every other) reads the new terms.
    expect(await version()).toBeGreaterThan(before);
    await loaded(() => (h.app.cfg.peek()?.bannedTerms.severity('you idiot', 'messages', 'en') ?? 0) === 1);
    expect(h.app.cfg.peek()?.bannedTerms.severity('a guaranteed profit for you', 'about', 'en')).toBe(2);
  });

  it('adds nothing on a second press: no row, no audit row, no announcement', async () => {
    await pressed();
    const rowsBefore = await stored();
    const audits = (await auditRows(db, { action: 'safety.terms_starter_load' })).length;
    const announced = await version();
    const { result } = await pressed();
    expect(result).toEqual({ terms: [], skipped: STARTER_TERMS.length, sideEffects: 'done' });
    expect(await stored()).toEqual(rowsBefore);
    expect(await auditRows(db, { action: 'safety.terms_starter_load' })).toHaveLength(audits);
    expect(await version()).toBe(announced);
  });

  it('keeps a term already there as it is, whatever its places, and adds only the missing ones', async () => {
    const [first, second] = STARTER_ROWS;
    // The same term, match and language, changed by hand: refused, elsewhere and off. The same text in another language is another term.
    await db.sql.query(`INSERT INTO banned_terms (term, match_kind, severity, scope, locale, is_active) VALUES ($1, $2, 3, 2, $3, false), ($4, $5, 3, 2, 'tr', true)`, [
      first!.term,
      first!.matchKind,
      first!.locale,
      second!.term,
      second!.matchKind,
    ]);
    const audits = (await auditRows(db, { action: 'safety.terms_starter_load' })).length;
    const { result } = await pressed();
    expect(result.skipped).toBe(1);
    expect(result.terms).toHaveLength(STARTER_TERMS.length - 1);
    expect(result.terms.map((t) => t.term)).not.toContain(first!.term);
    expect(result.terms.map((t) => t.term)).toContain(second!.term);
    const kept = (await stored()).filter((r) => r.term === first!.term);
    expect(kept).toEqual([{ term: first!.term, match_kind: first!.matchKind, severity: 3, scope: 2, locale: first!.locale, is_active: false }]);
    expect((await stored()).filter((r) => r.term === second!.term).map((r) => r.locale).sort()).toEqual([second!.locale, 'tr'].sort());
    const audit = await auditRows(db, { action: 'safety.terms_starter_load' });
    expect(audit).toHaveLength(audits + 1);
    expect(audit.at(-1)!.detail).toEqual({ added: STARTER_TERMS.length - 1, skipped: 1 });
  });

  it('needs the terms’ write permission and a session opened with the second factor', async () => {
    for (const role of ['support', 'analyst']) {
      const res = await press(await adminAs(h, role));
      expect(res.statusCode, role).toBe(403);
    }
    expect(await stored()).toEqual([]);
    expect(h.app.routesRequiringMfa()).toContain('POST /v1/admin/terms/starter');
    const request = { principal: { kind: 'admin', subject: String(moderator.account.id), sessionId: moderator.sessionId, roles: ['moderator'], mfa: false } } as unknown as FastifyRequest;
    await expect(h.app.requireMfa(request, {} as FastifyReply)).rejects.toMatchObject({ code: 'forbidden', init: { extensions: { reason: 'mfa_required' } } });
    const { token } = await h.app.tokens.issue({ kind: 'admin', subject: String(moderator.account.id), sessionId: moderator.sessionId, roles: ['moderator'], mfa: false, ttlSeconds: 60 });
    // A token without the second factor is refused by the session check (401) before requireMfa runs, so this
    // shows only that such a token writes nothing; the second factor itself is the requireMfa call above.
    const without = await admin(h, '/v1/admin/terms/starter', {}, { token, method: 'POST' });
    expect(without.statusCode).toBe(401);
    expect(await stored()).toEqual([]);
    expect((await admin(h, '/v1/admin/terms/starter', {}, { method: 'POST' })).statusCode).toBe(401);
    // The admin role holds the terms' write permission too.
    expect((await press(await adminAs(h, 'admin'))).statusCode).toBe(200);
  });
});
