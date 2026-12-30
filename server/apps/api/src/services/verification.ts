import { randomInt } from 'node:crypto';
import type { FaceCheckView } from '@app/db';
import { FACE_CHECK_PROMPTS, verificationPrompt, verificationRejectReason, verificationStatus, wireTime, type Locale, type Verification, type VerificationPrompt } from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpProblem } from '../lib/problem.js';
import { noRouteDetail } from '../plugins/errors.js';
import type { ConfigSnapshot } from './cfg.js';
import { faceRejectLabels, label } from './labels.js';

/**
 * The face check (app_config `profile.face_check`): a person films their
 * face making two movements the server picks, and a member of the team
 * compares the clip with their approved photos. What the person's routes
 * (`routes/faceCheck.ts`), the panel's (`routes/adminFaceChecks.ts`), the
 * configuration document and the "verified only" filter ask of it.
 */

/** Whether the face check is offered: off, the check and the "verified only" filter do not exist. */
export function faceCheckOn(cfg: Pick<ConfigSnapshot, 'app'>): boolean {
  return cfg.app['profile.face_check'].enabled;
}

/**
 * `onRequest` of every route of the face check: while it is off the answer
 * is the one of a path that does not exist, given before the request is
 * asked who sends it or what it holds.
 */
export function onlyWhileFaceCheckOn(app: FastifyInstance) {
  return async (request: FastifyRequest): Promise<void> => {
    if (!faceCheckOn(app.cfg.get())) throw new HttpProblem('not_found', { detail: noRouteDetail(request) });
  };
}

/** The movements of a new check: different ones, in random order. */
export function drawFacePrompts(random: (below: number) => number = randomInt): VerificationPrompt[] {
  const left = [...verificationPrompt.names];
  return Array.from({ length: FACE_CHECK_PROMPTS }, () => left.splice(random(left.length), 1)[0]!);
}

/** The text a person reads for a check that got a no (`face.reject.<code>`). */
export function faceRejectText(cfg: Pick<ConfigSnapshot, 'strings'>, code: number | null, locale: Locale): string {
  const strings = cfg.strings.get(locale) ?? {};
  const key = code !== null && Object.hasOwn(faceRejectLabels, code) ? code : 0;
  return strings[`face.reject.${key}`] ?? label(faceRejectLabels[key], locale, 'Not confirmed');
}

/**
 * Where the person stands. The badge decides `verified`; else the newest
 * check that was sent does, or one started whose clip may still be sent. A
 * start never sent leaves the state as it was before it.
 */
export function verificationOf(view: FaceCheckView, cfg: Pick<ConfigSnapshot, 'app' | 'strings'>, locale: Locale): Verification {
  const { check } = view;
  const status = check ? verificationStatus.name(check.status) : null;
  const at = <K extends string>(key: K, ms: number | null | undefined) => (typeof ms === 'number' ? ({ [key]: wireTime(ms) } as Record<K, string>) : {});
  const superLike = cfg.app['profile.face_check'].super_like && !view.gifted;
  const next = at('nextStartAt', view.nextStartAtMs);
  if (view.verified) return { state: 'verified', ...(status === 'approved' ? at('decidedAt', check?.decidedAtMs) : {}), superLike };
  if (!check || status === null) return { state: 'none', ...next, superLike };
  switch (status) {
    case 'started':
      if (check.sentAtMs === null) return { state: 'started', checkId: check.id, ...at('expiresAt', check.purgeAtMs), ...next, superLike };
      return { state: 'pending', checkId: check.id, ...at('sentAt', check.sentAtMs), superLike };
    case 'review':
      return { state: 'pending', checkId: check.id, ...at('sentAt', check.sentAtMs), superLike };
    case 'rejected':
      return {
        state: 'refused',
        ...at('sentAt', check.sentAtMs),
        ...at('decidedAt', check.decidedAtMs),
        reason: (check.rejectReason === null ? undefined : verificationRejectReason.nameOrUndefined(check.rejectReason)) ?? 'other',
        reasonText: faceRejectText(cfg, check.rejectReason, locale),
        ...next,
        superLike,
      };
    case 'lapsed':
      return { state: 'lapsed', ...at('decidedAt', check.decidedAtMs), ...next, superLike };
    case 'expired':
      return { state: 'none', ...at('expiredAt', check.decidedAtMs), ...next, superLike };
    case 'approved':
      // The badge was taken without the photo changing: a new check is free to start.
      return { state: 'none', ...next, superLike };
  }
}
