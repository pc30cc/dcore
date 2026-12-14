import {
  adminUserChangeSchema,
  adminUserDetailSchema,
  configSchema,
  meSchema,
  openedProfileCardSchema,
  ownProfileSchema,
  problemSchemaFor,
  type FieldIssue,
} from '@app/shared';
import { profileCards } from '@app/db';
import { loadCards, readCards, readVersion } from '@app/shared/server';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, json, migratedDatabase, row, seedUser, setAppConfig, statements, type SeededUser, type TestDatabase } from './accountSupport.js';
import { admin, adminAs, auditRows, startAdminHarness, type AdminHarness } from './adminSupport.js';
import { reloadConfig, seedMatch } from './moderationSupport.js';
import { hasInfrastructure } from './support.js';

/**
 * The profile links end to end on PostgreSQL and Valkey: the edit (reduced
 * forms, removal, a link left out, refusals at their pointer, a link turned
 * off), the own view, the opened profile (only within an active
 * conversation, only the links turned on, one statement), the lists that
 * never carry them, the configuration document, and the panel's clear
 * (permission, reason, audit row without the values, kind-7 record).
 */

const TRACK = 'track:4uLU6hMCjMI75M1A2tKUQC';
const TRACK_URL = 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC';
const ADMIN_IP = '93.184.216.34';
const BOTH_ON = { instagram: true, spotify: true };

describe.skipIf(!hasInfrastructure)('profile links', () => {
  let db: TestDatabase;
  let h: AdminHarness;
  const tokens = new Map<string, string>();

  beforeAll(async () => {
    db = await migratedDatabase();
    h = await startAdminHarness(db);
    for (const role of ['superadmin', 'admin', 'moderator', 'support']) tokens.set(role, (await adminAs(h, role)).accessToken);
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    await db?.drop();
  });

  async function person(name = 'Sara'): Promise<SeededUser> {
    return seedUser(h, { name });
  }

  function patch(user: SeededUser, body: unknown): Promise<LightMyRequestResponse> {
    return call(h, '/v1/me/profile', { method: 'PATCH', token: user.token, body });
  }

  async function stored(user: SeededUser): Promise<{ instagram: string | null; spotify: string | null }> {
    return row(db, `SELECT instagram, spotify FROM profiles WHERE user_id = $1`, [user.id]);
  }

  function pointerOf(response: LightMyRequestResponse): string | undefined {
    const problem = problemSchemaFor('field_invalid').parse(response.json()) as { errors?: FieldIssue[] };
    return problem.errors?.[0]?.pointer;
  }

  async function withLinks(on: { instagram: boolean; spotify: boolean }, run: () => Promise<void>): Promise<void> {
    await setAppConfig(h, 'profile.links', on);
    try {
      await run();
    } finally {
      await setAppConfig(h, 'profile.links', BOTH_ON);
    }
  }

  describe('the edit', () => {
    it('stores the reduced forms and answers them in the own profile, outside the completeness', async () => {
      const sara = await person();
      const completeness = ownProfileSchema.parse(json(await patch(sara, { about: 'Hiking on Fridays' }))).completeness;
      const res = await patch(sara, {
        links: { instagram: '  https://www.instagram.com/Sara.K_92/?hl=en ', spotify: 'https://open.spotify.com/intl-de/track/4uLU6hMCjMI75M1A2tKUQC?si=abc' },
      });
      expect(res.statusCode, res.body).toBe(200);
      const own = ownProfileSchema.parse(res.json());
      expect(own.links).toEqual({ instagram: 'sara.k_92', spotify: TRACK });
      expect(own.completeness).toBe(completeness);
      expect(await stored(sara)).toEqual({ instagram: 'sara.k_92', spotify: TRACK });
      // The other accepted forms of each.
      for (const [input, handle] of [
        ['@Sara.K_92', 'sara.k_92'],
        ['instagram.com/someone', 'someone'],
        ['http://m.instagram.com/other.one#x', 'other.one'],
      ] as const) {
        const again = await patch(sara, { links: { instagram: input } });
        expect(again.statusCode, input).toBe(200);
        expect(json(again)['links']).toMatchObject({ instagram: handle });
      }
      expect(json(await patch(sara, { links: { spotify: 'spotify:user:Sara.K-92' } }))['links']).toMatchObject({ spotify: 'user:Sara.K-92' });
    });

    it('removes one with null, leaves one left out, and drops `links` when none is left', async () => {
      const sara = await person();
      await patch(sara, { links: { instagram: 'sara.k_92', spotify: TRACK_URL } });
      const version = (await row<{ version: number }>(db, `SELECT version FROM profiles WHERE user_id = $1`, [sara.id])).version;

      // Another edit and an empty object leave both.
      expect(json(await patch(sara, { about: 'Hiking on Fridays' }))['links']).toEqual({ instagram: 'sara.k_92', spotify: TRACK });
      expect(json(await patch(sara, { links: {} }))['links']).toEqual({ instagram: 'sara.k_92', spotify: TRACK });

      const one = await patch(sara, { links: { instagram: null } });
      expect(one.statusCode).toBe(200);
      expect(json(one)['links']).toEqual({ spotify: TRACK });
      expect(await stored(sara)).toEqual({ instagram: null, spotify: TRACK });

      const none = await patch(sara, { links: { spotify: null } });
      expect(none.statusCode).toBe(200);
      expect(json(none)).not.toHaveProperty('links');
      expect(await stored(sara)).toEqual({ instagram: null, spotify: null });
      // Not part of the card: its version moved only with the text edit.
      expect((await row<{ version: number }>(db, `SELECT version FROM profiles WHERE user_id = $1`, [sara.id])).version).toBe(version + 1);
    });

    it('refuses what is not a link at its pointer, and leaves both as they were', async () => {
      const sara = await person();
      await patch(sara, { links: { instagram: 'sara.k_92', spotify: TRACK_URL } });
      for (const instagram of ['https://instagram.com/p/C4abc/', 'sara..k', 'https://twitter.com/sara', 'x'.repeat(301), '', '   ']) {
        const res = await patch(sara, { links: { instagram, spotify: null } });
        expect(res.statusCode, instagram).toBe(422);
        expect(pointerOf(res)).toBe('/links/instagram');
      }
      for (const spotify of ['https://open.spotify.com/episode/4uLU6hMCjMI75M1A2tKUQC', 'https://spotify.link/abc', 'track:short', 'Love songs']) {
        const res = await patch(sara, { links: { spotify } });
        expect(res.statusCode, spotify).toBe(422);
        expect(pointerOf(res)).toBe('/links/spotify');
      }
      expect(await stored(sara)).toEqual({ instagram: 'sara.k_92', spotify: TRACK });
      // A wrong type is refused like the rest of the body; an unknown key is treated like one at the top.
      expect((await patch(sara, { links: { instagram: 7 } })).statusCode).toBe(400);
      expect((await patch(sara, { links: { facebook: 'sara' } })).statusCode).toBe((await patch(sara, { somethingElse: 'sara' })).statusCode);
    });

    it('needs the name first, as the other profile parts do', async () => {
      const blank = await seedUser(h, {});
      const res = await patch(blank, { links: { instagram: 'sara' } });
      expect(res.statusCode).toBe(422);
      expect(pointerOf(res)).toBe('/displayName');
    });

    it('refuses a banned term of the highest severity in the part a person chooses', async () => {
      await db.sql.query(`INSERT INTO banned_terms (match_kind, severity, scope, term) VALUES (1, 3, 2, 'badterm')`);
      await reloadConfig(h);
      const sara = await person();
      for (const links of [{ instagram: 'the.badterm_1' }, { spotify: 'https://open.spotify.com/user/badterm99' }]) {
        const res = await patch(sara, { links });
        expect(res.statusCode, JSON.stringify(links)).toBe(422);
        expect(problemSchemaFor('text_refused').parse(res.json()).code).toBe('text_refused');
      }
      expect(await stored(sara)).toEqual({ instagram: null, spotify: null });
    });

    it('refuses a link turned off, still removes it, and hides a stored one without deleting it', async () => {
      const sara = await person();
      await patch(sara, { links: { instagram: 'sara.k_92', spotify: TRACK_URL } });
      await withLinks({ instagram: false, spotify: true }, async () => {
        const refused = await patch(sara, { links: { instagram: 'other' } });
        expect(refused.statusCode).toBe(422);
        expect(pointerOf(refused)).toBe('/links/instagram');
        const me = meSchema.parse((await call(h, '/v1/me', { token: sara.token })).json());
        expect(me.profile?.links).toEqual({ spotify: TRACK });
        expect(await stored(sara)).toEqual({ instagram: 'sara.k_92', spotify: TRACK });
        const removed = await patch(sara, { links: { instagram: null } });
        expect(removed.statusCode).toBe(200);
        expect(await stored(sara)).toEqual({ instagram: null, spotify: TRACK });
      });
      await withLinks({ instagram: false, spotify: false }, async () => {
        const me = meSchema.parse((await call(h, '/v1/me', { token: sara.token })).json());
        expect(me.profile).not.toHaveProperty('links');
      });
    });
  });

  describe('the own view', () => {
    it('carries only the links set, and none for a profile without them', async () => {
      const sara = await person();
      const bare = meSchema.parse((await call(h, '/v1/me', { token: sara.token })).json());
      expect(bare.profile).not.toHaveProperty('links');
      await patch(sara, { links: { spotify: TRACK_URL } });
      const res = await call(h, '/v1/me', { token: sara.token });
      expect(res.statusCode).toBe(200);
      expect(meSchema.parse(res.json()).profile?.links).toEqual({ spotify: TRACK });
    });
  });

  describe('an opened profile', () => {
    async function open(viewer: SeededUser, target: SeededUser): Promise<LightMyRequestResponse> {
      // The viewer's own view cached, as on any request after the first: the statement left is the route's.
      expect((await call(h, '/v1/me', { token: viewer.token })).statusCode).toBe(200);
      return call(h, `/v1/profiles/${target.publicUid}`, { token: viewer.token });
    }

    it('carries the links within an active conversation only, in one statement', async () => {
      const [viewer, target, stranger] = [await person('Viewer'), await person('Target'), await person('Stranger')];
      await patch(target, { links: { instagram: 'sara.k_92', spotify: TRACK_URL } });

      const outside = await open(stranger, target);
      expect(outside.statusCode).toBe(200);
      expect(statements(outside)).toBe(1);
      expect(json(outside)).not.toHaveProperty('links');

      const matchId = await seedMatch(h, viewer.id, target.id);
      const inside = await open(viewer, target);
      expect(inside.statusCode).toBe(200);
      expect(statements(inside)).toBe(1);
      expect(openedProfileCardSchema.parse(inside.json())).toMatchObject({ id: target.publicUid, links: { instagram: 'sara.k_92', spotify: TRACK } });

      // A conversation from an accepted request counts the same.
      const requester = await person('Requester');
      const id = h.app.ids.nextId();
      const [lo, hi] = BigInt(requester.id) < BigInt(target.id) ? [requester.id, target.id] : [target.id, requester.id];
      await db.sql.query(`INSERT INTO matches (id, user_lo, user_hi, source) VALUES ($1, $2, $3, 3)`, [id, lo, hi]);
      expect(json(await open(requester, target))['links']).toEqual({ instagram: 'sara.k_92', spotify: TRACK });

      // Only the links turned on.
      await withLinks({ instagram: true, spotify: false }, async () => {
        expect(json(await open(viewer, target))['links']).toEqual({ instagram: 'sara.k_92' });
      });
      await withLinks({ instagram: false, spotify: false }, async () => {
        const off = await open(viewer, target);
        expect(statements(off)).toBe(1);
        expect(json(off)).not.toHaveProperty('links');
      });

      // After an unmatch: not visible at all.
      expect((await call(h, `/v1/conversations/${matchId}`, { method: 'DELETE', token: viewer.token })).statusCode).toBe(204);
      const after = await open(viewer, target);
      expect(after.statusCode).toBe(404);
      expect(after.body).not.toContain('sara.k_92');
    });

    it('carries none for a profile without links, even within a conversation', async () => {
      const [viewer, target] = [await person('Viewer'), await person('Target')];
      await seedMatch(h, viewer.id, target.id);
      const res = await open(viewer, target);
      expect(res.statusCode).toBe(200);
      expect(json(res)).not.toHaveProperty('links');
    });

    it('never puts them in a list or the card cache', async () => {
      const [viewer, target] = [await person('Viewer'), await person('Target')];
      await patch(target, { links: { instagram: 'list.check', spotify: TRACK_URL } });
      await seedMatch(h, viewer.id, target.id);
      expect(json(await open(viewer, target))['links']).toEqual({ instagram: 'list.check', spotify: TRACK });
      // The target opens the viewer too: the viewer's views list holds the target's card.
      expect((await open(target, viewer)).statusCode).toBe(200);

      for (const url of ['/v1/conversations', '/v1/views', '/v1/likes']) {
        const res = await call(h, url, { token: viewer.token });
        expect(res.body, url).not.toContain('list.check');
        expect(res.body, url).not.toContain(TRACK);
        expect(res.body, url).not.toContain('"links"');
      }
      // The card cache as the deck and Explore fill it: built, stored and read back without them.
      const version = (await row<{ version: number }>(db, `SELECT version FROM profiles WHERE user_id = $1`, [target.id])).version;
      const loaded = await loadCards(h.app.cache, h.app.keys, [{ userId: target.id, version }], '0', (ids) => profileCards(h.app.pg, ids));
      expect(loaded.built).toBe(1);
      const [cached] = await readCards(h.app.cache, h.app.keys, [{ userId: target.id, version }], '0');
      expect(cached).toBeTruthy();
      expect(JSON.stringify([loaded.cards.get(target.id), cached])).not.toMatch(/list\.check|track:|instagram|spotify/);
    });
  });

  describe('the configuration document', () => {
    it('says which links are on', async () => {
      const doc = configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=fa')).json());
      expect(doc.profileLinks).toEqual(BOTH_ON);
      await withLinks({ instagram: false, spotify: true }, async () => {
        const off = configSchema.parse((await call(h, '/v1/config?store=play&locale=en')).json());
        expect(off.profileLinks).toEqual({ instagram: false, spotify: true });
      });
    });

    it('serves both on when the setting is missing', async () => {
      await db.sql.query(`DELETE FROM app_config WHERE key = 'profile.links'`);
      try {
        await reloadConfig(h);
        expect(configSchema.parse((await call(h, '/v1/config?store=bazaar&locale=en')).json()).profileLinks).toEqual(BOTH_ON);
      } finally {
        await db.sql.query(`INSERT INTO app_config (key, value) VALUES ('profile.links', '{"instagram": true, "spotify": true}') ON CONFLICT (key) DO NOTHING`);
        await reloadConfig(h);
      }
    });
  });

  describe("the panel's clear", () => {
    function clear(user: SeededUser, body: unknown, role = 'admin'): Promise<LightMyRequestResponse> {
      return admin(h, `/v1/admin/users/${user.publicUid}/links/clear`, body, { token: tokens.get(role)!, ip: ADMIN_IP });
    }

    it('shows the stored links on the user page, whatever the configuration shows', async () => {
      const sara = await person();
      await patch(sara, { links: { instagram: 'sara.k_92' } });
      await withLinks({ instagram: false, spotify: false }, async () => {
        const page = await admin(h, `/v1/admin/users/${sara.publicUid}`, undefined, { token: tokens.get('support')! });
        expect(page.statusCode, page.body).toBe(200);
        expect(adminUserDetailSchema.parse(page.json()).profile?.links).toEqual({ instagram: 'sara.k_92', spotify: null });
      });
    });

    it('clears both with the reason: users.edit only, an audit row without the values, a kind-7 record', async () => {
      const sara = await person();
      await patch(sara, { links: { instagram: 'sara.k_92', spotify: TRACK_URL } });
      const before = await readVersion(h.redis, h.app.keys.meVersion(sara.id));

      expect((await clear(sara, { reason: 'contact_details' }, 'moderator')).statusCode).toBe(403);
      expect((await clear(sara, { reason: 'contact_details' }, 'support')).statusCode).toBe(403);
      expect((await clear(sara, {})).statusCode).toBe(400);
      expect((await clear(sara, { reason: 'because' })).statusCode).toBe(400);
      expect(await stored(sara)).toEqual({ instagram: 'sara.k_92', spotify: TRACK });

      const res = await clear(sara, { reason: 'contact_details' });
      expect(res.statusCode, res.body).toBe(200);
      expect(statements(res)).toBe(2);
      const body = adminUserChangeSchema.parse(res.json());
      expect(body.user.profile?.links).toEqual({ instagram: null, spotify: null });
      expect(body.sideEffects).toBe('done');
      expect(await stored(sara)).toEqual({ instagram: null, spotify: null });

      expect(await row(db, `SELECT kind, reason_code, note FROM moderation_actions WHERE user_id = $1`, [sara.id])).toEqual({ kind: 7, reason_code: 1, note: 'profile_links' });
      const audit = await auditRows(db, { action: 'profile.links_clear', targetId: sara.id });
      expect(audit).toHaveLength(1);
      expect(audit[0]!.detail).toMatchObject({ before: { instagram: true, spotify: true }, reason: 'contact_details' });
      expect(JSON.stringify(audit[0]!.detail)).not.toMatch(/sara\.k_92|4uLU6hMCjMI75M1A2tKUQC/);

      // The person's own view is read again.
      expect(await readVersion(h.redis, h.app.keys.meVersion(sara.id))).not.toBe(before);
      expect(meSchema.parse((await call(h, '/v1/me', { token: sara.token })).json()).profile).not.toHaveProperty('links');

      // Nothing left: unchanged, no second row or record.
      const again = await clear(sara, { reason: 'contact_details' }, 'superadmin');
      expect(again.statusCode).toBe(200);
      expect(await auditRows(db, { action: 'profile.links_clear', targetId: sara.id })).toHaveLength(1);
      expect((await row<{ n: number }>(db, `SELECT count(*)::integer AS n FROM moderation_actions WHERE user_id = $1`, [sara.id])).n).toBe(1);

      // The owner may too; `before` names only what was set.
      await patch(sara, { links: { spotify: TRACK_URL } });
      expect((await clear(sara, { reason: 'offensive' }, 'superadmin')).statusCode).toBe(200);
      expect((await auditRows(db, { action: 'profile.links_clear', targetId: sara.id })).at(-1)?.detail).toMatchObject({
        before: { instagram: false, spotify: true },
        reason: 'offensive',
      });

      expect((await clear({ ...sara, publicUid: h.app.publicIds.user.encode(h.app.ids.nextId()) }, { reason: 'other' })).statusCode).toBe(404);
    });
  });
});
