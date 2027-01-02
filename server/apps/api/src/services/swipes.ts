import { createMatch, matchOfPair, mutualLikeExists, refundSuperLike, spendSuperLike, withTransaction, type MatchRow } from '@app/db';
import { idTime, wireTime, type Conversation, type PeerSummary, type Swipe, type SwipeResult, type SwipesResponse } from '@app/shared';
import {
  countSwipes,
  addSeen,
  announceMatch,
  appendMatch,
  clearPairLikes,
  conversationOf,
  countEarlyLinks,
  dropFromDeck,
  earlyLinkText,
  isLikeAnswered,
  markPriorityLike,
  matchSourceOf,
  nudgeDueAt,
  parseCardSource,
  passLikers,
  peerSummaryOf,
  quotaPeriod,
  readQuotas,
  recordViews,
  runLikeScript,
  useHourlySwipes,
  useQuota,
  type EntitlementBase,
  type HourOfSwipes,
  type LikeScriptOutcome,
  type MatchEntry,
  type SwipeCounts,
  type SwipeDecision,
} from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { nextId } from '../auth/sessions.js';
import { HttpProblem } from '../lib/problem.js';
import type { ActiveAccount } from './active.js';
import type { ConfigSnapshot } from './cfg.js';
import { planFeature, planLimit, sessionPlan } from './plans.js';
import { SpamDetectors } from './spam.js';

/**
 * `POST /v1/swipes`: passes, likes and super likes, in the order sent.
 *
 * - Every swipe that took effect leaves the person's deck queue (`LREM`) and
 *   goes into their seen filter (kv-cache); a pass on someone who liked them
 *   also drops that like from their buckets. A pass costs no statement.
 * - With the daily show cap on (`deck.refill.daily_show_cap`), the same
 *   pipeline counts one show of each person swiped (`shw:<day>:<bucket>`);
 *   an error there is logged, never answered.
 * - The like rates' decision counters (`pq:`) ride in the MULTI of the
 *   day's counters, and count a swipe only when its `LREM` took the person
 *   out of the swiper's deck queue.
 * - A pass sent as `quick` (while `deck.quick_pass_ms` is above 0) on
 *   someone who was not a liker joins the passer's quick passes (`qp:<uid>`)
 *   in the pass script; any other pass removes the person from them.
 * - A like: the daily quota (Valkey), then the like script (mutual-like
 *   detection, the append to `wb:like`, the target's bucket). No statement;
 *   the worker inserts likes in batches. Its comment is screened as a
 *   message: a banned term of severity 3 refuses the whole request; no flag
 *   is stored (the caution is worked out on read); a comment with a link or
 *   a contact adds its target to the early-links count.
 * - With `priority_likes`, a like that waits for an answer also enters
 *   `lkp:<target>`, which puts it first (after super likes) in the target's
 *   likes and deck.
 * - A super like: the weekly quota, else one from the wallet: the debit, its
 *   ledger row and the like row in one transaction (three statements), so a
 *   paid like is durable before anything else happens.
 * - A `check` (the actor's buckets are incomplete): one primary-key look-up
 *   in PostgreSQL; when the other like is there, the match is appended to
 *   `wb:match` and made as below.
 * - A match: the script already appended it to `wb:match` with the
 *   pre-minted ids; the INSERT here (one statement) is the fast path, so the
 *   answer can carry the conversation. The worker repeats it (a no-op),
 *   writes the like notes and publishes the event and the pushes.
 *
 * Nobody is told about a like here: the `wb:like` writer tells the target
 * (`like` event, a push collapsed per person) after its batch statement
 * checked the pair (no block either way, the actor visible to the target,
 * never matched), so a blocked, hidden or test account, or an ex, can like
 * any public id and its target hears nothing.
 */

/** A super like paid from the wallet holds `slp:<actor>:<target>` this long, so a resend in flight cannot pay twice. */
const WALLET_LIKE_LOCK_SECONDS = 60;

interface Target {
  swipe: Swipe;
  /** Null: not a person (a malformed or foreign id), or the caller. */
  userId: string | null;
}

export interface SwipeEnvironment {
  app: FastifyInstance;
  request: FastifyRequest;
  account: ActiveAccount;
  cfg: ConfigSnapshot;
  now?: number | undefined;
}

function budget(request: FastifyRequest, statements: number): void {
  if (request.pgTally?.budget !== undefined) request.pgTally.budget += statements;
}

interface WalletPayment {
  store: number;
  ledgerId: string;
}

export class SwipeService {
  private readonly app: FastifyInstance;
  private readonly request: FastifyRequest;
  private readonly account: ActiveAccount;
  private readonly cfg: ConfigSnapshot;
  private readonly now: number;
  private readonly me: string;
  /** The session's entitlements base (the plan's read), for the event after a wallet use. */
  private base: EntitlementBase | null = null;
  /** The plan has `priority_likes`: the likes sent are shown first. */
  private priority = false;

  constructor(env: SwipeEnvironment) {
    this.app = env.app;
    this.request = env.request;
    this.account = env.account;
    this.cfg = env.cfg;
    this.now = env.now ?? Date.now();
    this.me = env.account.session.userId;
  }

  private get log() {
    return this.request.log;
  }

  async run(swipes: readonly Swipe[]): Promise<SwipesResponse> {
    const { app, cfg, me } = this;
    // Every comment is checked before anything happens: a refused one refuses the request.
    for (const swipe of swipes) {
      if (swipe.comment && cfg.bannedTerms.severity(swipe.comment, 'messages', this.request.locale) >= 3) {
        throw new HttpProblem('text_refused', { detail: 'This comment cannot be sent.' });
      }
    }
    // The hourly cap is the panel's (app_config limits.rates).
    const hourly = await useHourlySwipes(app.redis, app.keys, me, swipes.length, this.now, cfg.app['limits.rates'].swipes_per_hour);
    if (!hourly.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil((hourly.resetsAtMs - this.now) / 1_000));
      throw new HttpProblem('rate_limited', { retryAfterSeconds, headers: { 'retry-after': String(retryAfterSeconds) } });
    }

    const planned = await sessionPlan({ cache: app.cache, keys: app.keys, db: app.pg, log: this.log }, this.request, cfg, me, this.account.session.storeCode);
    const plan = planned.plan;
    this.priority = planFeature(plan, 'priority_likes') && !this.account.test;
    this.base = planned.base;
    // Test accounts are left out of quotas.
    const likeLimit = this.account.test ? -1 : planLimit(plan, 'daily_likes');
    const superLimit = this.account.test ? -1 : planLimit(plan, 'weekly_superlikes');

    const seenInRequest = new Set<string>();
    const targets: Target[] = swipes.map((swipe) => {
      const id = app.publicIds.user.decodeId(swipe.target);
      if (id === null || id === me || seenInRequest.has(id)) return { swipe, userId: null };
      seenInRequest.add(id);
      return { swipe, userId: id };
    });

    const results: SwipeResult[] = [];
    const swiped: string[] = [];
    const passed: string[] = [];
    // Quick passes are kept only while the panel's threshold is on; the flag means nothing on a like.
    const quickOn = cfg.app['deck.quick_pass_ms'] > 0;
    const quick = new Set<string>();
    for (const { swipe, userId } of targets) {
      if (userId === null) {
        results.push({ target: swipe.target, result: 'skipped' });
        continue;
      }
      if (swipe.action === 'pass') {
        passed.push(userId);
        if (quickOn && swipe.quick === true) quick.add(userId);
        swiped.push(userId);
        results.push({ target: swipe.target, result: 'passed' });
        continue;
      }
      const result = await this.like(swipe, userId, swipe.action === 'superlike' ? superLimit : likeLimit);
      if (result.result !== 'quota') swiped.push(userId);
      results.push(result);
    }

    // The deck, the seen filter and the day's show counts are kv-cache (losing them is tolerated): a failure is
    // logged, not answered. The show counts ride in the deck's pipeline, and only while the panel's cap is on.
    // The people the swipe took out of the deck queue are the decisions the like rates count (a failed deck
    // pipeline counts none of this batch's).
    const fromDeck = new Set<string>();
    if (swiped.length > 0) {
      const showsAt = cfg.app['deck.refill'].daily_show_cap > 0 ? this.now : undefined;
      await Promise.all([
        dropFromDeck(app.cache, app.keys, me, swiped, showsAt)
          .then(({ showsError, removed }) => {
            for (const id of removed) fromDeck.add(id);
            if (showsError) this.log.warn({ err: showsError }, 'swipes: shows not counted');
          })
          .catch((error: unknown) => this.log.warn({ err: error }, 'swipes: deck not updated')),
        addSeen(app.cache, app.keys, me, swiped, { returnDays: cfg.app['deck.pass_return_days'], now: this.now })
          .then((added) => {
            if (added.full) this.log.warn('swipes: the seen filter of this period is full');
          })
          .catch((error: unknown) => this.log.warn({ err: error }, 'swipes: seen filter not updated')),
      ]);
    }
    // A liker passed is kept for Second Look; one passed again there is gone for good. A quick pass on anyone
    // else is kept among the quick passes.
    if (passed.length > 0) await passLikers(app.redis, app.keys, me, passed, this.now, quick);
    await this.viewed(targets, results);
    // The counters (one MULTI) go with the quota read: no round trip of their own.
    const [counted, used] = await Promise.all([this.count(targets, results, fromDeck), readQuotas(app.redis, app.keys, me, this.now)]);
    // A like burst is looked at only when this batch took the hour over the line.
    if (counted) await new SpamDetectors(app, this.request).swiped(me, counted.hour, counted.batch);
    await this.earlyLinks(targets, results);
    return {
      results,
      quotas: {
        likes: { limit: likeLimit, used: used.likes, resetsAt: wireTime(quotaPeriod('likes', this.now).resetsAtMs) },
        superlikes: { limit: superLimit, used: used.superlikes, resetsAt: wireTime(quotaPeriod('superlikes', this.now).resetsAtMs) },
      },
    };
  }

  /**
   * The people sent a like whose comment holds a link or a contact join the
   * person's early-links count (one MULTI, never for a test account); early
   * links are looked at only when one of them took the count to a new
   * target at or past the threshold. A failure is logged.
   */
  private async earlyLinks(targets: readonly Target[], results: readonly SwipeResult[]): Promise<void> {
    if (this.account.test) return;
    let sample: string | undefined;
    const linked = targets.flatMap(({ swipe, userId }, i) => {
      const result = results[i]?.result;
      if (userId === null || (result !== 'liked' && result !== 'matched') || !swipe.comment || !earlyLinkText(swipe.comment)) return [];
      sample ??= swipe.comment;
      return [userId];
    });
    if (linked.length === 0 || sample === undefined) return;
    const count = await countEarlyLinks(this.app.redis, this.app.keys, this.me, linked).catch((error: unknown) => {
      this.log.warn({ err: error }, 'swipes: early-links count not kept');
      return 0;
    });
    if (count > 0) await new SpamDetectors(this.app, this.request).earlyLinks(this.me, count, sample);
  }

  /**
   * Profile views: the cards whose whole profile was opened before a swipe
   * that took effect; never those of a viewer in incognito. kv-core; a
   * failure is logged.
   */
  private async viewed(targets: readonly Target[], results: readonly SwipeResult[]): Promise<void> {
    if (this.account.view.profile?.incognito === true) return;
    const opened = targets.flatMap(({ swipe, userId }, i) => (swipe.opened && userId !== null && results[i]?.result !== 'skipped' ? [userId] : []));
    if (opened.length === 0) return;
    await recordViews(this.app.redis, this.app.keys, this.me, opened, this.now).catch((error: unknown) => this.log.warn({ err: error }, 'swipes: profile views not kept'));
  }

  /**
   * The dashboard's day counters, the person's hour for the like-burst
   * detector and the decision counters of both sides (`pq:`, the like rates
   * of discovery), all in one MULTI. The day and the hour count accepted
   * likes, super likes and passes (a resend, a quota refusal and a skipped
   * target are not swipes). The decision counters count only those whose
   * target this swipe took out of the swiper's deck queue (`fromDeck`): a
   * resend, a second pass on the same person, a swipe from Second Look,
   * Explore or an opened profile, and an id that is no person count nothing
   * there. Test accounts count nothing, and the counting script counts
   * nothing for a shadowbanned swiper. A failure only undercounts (logged):
   * it never reaches the answer.
   */
  private async count(
    targets: readonly Target[],
    results: readonly SwipeResult[],
    fromDeck: ReadonlySet<string>,
  ): Promise<{ hour: HourOfSwipes; batch: SwipeCounts } | null> {
    if (this.account.test) return null;
    const batch: SwipeCounts = { like: 0, superlike: 0, pass: 0 };
    const decisions: SwipeDecision[] = [];
    targets.forEach(({ swipe, userId }, i) => {
      const result = results[i]?.result;
      const decided = userId !== null && fromDeck.has(userId);
      if (result === 'passed') {
        batch.pass += 1;
        if (decided) decisions.push({ targetId: userId, liked: false });
      } else if (result === 'liked' || result === 'matched') {
        batch[swipe.action === 'superlike' ? 'superlike' : 'like'] += 1;
        if (decided) decisions.push({ targetId: userId, liked: true });
      }
    });
    try {
      const counted = await countSwipes(this.app.redis, this.app.keys, this.me, batch, this.now, decisions);
      if (!counted) return null;
      if (counted.decisionsError !== undefined) this.log.warn({ err: counted.decisionsError }, 'swipes: decisions not counted');
      return { hour: { swipes: counted.swipes, likes: counted.likes }, batch };
    } catch (error) {
      this.log.warn({ err: error }, 'swipes: not counted');
      return null;
    }
  }

  private async like(swipe: Swipe, targetId: string, limit: number): Promise<SwipeResult> {
    const { app, me } = this;
    const kind: 1 | 2 = swipe.action === 'superlike' ? 2 : 1;
    const itemKind: 0 | 1 | 2 = swipe.item ? (swipe.item.kind === 'photo' ? 1 : 2) : 0;
    const itemRef = swipe.item?.ref;
    const comment = swipe.comment;
    const quota = kind === 2 ? 'superlikes' : 'likes';
    const likeId = nextId(app);
    const matchId = nextId(app);
    const noteIds: [string, string] = [nextId(app), nextId(app)];

    let counted = false;
    let payment: WalletPayment | null = null;
    const use = await useQuota(app.redis, app.keys, quota, me, limit, 1, this.now);
    if (use.allowed) {
      counted = true;
    } else if (kind === 2) {
      // Beyond the weekly super likes: the wallet, unless the like would change nothing (pending, or the pair
      // matched), or the same super like is being paid right now (a resend while the first is in flight).
      const lock = app.keys.superLikePaying(me, targetId);
      if ((await app.redis.set(lock, likeId, 'EX', WALLET_LIKE_LOCK_SECONDS, 'NX')) !== 'OK') return { target: swipe.target, result: 'duplicate' };
      try {
        if (await isLikeAnswered(app.redis, app.keys, me, targetId, this.now)) {
          await this.release(lock);
          return { target: swipe.target, result: 'duplicate' };
        }
        payment = await this.payFromWallet(likeId, targetId, itemKind, itemRef, comment);
      } catch (error) {
        await this.release(lock);
        throw error;
      }
      if (!payment) {
        await this.release(lock);
        return { target: swipe.target, result: 'quota' };
      }
      await app.store.entitlements.walletMoved(this.request, me, this.base, 'superlike', -1);
      // Paid: the lock stays until it expires, past the script's answer, so a resend is answered by the buckets.
    } else {
      return { target: swipe.target, result: 'quota' };
    }
    const prepaid = payment !== null;

    let outcome: LikeScriptOutcome;
    try {
      outcome = await runLikeScript(app.redis, app.keys, {
        actorId: me,
        targetId,
        likeId,
        kind,
        itemKind,
        itemRef,
        comment,
        matchId,
        noteIds,
        prepaid,
        bucketCap: this.cfg.app['likes.bucket_cap'],
        now: this.now,
      });
    } catch (error) {
      if (counted) await this.giveBack(quota);
      // A paid like is in PostgreSQL already: the bucket rebuild finds it.
      throw error;
    }

    if (outcome === 'duplicate') {
      if (counted) await this.giveBack(quota);
      // Paid, and changed nothing after all (the pair matched, or the same like landed meanwhile): the payment goes back.
      if (payment) await this.refund(payment, likeId, targetId);
      return { target: swipe.target, result: 'duplicate' };
    }
    if (outcome === 'check') {
      budget(this.request, 1);
      const mutual = await mutualLikeExists(app.pg, me, targetId, this.cfg.app['likes.window_days']);
      if (!mutual) return this.liked(swipe, targetId);
      // The other like is in PostgreSQL: the match becomes durable in wb:match first, as the script does it.
      const entry: MatchEntry = { matchId, actorId: me, targetId, kind, noteIds, likeId, itemKind, itemRef: itemRef ?? null, comment: comment ?? null };
      await appendMatch(app.redis, app.keys, entry);
      outcome = 'match';
    }
    if (outcome === 'match') {
      const conversation = await this.makeMatch(matchId, targetId, matchSourceOf(kind, itemKind));
      if (conversation) return { target: swipe.target, result: 'matched', conversation };
      // The pair may not match (one side is hidden, or they matched before): the like stands, nothing is revealed.
      return { target: swipe.target, result: conversation === null ? 'liked' : 'skipped' };
    }
    return this.liked(swipe, targetId);
  }

  /** A like that waits for an answer; with `priority_likes` it goes first in the target's lists (kv-core; a failure is logged). */
  private async liked(swipe: Swipe, targetId: string): Promise<SwipeResult> {
    if (this.priority) {
      await markPriorityLike(this.app.redis, this.app.keys, this.me, targetId, this.now).catch((error: unknown) => this.log.warn({ err: error }, 'swipes: priority like not marked'));
    }
    return { target: swipe.target, result: 'liked' };
  }

  private async release(lock: string): Promise<void> {
    await this.app.redis.del(lock).catch((error: unknown) => this.log.warn({ err: error }, 'swipes: wallet lock not released (it expires)'));
  }

  /** One statement: the paid like row goes and the balance gets one back, with its ledger row. */
  private async refund(payment: WalletPayment, likeId: string, targetId: string): Promise<void> {
    budget(this.request, 1);
    const restored = await refundSuperLike(this.app.pg, { userId: this.me, store: payment.store, ledgerId: payment.ledgerId, likeId, targetId });
    if (!restored) this.log.error({ likeId }, 'swipes: a duplicate wallet super like found nothing to give back');
    else await this.app.store.entitlements.walletMoved(this.request, this.me, this.base, 'superlike', 0);
  }

  private async giveBack(quota: 'likes' | 'superlikes'): Promise<void> {
    await useQuota(this.app.redis, this.app.keys, quota, this.me, -1, -1, this.now).catch((error: unknown) =>
      this.log.warn({ err: error }, 'swipes: quota not given back'),
    );
  }

  /** The wallet's part of a super like (three statements in one transaction); null when there was nothing to spend. */
  private async payFromWallet(likeId: string, targetId: string, itemKind: 0 | 1 | 2, itemRef: string | undefined, comment: string | undefined): Promise<WalletPayment | null> {
    const { app, me } = this;
    const store = this.account.session.storeCode ?? 0;
    const ledgerId = nextId(app);
    // Minted now: a refund needs no lease later.
    const refundLedgerId = nextId(app);
    budget(this.request, 3);
    const spent = await withTransaction(app.pg, (tx) =>
      spendSuperLike(tx, {
        userId: me,
        store,
        crossStore: this.cfg.app['billing.cross_store_entitlements'],
        ledgerId,
        like: { id: likeId, targetId, actorId: me, kind: 2, itemKind, itemRef: itemRef ?? null, comment: comment ?? null },
      }),
    );
    return spent ? { store: spent.store, ledgerId: refundLedgerId } : null;
  }

  /**
   * The fast path of a match: the INSERT with the pre-minted id, then the
   * Valkey state both people's lists read. Returns the actor's conversation,
   * `null` when the pair may not match, or `undefined` when the pair already
   * had a match of its own (an earlier one).
   */
  private async makeMatch(matchId: string, targetId: string, source: 1 | 2 | 4): Promise<Conversation | null | undefined> {
    const { app, me } = this;
    budget(this.request, 1);
    let row: MatchRow | null = await createMatch(app.pg, { matchId, actorId: me, targetId, source });
    if (!row) {
      // Either the pair may not match, or the worker's INSERT of the same pair was not committed when ours began.
      budget(this.request, 1);
      row = await matchOfPair(app.pg, me, targetId);
    }
    if (!row) return null;
    if (row.id !== matchId) return undefined;
    if (row.state !== 1) return undefined;
    const state = { id: row.id, lo: row.lo, hi: row.hi, state: row.state, flags: row.flags, source: row.source, createdMs: idTime(row.id).getTime() };
    try {
      // False: the conversation ended in the moment since the INSERT (an unmatch, a block): it is not shown.
      // Both people's first-message reminders are armed with it (kv-core only).
      const nudgeDueMs = nudgeDueAt(app.cfg.get().app['chat.nudge'], Date.now()) ?? undefined;
      if (!(await announceMatch(app.redis, app.keys, state, { nudgeDueMs }))) return undefined;
      await clearPairLikes(app.redis, app.keys, me, targetId, this.now);
    } catch (error) {
      // The worker announces it again from wb:match.
      this.log.warn({ err: error }, 'swipes: match state not cached');
    }
    const card = parseCardSource(row.lo === targetId ? row.loCard : row.hiCard);
    const peer: PeerSummary = card
      ? peerSummaryOf({ publicIds: app.publicIds, media: app.mediaCdn.media }, targetId, card)
      : { id: app.publicIds.user.encode(targetId), name: '', photo: null, verified: false };
    return conversationOf({ match: row, viewerId: me, peer });
  }
}
