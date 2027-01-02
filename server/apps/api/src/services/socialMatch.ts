import { idTime, realtimeEnvelope, userChannel } from '@app/shared';
import { announceMatch, clearPairLikes, conversationOf, jobId, nudgeDueAt, parseCardSource, peerSummaryOf } from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/** A conversation social mode opened (matches.source 5), as `match_create()` returned it. */
export interface SocialMatch {
  id: string;
  lo: string;
  hi: string;
  state: number;
  flags: number;
  source: number;
  loCard: unknown;
  hiCard: unknown;
}

/**
 * A conversation social mode opened (two waves, or a request to join a plan
 * accepted), announced as a mutual like's is: the Valkey state of both
 * lists (and both people's first-message reminders), the pair out of each other's like buckets, the `conversation` event
 * to each (reason `matched`, the match id as the event id) and, with
 * `matchPush`, the `match` push to each. Failures are logged: the lists
 * correct themselves on the next read.
 */
export async function announceSocialMatch(
  app: FastifyInstance,
  request: FastifyRequest,
  m: SocialMatch,
  actorId: string,
  targetId: string,
  options: { matchPush: boolean },
): Promise<void> {
  const state = { id: m.id, lo: m.lo, hi: m.hi, state: m.state, flags: m.flags, source: m.source, createdMs: idTime(m.id).getTime() };
  try {
    const nudgeDueMs = nudgeDueAt(app.cfg.get().app['chat.nudge'], Date.now()) ?? undefined;
    if (!(await announceMatch(app.redis, app.keys, state, { nudgeDueMs }))) return;
    await clearPairLikes(app.redis, app.keys, actorId, targetId);
  } catch (error) {
    request.log.warn({ err: error }, 'social: match state not cached; the lists correct themselves on the next read');
  }
  const cards = { [m.lo]: parseCardSource(m.loCard), [m.hi]: parseCardSource(m.hiCard) };
  const render = { publicIds: app.publicIds, media: app.mediaCdn.media };
  for (const [viewer, peerId] of [
    [m.lo, m.hi],
    [m.hi, m.lo],
  ] as const) {
    const card = cards[peerId];
    const peer = card ? peerSummaryOf(render, peerId, card) : { id: app.publicIds.user.encode(peerId), name: '', photo: null, verified: false };
    if (app.realtime) {
      try {
        const conversation = conversationOf({ match: m, viewerId: viewer, peer });
        await app.realtime.publish(userChannel(app.publicIds.user.encode(viewer)), realtimeEnvelope('conversation', m.id, idTime(m.id), { conversation, reason: 'matched' }));
      } catch (error) {
        request.log.warn({ err: error }, 'social: conversation not published');
      }
    }
    if (!options.matchPush) continue;
    await app.jobs
      .add('push', 'send', jobId('send', 'match', m.id, viewer), { type: 'match', userId: viewer, conversationId: m.id, ...(card?.name ? { peerName: card.name } : {}) }, { attempts: 3, backoffMs: 5_000 })
      .catch((error: unknown) => request.log.warn({ err: error }, 'social: match push not queued'));
  }
}
