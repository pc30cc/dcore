import { likeDetails, profileFor, visibleLikers, visibleViewers, type PeopleRead } from '@app/db';
import {
  decodeCursor,
  encodeCursor,
  likeItemKind,
  wireTime,
  type LikeItem,
  type LikesPage,
  type OpenedProfileCard,
  type ProfileCard,
  type QuickPassItem,
  type QuickPassesPage,
  type ViewItem,
  type ViewsPage,
} from '@app/shared';
import {
  likePlaceholder,
  parseCardSource,
  readPassedLikers,
  readPendingLikes,
  readQuickPasses,
  readPriorityLikers,
  readViewers,
  recordViews,
  SECOND_LOOK_TTL_SECONDS,
  textCautionOf,
  utcDay,
  type CardSource,
  type PassedLiker,
  type PendingLikes,
} from '@app/shared/server';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpProblem } from '../lib/problem.js';
import type { ActiveAccount } from './active.js';
import { harshTextOf } from './bannedTerms.js';
import { renderCard } from './cards.js';
import type { ConfigSnapshot } from './cfg.js';
import { planFeature, sessionPlan } from './plans.js';

/**
 * "Who liked me" (`GET /v1/likes`), Second Look (`GET /v1/likes/second-look`)
 * and a profile opened from a list (`GET /v1/profiles/:publicUid`).
 *
 * The likers come from the person's like buckets in Valkey (super likers
 * first, then priority likes (`lkp:<uid>`), then the newest week first);
 * one statement applies the visibility rule to the page (context 1, and no
 * match yet) and returns the cards; with see-likes, a second one reads the
 * liked items and comments. On the free
 * plan a like shows only a blurred placeholder (one soft tone near the
 * photo's average colour, never the liker's own blurhash, which their card
 * carries in the deck), except super likes and the day's one open like
 * (chosen once a day and kept in `lkr:<uid>:<day>`).
 *
 * Second Look lists the likers the person passed (`lk2:<uid>`, newest pass
 * first) with the same visibility statement; with `second_look` the cards
 * (and, in a second statement, what each liked and their comment), else only
 * placeholders and the count. Its quick list (`qp:<uid>`) is the people
 * passed quickly in the deck, with the same visibility statement and the
 * same plan rule.
 *
 * The same statement names everyone who has hidden the person's phone number
 * (0083): they are in none of these lists, no placeholder stands for them, no
 * total counts them and no page ends short or with a cursor of them.
 *
 * The page cursor names the last liker by public id (raw ids never leave
 * the server, a cursor included).
 */

/** Likes a free plan sees open each day, besides super likes. */
export const DAILY_REVEALS = 1;

/** Entries asked for past a page's end, to fill it from behind the people who have hidden the person's number. */
const HIDERS_ROOM = 100;

const cursorSchema = z.object({
  s: z.union([z.literal(0), z.literal(1)]),
  p: z.union([z.literal(0), z.literal(1)]).optional(),
  w: z.number().int(),
  i: z.string().min(1).max(64),
});

interface PageCursor {
  s: 0 | 1;
  /** A priority like (absent in a cursor written before priority likes: 0). */
  p: 0 | 1;
  w: number;
  /** The last liker's raw id (the cursor on the wire carries their public id). */
  i: string;
}

const secondLookCursorSchema = z.object({ t: z.number().int().nonnegative(), i: z.string().min(1).max(64) });

interface Entry {
  id: string;
  week: number;
  superlike: boolean;
  /** Sent with `priority_likes`. */
  priority: boolean;
}

/** One page of a list kept in Valkey, as the person may see it. */
interface ShownPage<T> {
  /** Everyone in the list but the people who have hidden the person's number. */
  total: number;
  /** The page's entries, those the person may not see now included (they have no card). */
  page: T[];
  more: boolean;
  cards: Map<string, CardSource | null>;
}

function budget(request: FastifyRequest, statements: number): void {
  if (request.pgTally?.budget !== undefined) request.pgTally.budget += statements;
}

function compareIds(a: string, b: string): number {
  const x = BigInt(a);
  const y = BigInt(b);
  return x > y ? -1 : x < y ? 1 : 0;
}

/** Super likers first, then priority likes, then by week (newest first), then by id (newest first). */
export function orderedLikers(pending: PendingLikes, priority: ReadonlySet<string> | ReadonlyMap<string, unknown> = new Set()): Entry[] {
  const entries: Entry[] = [];
  for (const bucket of pending.buckets) {
    const supers = new Set(bucket.superLikers);
    for (const id of bucket.likers) entries.push({ id, week: bucket.week, superlike: supers.has(id), priority: priority.has(id) });
  }
  return entries.sort(
    (a, b) => Number(b.superlike) - Number(a.superlike) || Number(b.priority) - Number(a.priority) || b.week - a.week || compareIds(a.id, b.id),
  );
}

/** Newest pass first, then by id (newest first). */
export function orderedPassed(passed: readonly PassedLiker[]): PassedLiker[] {
  return [...passed].sort((a, b) => b.at - a.at || compareIds(a.id, b.id));
}

function after(entry: Entry, cursor: PageCursor): boolean {
  const s = entry.superlike ? 1 : 0;
  if (s !== cursor.s) return s < cursor.s;
  const p = entry.priority ? 1 : 0;
  if (p !== cursor.p) return p < cursor.p;
  if (entry.week !== cursor.w) return entry.week < cursor.w;
  return BigInt(entry.id) < BigInt(cursor.i);
}

export class LikesService {
  constructor(
    private readonly app: FastifyInstance,
    private readonly request: FastifyRequest,
    private readonly account: ActiveAccount,
    private readonly cfg: ConfigSnapshot,
  ) {}

  /** A like's comment, with its caution for the person liked (worked out on read: a like stores no flags). */
  private comment(item: LikeItem, comment: string): void {
    item.comment = comment;
    const caution = textCautionOf(comment, harshTextOf(this.cfg.bannedTerms, this.request.locale));
    if (caution) item.caution = caution;
  }

  private cardDeps() {
    return { publicIds: this.app.publicIds, media: this.app.mediaCdn.media, cities: this.app.cities, catalogue: this.cfg };
  }

  private async hasFeature(feature: 'see_likes' | 'second_look' | 'profile_views'): Promise<boolean> {
    const { app } = this;
    const plan = await sessionPlan({ cache: app.cache, keys: app.keys, db: app.pg, log: this.request.log }, this.request, this.cfg, this.account.session.userId, this.account.session.storeCode);
    return planFeature(plan.plan, feature);
  }

  private seesLikes(): Promise<boolean> {
    return this.hasFeature('see_likes');
  }

  /**
   * The page at the head of `rest` (what of `all` is left after the cursor):
   * one statement (`read`: whom of the page the account may see, with their
   * cards, and who has hidden its number), none for an empty list. Those who
   * hide are taken out of the whole list first, so they are in no count, no
   * page and no cursor. With more than {@link HIDERS_ROOM} of them ahead of
   * the page's end, the page is asked for once more.
   */
  private async shownPage<T extends { id: string }>(
    all: readonly T[],
    rest: readonly T[],
    limit: number,
    read: (ids: string[], limit: number) => Promise<PeopleRead>,
  ): Promise<ShownPage<T>> {
    if (all.length === 0) return { total: 0, page: [], more: false, cards: new Map() };
    const asked = rest.slice(0, limit + HIDERS_ROOM).map((e) => e.id);
    budget(this.request, 1);
    const first = await read(asked, limit);
    const hiding = new Set(first.hiders);
    const shown = (e: T) => !hiding.has(e.id);
    const left = rest.filter(shown);
    const page = left.slice(0, limit);
    let people = first.people;
    const last = page.at(-1);
    if (last && !asked.includes(last.id)) {
      budget(this.request, 1);
      people = (await read(page.map((e) => e.id), limit)).people;
    }
    return {
      total: all.filter(shown).length,
      page,
      more: left.length > page.length,
      cards: new Map(people.map((v) => [v.id, parseCardSource(v.card)])),
    };
  }

  /** Second Look: the likers passed, newest pass first; one statement, two with `second_look` (the liked items). */
  async secondLook(limit: number, cursor: string | undefined): Promise<LikesPage> {
    const { app } = this;
    const me = this.account.session.userId;
    let from: { t: number; i: string } | undefined;
    if (cursor !== undefined) {
      const decoded = decodeCursor(secondLookCursorSchema, cursor);
      const liker = decoded ? app.publicIds.user.decodeId(decoded.i) : null;
      if (!decoded || liker === null) throw new HttpProblem('bad_request', { detail: 'The cursor is not valid.' });
      from = { t: decoded.t, i: liker };
    }
    const all = orderedPassed(await readPassedLikers(app.redis, app.keys, me));
    const rest = from ? all.filter((e) => e.at < from.t || (e.at === from.t && BigInt(e.id) < BigInt(from.i))) : all;
    const open = await this.hasFeature('second_look');

    const { total, page, more, cards } = await this.shownPage(all, rest, limit, (ids, n) => visibleLikers(app.pg, me, ids, n));
    const shown = page.filter((c) => cards.get(c.id));
    const details = new Map<string, Awaited<ReturnType<typeof likeDetails>>[number]>();
    if (open && shown.length > 0) {
      budget(this.request, 1);
      for (const d of await likeDetails(app.pg, me, shown.map((c) => c.id), this.cfg.app['likes.window_days'] + SECOND_LOOK_TTL_SECONDS / 86_400)) details.set(d.actorId, d);
    }

    const items: LikeItem[] = [];
    for (const entry of shown) {
      const card = cards.get(entry.id);
      if (!card) continue;
      if (!open) {
        items.push({ kind: 'like', blurhash: likePlaceholder(card.photos[0]?.bh) });
        continue;
      }
      const detail = details.get(entry.id);
      const superliked = detail?.kind === 2;
      const liker = renderCard(this.cardDeps(), entry.id, card, { likesYou: true, superliked }, this.request.locale);
      const item: LikeItem = { liker, kind: superliked ? 'superlike' : 'like' };
      if (detail && detail.itemKind !== 0 && detail.itemRef) item.item = { kind: likeItemKind.name(detail.itemKind) === 'photo' ? 'photo' : 'prompt', ref: detail.itemRef };
      if (detail?.comment) this.comment(item, detail.comment);
      items.push(item);
    }
    const last = page.at(-1);
    return {
      total,
      items,
      nextCursor: more && last ? encodeCursor({ t: last.at, i: app.publicIds.user.encode(last.id) }) : null,
    };
  }

  /**
   * Second Look's quick passes: the people passed quickly in the deck, newest
   * pass first. One statement (the visibility rule and the cards, none for an
   * empty list); with `second_look` the cards, else only placeholders.
   */
  async quickPasses(limit: number, cursor: string | undefined): Promise<QuickPassesPage> {
    const { app } = this;
    const me = this.account.session.userId;
    let from: { t: number; i: string } | undefined;
    if (cursor !== undefined) {
      const decoded = decodeCursor(secondLookCursorSchema, cursor);
      const person = decoded ? app.publicIds.user.decodeId(decoded.i) : null;
      if (!decoded || person === null) throw new HttpProblem('bad_request', { detail: 'The cursor is not valid.' });
      from = { t: decoded.t, i: person };
    }
    const all = orderedPassed(await readQuickPasses(app.redis, app.keys, me));
    const rest = from ? all.filter((e) => e.at < from.t || (e.at === from.t && BigInt(e.id) < BigInt(from.i))) : all;
    const { total, page, more, cards } = await this.shownPage(all, rest, limit, (ids, n) => visibleLikers(app.pg, me, ids, n));
    const items: QuickPassItem[] = [];
    if (page.length > 0) {
      const open = await this.hasFeature('second_look');
      for (const entry of page) {
        const card = cards.get(entry.id);
        if (!card) continue;
        const at = wireTime(entry.at);
        items.push(open ? { card: renderCard(this.cardDeps(), entry.id, card, {}, this.request.locale), at } : { blurhash: likePlaceholder(card.photos[0]?.bh), at });
      }
    }
    const last = page.at(-1);
    return {
      total,
      items,
      nextCursor: more && last ? encodeCursor({ t: last.at, i: app.publicIds.user.encode(last.id) }) : null,
    };
  }

  async page(limit: number, cursor: string | undefined): Promise<LikesPage> {
    const { app } = this;
    const me = this.account.session.userId;
    let from: PageCursor | undefined;
    if (cursor !== undefined) {
      const decoded = decodeCursor(cursorSchema, cursor);
      const liker = decoded ? app.publicIds.user.decodeId(decoded.i) : null;
      if (!decoded || liker === null) throw new HttpProblem('bad_request', { detail: 'The cursor is not valid.' });
      from = { s: decoded.s, p: decoded.p ?? 0, w: decoded.w, i: liker };
    }
    const now = Date.now();
    const [pending, priority] = await Promise.all([
      readPendingLikes(app.redis, app.keys, me, now),
      // A ranking hint only: unreadable, the list keeps its usual order.
      readPriorityLikers(app.redis, app.keys, me, now).catch((error: unknown) => {
        this.request.log.warn({ err: error }, 'likes: priority likes unreadable');
        return new Map<string, number>();
      }),
    ]);
    const all = orderedLikers(pending, priority);
    const rest = from ? all.filter((e) => after(e, from)) : all;
    const seeLikes = await this.seesLikes();

    const { total, page, more, cards } = await this.shownPage(all, rest, limit, (ids, n) => visibleLikers(app.pg, me, ids, n));

    const details = new Map<string, Awaited<ReturnType<typeof likeDetails>>[number]>();
    const shown = page.filter((c) => cards.get(c.id));
    if (seeLikes && shown.length > 0) {
      budget(this.request, 1);
      for (const d of await likeDetails(app.pg, me, shown.map((c) => c.id), this.cfg.app['likes.window_days'])) details.set(d.actorId, d);
    }
    const reveal = seeLikes ? null : await this.dailyReveal(me, all.filter((e) => !e.superlike && cards.get(e.id)).map((e) => e.id), now);

    const items: LikeItem[] = [];
    for (const entry of shown) {
      const card = cards.get(entry.id);
      if (!card) continue;
      const kind = entry.superlike ? 'superlike' : 'like';
      const open = seeLikes || entry.superlike || entry.id === reveal;
      if (!open) {
        items.push({ kind, blurhash: likePlaceholder(card.photos[0]?.bh) });
        continue;
      }
      const liker: ProfileCard = renderCard(this.cardDeps(), entry.id, card, { likesYou: seeLikes || entry.superlike, superliked: entry.superlike }, this.request.locale);
      const item: LikeItem = { liker, kind };
      const detail = details.get(entry.id);
      if (detail && seeLikes) {
        if (detail.itemKind !== 0 && detail.itemRef) item.item = { kind: likeItemKind.name(detail.itemKind) === 'photo' ? 'photo' : 'prompt', ref: detail.itemRef };
        if (detail.comment) this.comment(item, detail.comment);
      }
      items.push(item);
    }
    const last = page.at(-1);
    return {
      total,
      ...(pending.capped ? { totalPlus: true as const } : {}),
      items,
      nextCursor: more && last ? encodeCursor({ s: last.superlike ? 1 : 0, p: last.priority ? 1 : 0, w: last.week, i: app.publicIds.user.encode(last.id) }) : null,
    };
  }

  /**
   * Who opened the account's profile, the latest view first: one statement
   * for the page's visibility and cards (none for an empty list); the cards
   * with `profile_views`, else placeholders, the count and when.
   */
  async views(limit: number, cursor: string | undefined): Promise<ViewsPage> {
    const { app } = this;
    const me = this.account.session.userId;
    let from: { t: number; i: string } | undefined;
    if (cursor !== undefined) {
      const decoded = decodeCursor(secondLookCursorSchema, cursor);
      const viewer = decoded ? app.publicIds.user.decodeId(decoded.i) : null;
      if (!decoded || viewer === null) throw new HttpProblem('bad_request', { detail: 'The cursor is not valid.' });
      from = { t: decoded.t, i: viewer };
    }
    const all = await readViewers(app.redis, app.keys, me);
    const rest = from ? all.filter((e) => e.at < from.t || (e.at === from.t && BigInt(e.id) < BigInt(from.i))) : all;
    const open = await this.hasFeature('profile_views');

    const { total, page, more, cards } = await this.shownPage(all, rest, limit, (ids, n) =>
      visibleViewers(app.pg, me, ids, this.cfg.app['likes.window_days'], n),
    );
    const items: ViewItem[] = [];
    for (const entry of page) {
      const card = cards.get(entry.id);
      if (!card) continue;
      const at = wireTime(entry.at);
      if (!open) {
        items.push({ blurhash: likePlaceholder(card.photos[0]?.bh), at });
        continue;
      }
      items.push({ viewer: renderCard(this.cardDeps(), entry.id, card, {}, this.request.locale), at });
    }
    const last = page.at(-1);
    return {
      total,
      items,
      nextCursor: more && last ? encodeCursor({ t: last.at, i: app.publicIds.user.encode(last.id) }) : null,
    };
  }

  /** The day's open like on a free plan: chosen the first time the day's list is read, then kept. */
  private async dailyReveal(me: string, eligible: readonly string[], now: number): Promise<string | null> {
    const { app } = this;
    const key = app.keys.likesReveal(me, utcDay(now));
    try {
      const chosen = await app.redis.get(key);
      if (chosen !== null) return chosen === '-' ? null : chosen;
      const first = eligible[0];
      if (!first || DAILY_REVEALS < 1) return null;
      const set = await app.redis.set(key, first, 'EX', 2 * 86_400, 'NX');
      return set === 'OK' ? first : await app.redis.get(key);
    } catch (error) {
      this.request.log.warn({ err: error }, 'likes: daily reveal unreadable');
      return null;
    }
  }

  /**
   * A profile view, unless the viewer is in incognito (their views are never
   * kept). kv-core; a failure is logged, the answer stands.
   */
  async viewed(targetIds: readonly string[]): Promise<void> {
    if (targetIds.length === 0 || this.account.view.profile?.incognito === true) return;
    await recordViews(this.app.redis, this.app.keys, this.account.session.userId, targetIds).catch((error: unknown) =>
      this.request.log.warn({ err: error }, 'likes: profile view not kept'),
    );
  }

  /**
   * A profile opened from chat, likes or requests: one statement for the
   * visibility rule, the card and the links (the route's declared budget).
   * `likesYou`/`superliked` from the buckets, or Second Look with
   * `second_look` (the plan is read only when the person is a liker). The
   * links (only those turned on) come only within an active conversation;
   * they are added to this answer alone, never to the cached card.
   */
  async profile(targetId: string): Promise<OpenedProfileCard> {
    const { app } = this;
    const me = this.account.session.userId;
    if (targetId === me) throw new HttpProblem('not_found');
    const view = await profileFor(app.pg, me, targetId, this.cfg.app['likes.window_days'], this.cfg.app['profile.links']);
    const card = view.visible ? parseCardSource(view.card) : null;
    if (!card) throw new HttpProblem('not_found');
    await this.viewed([targetId]);
    const pending = await readPendingLikes(app.redis, app.keys, me);
    const bucket = pending.buckets.find((b) => b.likers.includes(targetId));
    const superliked = bucket?.superLikers.includes(targetId) === true;
    let likesYou = bucket !== undefined && (superliked || (await this.seesLikes()));
    if (bucket === undefined) {
      const passedAt = await app.redis.zscore(app.keys.likesPassed(me), targetId);
      const kept = passedAt !== null && Number(passedAt) >= Date.now() - SECOND_LOOK_TTL_SECONDS * 1000;
      likesYou = kept && (await this.hasFeature('second_look'));
    }
    const rendered = renderCard(this.cardDeps(), targetId, card, { likesYou, superliked }, this.request.locale);
    return view.links ? { ...rendered, links: view.links } : rendered;
  }
}

