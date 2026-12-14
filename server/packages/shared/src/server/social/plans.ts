import type { Redis } from 'ioredis';
import { z } from 'zod';
import { SOCIAL_LIMITS } from '../../growth.js';
import type { KeyBuilder } from '../kv/keys.js';

/**
 * Social plans in Valkey: a viewer's plans list (`soc:<uid>:plans:<purpose|all>`,
 * kv-cache, written by the deck worker's `social` job, read by the API) and
 * a plan's live state (`splan:<id>`, kv-core), written on every change so a
 * list built before shows the plan's status, its guests and the viewer's
 * own request as they are now.
 */

/** How long a built plans list is read (the API asks for a new one after). */
export const SOCIAL_PLANS_LIST_TTL_SECONDS = 600;

/** A plan ends this long after its start. */
export const SOCIAL_PLAN_END_MS = SOCIAL_LIMITS.planEndHours * 3_600_000;

const id = z.string().regex(/^[1-9][0-9]{0,18}$/);

/**
 * One plan of a list: `i` its id, `h` the host, `v` the host's card version,
 * `hk` km to the host's cell centre (null: none), `hp` the host's purposes
 * (bits), `hl` the host's line, `p` the purpose, `t` the title, `n` the
 * note, `s` the start (ms), `c` the city id, `k` km to the plan's cell
 * centre, `cap` the capacity, `g` the guests going, `st` the status code,
 * `r` the viewer's request status code (0: none).
 */
export const socialPlansListEntrySchema = z.object({
  i: id,
  h: id,
  v: z.number().int(),
  hk: z.number().nullable(),
  hp: z.number().int(),
  hl: z.string().nullable(),
  p: z.number().int(),
  t: z.string(),
  n: z.string().nullable(),
  s: z.number().int(),
  c: z.number().int().nullable(),
  k: z.number().nullable(),
  cap: z.number().int(),
  g: z.number().int(),
  st: z.number().int(),
  r: z.number().int(),
});
export type SocialPlansListEntry = z.infer<typeof socialPlansListEntrySchema>;

/** A built list: `b` when it was built (ms), `e` its plans, soonest first. */
export const socialPlansListSchema = z.object({ b: z.number().int(), e: z.array(socialPlansListEntrySchema) });
export type SocialPlansList = z.infer<typeof socialPlansListSchema>;

/** A plan's live state as `splan:<id>` holds it; absent fields: the list's own copy stands. */
export interface SocialPlanLive {
  status?: number | undefined;
  going?: number | undefined;
  /** Request status codes by person. */
  requests: Map<string, number>;
}

/**
 * Writes a plan's live state (`s`, `g`, `r:<uid>`), kept until an hour
 * after the plan's end.
 */
export async function writeSocialPlanLive(
  redis: Redis,
  keys: Pick<KeyBuilder, 'socialPlan'>,
  planId: string,
  startsAtMs: number,
  change: { status?: number | undefined; going?: number | undefined; requests?: Readonly<Record<string, number>> | undefined },
): Promise<void> {
  const fields: Record<string, string> = {};
  if (change.status !== undefined) fields['s'] = String(change.status);
  if (change.going !== undefined) fields['g'] = String(change.going);
  for (const [uid, status] of Object.entries(change.requests ?? {})) fields[`r:${uid}`] = String(status);
  if (Object.keys(fields).length === 0) return;
  const key = keys.socialPlan(planId);
  await redis
    .multi()
    .hset(key, fields)
    .pexpireat(key, Math.max(startsAtMs + SOCIAL_PLAN_END_MS + 3_600_000, Date.now() + 60_000))
    .exec();
}

/** The live state of `planIds` as `viewerId` reads it (their own request only), in one pipeline. */
export async function readSocialPlansLive(
  redis: Redis,
  keys: Pick<KeyBuilder, 'socialPlan'>,
  planIds: readonly string[],
  viewerId: string,
): Promise<Map<string, SocialPlanLive>> {
  const out = new Map<string, SocialPlanLive>();
  if (planIds.length === 0) return out;
  const pipeline = redis.pipeline();
  for (const planId of planIds) pipeline.hmget(keys.socialPlan(planId), 's', 'g', `r:${viewerId}`);
  const replies = (await pipeline.exec()) ?? [];
  planIds.forEach((planId, i) => {
    const [error, value] = replies[i] ?? [null, null];
    if (error || !Array.isArray(value)) return;
    const [s, g, r] = value as (string | null)[];
    const num = (text: string | null | undefined) => {
      if (text === null || text === undefined) return undefined;
      const n = Number(text);
      return Number.isInteger(n) ? n : undefined;
    };
    const requests = new Map<string, number>();
    const own = num(r);
    if (own !== undefined) requests.set(viewerId, own);
    out.set(planId, { status: num(s), going: num(g), requests });
  });
  return out;
}
