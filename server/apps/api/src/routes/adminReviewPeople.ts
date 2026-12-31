import { createHash } from 'node:crypto';
import { reviewPeople, reviewPeopleCards, type ReviewPersonRow } from '@app/db';
import {
  adminConflictReasons,
  adminReviewDecideRequestSchema,
  adminReviewDecideSchema,
  adminReviewPeopleQuerySchema,
  adminReviewPeopleSchema,
  gender,
  photoStatus,
  profileReviewState,
  publicUidSchema,
  textRejectReason,
  textState,
  verificationPrompt,
  wireTime,
  type AdminConflictReason,
  type AdminReviewDecision,
  type AdminReviewItem,
  type AdminReviewPart,
  type AdminReviewPartKind,
  type AdminReviewPerson,
  type AdminReviewResult,
} from '@app/shared';
import { photoVariantUrl } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { badCursor, exactTimeKeySchema, pageOf, readCursorKey } from '../admin/cursors.js';
import { takeAdminLimit } from '../admin/limits.js';
import { fieldInvalid } from '../admin/problems.js';
import { adminRefOf, noSuchUser, personLocale, photoUrls, readUserParam, textItemOf, userRefOf } from '../admin/refs.js';
import { HttpProblem } from '../lib/problem.js';
import type { ConfigSnapshot } from '../services/cfg.js';
import { decideFaceCheck, faceReasonRefused } from './adminFaceChecks.js';
import { decidePhoto, modFlagNames, photoReasonRefused } from './adminPhotos.js';
import { decideProfile } from './adminProfileReviews.js';
import { caughtOf, decideTexts } from './adminTexts.js';
import { decideVideo, videoReasonRefused, videoUrlsOf } from './adminVideos.js';

/**
 * Judging a person once: their waiting photos, clip, face check, words and
 * new profile on one card, in place of five queues.
 *
 *   GET  /v1/admin/moderation/people               moderation.read     who waits, the longest waiting first
 *   POST /v1/admin/moderation/people/{id}/decide   moderation.decide   { parts: [{ kind, id, decision, reason? }] }
 *
 * A decision on a part is the queue's own: the same statement, audit row and
 * word to the person, each part in a transaction of its own. The words go
 * first (a decided photo moves the profile version they are held to) and the
 * new profile last (whoever is let in comes in with their photos decided).
 * Deciding a face check needs `users.verify`, as in its queue.
 *
 * Only what waits is judged here: a part somebody decided meanwhile, even
 * the same way, or that the person changed, answers `stale`, writes nothing
 * and holds up nothing else. Two requests about one person at the same moment
 * (an admin who leaves sends every press at once) take nothing from each
 * other: words whose version a photo moved are still the words that were
 * read. What can be refused is refused before the first write: a reason an
 * admin does not give (422), a face check without the right to (403), an
 * account that is deleted (404).
 */

const userParams = z.object({ id: publicUidSchema });
/** The place of the last person shown: since when they wait, and their public id, never the raw one. */
const cursorSchema = z.object({ at: exactTimeKeySchema, u: publicUidSchema, n: z.literal(1).optional() });

/** The rows read of one queue at most; more than this many waiting is a list nobody gets to the end of. */
const QUEUE_CAP = 5_000;
/** People one admin may judge within an hour: more than anybody does, less than a script would. */
export const REVIEW_PEOPLE_PER_HOUR = 1_500;

// ─── The card ─────────────────────────────────────────────────────────────

const persianYears = new Intl.DateTimeFormat('en-u-ca-persian-nu-latn', { timeZone: 'UTC', year: 'numeric' });

/** The year of a birth date in both calendars; the day stays here. */
function birthYearOf(birthDate: string | null): AdminReviewPerson['birthYear'] {
  if (birthDate === null) return null;
  const noon = Date.parse(`${birthDate}T12:00:00Z`);
  const persian = Number(persianYears.formatToParts(noon).find((part) => part.type === 'year')?.value);
  return { persian, gregorian: Number(birthDate.slice(0, 4)) };
}

function cityOf(app: FastifyInstance, cityId: number | null): AdminReviewPerson['city'] {
  const city = cityId === null ? undefined : app.cities.get(cityId);
  if (!city) return null;
  const en = city.en || city.name;
  return { ...(city.fa ? { fa: city.fa } : {}), ...(en ? { en } : {}), ...(city.tr ? { tr: city.tr } : {}) };
}

function personOf(app: FastifyInstance, row: ReviewPersonRow): AdminReviewPerson {
  return {
    ...userRefOf(app, row.user),
    age: row.user.age,
    gender: row.user.gender === null ? null : (gender.nameOrUndefined(row.user.gender) ?? null),
    country: row.user.country,
    verified: row.user.verified,
    birthYear: birthYearOf(row.birthDate),
    city: cityOf(app, row.cityId),
    joinedAt: wireTime(row.joinedAtMs),
    locale: personLocale(row.locale),
  };
}

/** Whether a person's words wait: the about or the job (one state for both), an answer, the opening question. */
function wordsWait(row: ReviewPersonRow): { profile: boolean; opener: boolean } | null {
  const texts = row.texts;
  if (!texts) return null;
  const checking = textState.code('checking');
  const profile = (texts.textState === checking && (texts.about !== null || texts.job !== null)) || texts.prompts.some((prompt) => prompt.status === checking);
  const opener = texts.opener?.status === checking;
  return profile || opener ? { profile, opener } : null;
}

/**
 * The id of a person's words: another edit or another decision gives another
 * one. (The profile's version would not do: a decision on a photo moves it.)
 */
function wordsId(row: ReviewPersonRow): string {
  const texts = row.texts;
  const seen = [
    texts?.about,
    texts?.job,
    texts?.textState,
    texts?.prompts.map((prompt) => [prompt.position, prompt.promptId, prompt.answer, prompt.audioId ?? null, prompt.status]),
    texts?.opener ? [texts.opener.text, texts.opener.status] : null,
  ];
  const digest = createHash('sha256').update(JSON.stringify(seen)).digest().readBigUInt64BE(0) >> 1n;
  return String(digest === 0n ? 1n : digest);
}

/** What waits of a person, as the card shows it: the photos by position, then the clip, the face check, the words, the new profile. */
function partsOf(app: FastifyInstance, cfg: ConfigSnapshot, row: ReviewPersonRow): AdminReviewPart[] {
  const parts: AdminReviewPart[] = row.photos
    .filter((photo) => photo.status === photoStatus.code('review'))
    .map((photo) => ({
      kind: 'photo',
      id: photo.id,
      position: photo.position,
      modFlags: modFlagNames(photo.modFlags),
      hasFace: photo.hasFace,
      width: photo.width,
      height: photo.height,
      at: wireTime(photo.uploadedAtMs),
      ...photoUrls(app, photo.id, photo.blobVer),
    }));
  if (row.video) {
    const { id, modFlags, durationMs, width, height, uploadedAtMs } = row.video;
    parts.push({ kind: 'video', id, modFlags: modFlagNames(modFlags), durationMs, width, height, at: wireTime(uploadedAtMs), ...videoUrlsOf(app, row.user.id, id) });
  }
  if (row.face) {
    const { id, prompts, durationMs, sentAtMs, expiresAtMs } = row.face;
    parts.push({ kind: 'face', id, prompts: prompts.map((code) => verificationPrompt.name(code)), durationMs, at: wireTime(sentAtMs), expiresAt: wireTime(expiresAtMs) });
  }
  const waits = wordsWait(row);
  if (row.texts && waits) {
    const { about, job, textRejectReason: rejected, prompts, opener } = textItemOf(app, cfg, row.texts);
    const caught = caughtOf(cfg, row.texts);
    const since = [waits.profile ? row.profileAtMs : null, waits.opener ? row.openerAtMs : null].filter((at) => at !== null);
    parts.push({
      kind: 'text',
      id: wordsId(row),
      at: wireTime(Math.min(...since)),
      about,
      job,
      ...(rejected ? { textRejectReason: rejected } : {}),
      prompts,
      ...(opener ? { opener } : {}),
      ...(caught ? { caught } : {}),
    });
  }
  if (row.review) {
    const { submittedAtMs, rounds, decision } = row.review;
    parts.push({
      kind: 'profile',
      // One sending of the profile is one part: sent again after changes, it is another.
      id: String(submittedAtMs),
      at: wireTime(submittedAtMs),
      rounds,
      decision: decision
        ? {
            kind: decision.kind === profileReviewState.code('rejected') ? 'rejected' : 'needs_changes',
            reasonText: decision.reasonText,
            decidedAt: wireTime(decision.decidedAtMs),
            decidedBy: adminRefOf(decision.decidedBy),
          }
        : null,
    });
  }
  return parts;
}

function itemOf(app: FastifyInstance, cfg: ConfigSnapshot, row: ReviewPersonRow): AdminReviewItem | null {
  const parts = partsOf(app, cfg, row);
  if (parts.length === 0) return null;
  return {
    user: personOf(app, row),
    waitingSince: parts.map((part) => part.at).sort()[0]!,
    parts,
    photos: row.photos
      .filter((photo) => photo.status === photoStatus.code('approved'))
      .map((photo) => {
        const url = app.media ? photoVariantUrl(app.media, photo.id, photo.blobVer, 1080) : undefined;
        const { thumbUrl } = photoUrls(app, photo.id, photo.blobVer);
        return { id: photo.id, position: photo.position, ...(url ? { url } : {}), ...(thumbUrl ? { thumbUrl } : {}) };
      }),
  };
}

// ─── Deciding ─────────────────────────────────────────────────────────────

/** The statements one decision of a kind may send: the queue's own route's budget. */
const PART_BUDGET = { photo: { approve: 3, reject: 2 }, video: { approve: 2, reject: 2 }, face: { approve: 2, reject: 2 }, text: { approve: 2, reject: 2 }, profile: { approve: 3, reject: 3 } } as const;
/** The same words are tried this often, once for each photo of the person that may be decided at that moment and once more. */
const WORDS_TRIES = 10;
/** The order of the parts; see the module comment. */
const ORDER = ['text', 'photo', 'video', 'face', 'profile'] as const satisfies readonly AdminReviewPartKind[];

/** What the whole request is refused for, before anything is written: a reason no admin gives, a piece of the words that is not there. */
function checkParts(cfg: ConfigSnapshot, row: ReviewPersonRow, parts: readonly AdminReviewDecision[]): void {
  parts.forEach((part, index) => {
    const wrongReason = (refused: string | null) => {
      if (refused !== null) throw fieldInvalid(`/parts/${index}/reason`, 'wrong_reason', refused);
    };
    switch (part.kind) {
      case 'photo':
        return wrongReason(part.reason ? photoReasonRefused(cfg, part.reason) : null);
      case 'video':
        return wrongReason(part.reason ? videoReasonRefused(cfg, part.reason) : null);
      case 'face':
        return wrongReason(part.reason ? faceReasonRefused(part.reason) : null);
      case 'text': {
        const { profile, prompts = [], opener } = part.pieces ?? {};
        const texts = row.texts;
        // Words edited meanwhile are `stale`, whatever pieces they have now.
        if (!texts || part.id !== wordsId(row)) return;
        if (profile && texts.about === null && texts.job === null) throw fieldInvalid(`/parts/${index}/pieces/profile`, 'not_a_part', 'There is no about or job text to reject.');
        if (opener && !texts.opener) throw fieldInvalid(`/parts/${index}/pieces/opener`, 'not_a_part', 'There is no opening question to reject.');
        prompts.forEach((position, at) => {
          if (!texts.prompts.some((prompt) => prompt.position === position)) {
            throw fieldInvalid(`/parts/${index}/pieces/prompts/${at}`, 'not_a_part', 'There is no answer at this position.');
          }
        });
        return;
      }
      case 'profile':
        return;
    }
  });
}

/** One part through its queue's own decision. */
function judge(app: FastifyInstance, request: FastifyRequest, publicUid: string, row: ReviewPersonRow, part: AdminReviewDecision): Promise<{ sideEffects: 'done' | 'failed' }> {
  const once = { waitingOnly: true };
  switch (part.kind) {
    case 'photo':
      return decidePhoto(app, request, part.id, part.reason ?? null, 'review', once);
    case 'video':
      return decideVideo(app, request, part.id, part.reason ?? null, 'review', once);
    case 'face':
      return decideFaceCheck(app, request, part.id, part.reason ?? null);
    case 'text': {
      const { profile = false, prompts = [], opener = false } = part.pieces ?? {};
      const named = profile || opener || prompts.length > 0;
      const reject =
        part.reason === undefined
          ? null
          : { reason: textRejectReason.code(part.reason), profile: named ? profile : null, prompts: named ? prompts : null, opener: named ? opener : null, bodyPrompts: prompts };
      return decideTexts(app, request, { publicUid, version: row.texts?.version ?? 1, reject }, once);
    }
    case 'profile':
      return decideProfile(
        app,
        request,
        publicUid,
        'waiting',
        part.decision === 'approve' ? { to: 'approved' } : { to: part.decision === 'reject' ? 'rejected' : 'needs_changes', reasonText: part.reasonText ?? '' },
        undefined,
      );
  }
}

/** Why a part's decision was refused by its queue, when that is what happened to it meanwhile (null: it failed). */
function staleReason(error: unknown): AdminConflictReason | null {
  if (!(error instanceof HttpProblem)) return null;
  if (error.code === 'not_found') return 'already_decided';
  if (error.code !== 'conflict') return null;
  const reason = error.init.extensions?.['reason'];
  return adminConflictReasons.find((known) => known === reason) ?? 'already_decided';
}

/** The statements a request may send, more with every part it decides. */
function allow(request: FastifyRequest, statements: number): void {
  if (request.pgTally?.budget !== undefined) request.pgTally.budget += statements;
}

/** One part decided, and how that ended: a part that could not be written holds up none of the others. */
async function decidePart(app: FastifyInstance, request: FastifyRequest, publicUid: string, row: ReviewPersonRow, part: AdminReviewDecision): Promise<AdminReviewResult> {
  const { kind, id } = part;
  allow(request, PART_BUDGET[kind][part.decision === 'approve' ? 'approve' : 'reject']);
  try {
    const { sideEffects } = await judge(app, request, publicUid, row, part);
    return { kind, id, outcome: 'done', sideEffects };
  } catch (error) {
    const why = staleReason(error);
    if (why !== null) return { kind, id, outcome: 'stale', why };
    request.log.error({ err: error, route: request.routeOptions.url, part: kind, partId: id }, 'review: a part was not decided');
    return { kind, id, outcome: 'failed' };
  }
}

const keyOf = (part: { kind: string; id: string }) => `${part.kind}:${part.id}`;

export const adminReviewPeopleRoutes: FastifyPluginAsyncZod = async (app) => {
  const tags = ['admin'];
  const verifyGuard = app.requirePermission('users.verify');

  app.get(
    '/v1/admin/moderation/people',
    {
      preHandler: app.requirePermission('moderation.read'),
      // Who waits, and the cards of the page.
      config: { pgBudget: 2 },
      schema: { tags, summary: 'People with anything waiting for a human: first those nobody is shown yet, then the longest waiting', querystring: adminReviewPeopleQuerySchema, response: { 200: adminReviewPeopleSchema } },
    },
    async (request, reply) => {
      const { limit, cursor } = request.query;
      const key = readCursorKey(cursorSchema, cursor);
      const afterId = key ? app.publicIds.user.decodeId(key.u) : null;
      if (key && afterId === null) throw badCursor();
      const { people, waiting, oldestAtMs } = await reviewPeople(app.pg, { after: key && afterId !== null ? { at: key.at, id: afterId, unseen: key.n === 1 } : null, limit: limit + 1, cap: QUEUE_CAP });
      const page = pageOf(people, limit, (person) => person.userId, (person) => ({ at: person.at, u: app.publicIds.user.encode(person.userId), ...(person.unseen ? { n: 1 as const } : {}) }));
      const cards = page.items.length > 0 ? await reviewPeopleCards(app.pg, page.items) : new Map<string, ReviewPersonRow>();
      const cfg = app.cfg.get();
      reply.header('cache-control', 'no-store');
      return {
        // Somebody whose last part was decided between the two statements has no card any more: the page keeps its place.
        items: page.items.flatMap((userId) => {
          const row = cards.get(userId);
          const item = row ? itemOf(app, cfg, row) : null;
          return item ? [item] : [];
        }),
        nextCursor: page.nextCursor,
        waiting,
        ...(oldestAtMs === null ? {} : { oldestAt: wireTime(oldestAtMs) }),
      };
    },
  );

  app.post(
    '/v1/admin/moderation/people/:id/decide',
    {
      preHandler: [
        app.requirePermission('moderation.decide'),
        async (request, reply) => {
          if (request.body.parts.some((part) => part.kind === 'face')) await verifyGuard(request, reply);
        },
      ],
      // What waits now; each part then brings its own.
      config: { pgBudget: 1 },
      schema: { tags, summary: 'Decide the parts of a person that were pressed, each on its own', params: userParams, body: adminReviewDecideRequestSchema, response: { 200: adminReviewDecideSchema } },
    },
    async (request) => {
      const publicUid = request.params.id;
      const userId = readUserParam(app, publicUid);
      await takeAdminLimit(app, request, 'admin_review_people', REVIEW_PEOPLE_PER_HOUR);
      const { parts } = request.body;
      const row = (await reviewPeopleCards(app.pg, [userId])).get(userId);
      // Deleted meanwhile: nobody who left is judged.
      if (!row) throw noSuchUser();
      const cfg = app.cfg.get();
      checkParts(cfg, row, parts);

      const waiting = partsOf(app, cfg, row);
      const waits = new Set(waiting.map(keyOf));
      const results = new Map<string, AdminReviewResult>();
      for (const kind of ORDER) {
        for (const part of parts) {
          if (part.kind !== kind) continue;
          const { id } = part;
          if (!waits.has(keyOf(part))) {
            // Words that wait under another id were edited since; anything else was decided, or taken back by the person.
            const changed = (kind === 'text' || kind === 'profile') && waiting.some((other) => other.kind === kind);
            results.set(keyOf(part), { kind, id, outcome: 'stale', why: changed ? 'stale' : 'already_decided' });
            continue;
          }
          let result = await decidePart(app, request, publicUid, row, part);
          // The version the words are held to moves with a photo decided at this moment, too: while they are the words that were read, they are judged after all.
          for (let tries = 1; kind === 'text' && result.why === 'stale' && tries < WORDS_TRIES; tries += 1) {
            allow(request, 1);
            const now = (await reviewPeopleCards(app.pg, [userId])).get(userId);
            if (!now || wordsId(now) !== id) break;
            result = await decidePart(app, request, publicUid, now, part);
          }
          results.set(keyOf(part), result);
        }
      }
      return { results: parts.map((part) => results.get(keyOf(part))!) };
    },
  );
};
