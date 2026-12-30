import {
  CRASH_LATE_MS,
  CRASH_STACK_MAX,
  cleanStack,
  crashAndroid,
  crashBuildName,
  crashFaultOf,
  crashKind,
  crashPhone,
  crashReportBodySchema,
  crashScreen,
  store as storeCodes,
  type CrashReportBody,
} from '@app/shared';
import { crashNote, type CrashNoteInput } from '@app/db';
import { countNewCrash, crashFingerprint, hashDomains, type Limit } from '@app/shared/server';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { ipSegment } from '../auth/otp.js';
import { HttpProblem } from '../lib/problem.js';

/**
 * `POST /v1/events/crash`: the app says it ended, or stopped answering.
 * Taken without signing in (it may have ended before that), from every build
 * and during maintenance; a token sent along is not looked at, and nothing
 * is written about who or what sent it. The body is read down to the
 * program's own names (`cleanStack` and its neighbours in `crash.ts`), then
 * counted under its fault in one statement.
 *
 * At most `per_day` from one address and phone in 24 hours (the key is a
 * keyed hash of both), and {@link ALL_HOURLY} an hour from everybody. Which
 * phone it was is the sender's word, so one address has a share of its own
 * in what everybody may send ({@link ADDRESS_HOURLY}) and in the new faults
 * the database takes ({@link ADDRESS_NEW_HOURLY}): a flood from a few places
 * leaves the others heard. All are refused while Valkey does not answer,
 * because a flood is what they are for. A report over a limit is answered
 * with 429 and is not worth sending again: the fault is counted by the
 * others.
 */

/** Every report taken in an hour, from all phones. */
const ALL_HOURLY = 3_000;
/** Of those, from one address: a mobile network puts very many phones behind one. */
const ADDRESS_HOURLY = 300;
/** The faults nobody told of before that one address may add in an hour; `app_crash_note` takes a hundred from all. */
const ADDRESS_NEW_HOURLY = 10;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** The stack with its line breaks escaped, and the rest. */
const BODY_LIMIT = 2 * CRASH_STACK_MAX;

/** A report as the database takes it: every field in its narrow form, or null. */
export function crashNoteOf(body: CrashReportBody, nowMs: number): CrashNoteInput {
  const at = body.at === undefined ? nowMs : Date.parse(body.at);
  const stack = cleanStack(body.stack);
  const screen = crashScreen(body.screen);
  const fault = crashFaultOf(body.kind, stack, screen);
  return {
    fingerprint: crashFingerprint(fault),
    kind: crashKind.code(body.kind),
    error: fault.error,
    place: fault.place,
    build: body.build,
    buildName: crashBuildName(body.buildName, body.build),
    store: storeCodes.code(body.store),
    atMs: at > nowMs || at < nowMs - CRASH_LATE_MS ? nowMs : at,
    phone: crashPhone(body.maker, body.model) || null,
    android: crashAndroid(body.osVersion) || null,
    screen: screen || null,
    freeMb: body.freeMemoryMb ?? null,
    lowMemory: body.lowMemory,
    openSeconds: body.openSeconds ?? null,
    stack,
  };
}

export const crashRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/v1/events/crash',
    {
      bodyLimit: BODY_LIMIT,
      config: {
        pgBudget: 1,
        activity: false,
        client: { header: 'optional', minVersion: false, maintenance: false },
        rateLimit: { max: 30, timeWindow: 60_000 },
      },
      schema: { tags: ['events'], summary: 'The app crashed or stopped answering', body: crashReportBodySchema },
    },
    async (request, reply) => {
      const settings = app.cfg.get().app['crash.reports'];
      if (!settings.enabled) throw new HttpProblem('crash_reports_off');
      const now = Date.now();
      const note = crashNoteOf(request.body, now);
      const address = ipSegment(request);
      const hashed = (of: string) => app.secrets.hasher.hex(hashDomains.crashSource, of);
      const limits: Limit[] = [
        { name: 'source_daily', key: app.keys.crashSource(hashed(`${address}|${note.phone ?? ''}|${note.android ?? ''}`)), cap: settings.per_day, windowMs: DAY_MS },
        { name: 'address_hourly', key: app.keys.crashAddress(hashed(address)), cap: ADDRESS_HOURLY, windowMs: HOUR_MS },
        { name: 'all_hourly', key: app.keys.crashAll(), cap: ALL_HOURLY, windowMs: HOUR_MS },
      ];
      const take = (of: Limit[]) =>
        app.limits.take(of).catch((error: unknown) => {
          request.log.warn({ err: error }, 'crash report refused: Valkey unavailable');
          throw new HttpProblem('service_unavailable', { headers: { 'retry-after': '60' }, cause: error });
        });
      const verdict = await take(limits);
      if (!verdict.ok) {
        if (verdict.limit.name === 'all_hourly') request.log.warn('crash report refused: the hour is full');
        const retryAfterSeconds = Math.max(1, Math.ceil(verdict.retryAfterMs / 1_000));
        throw new HttpProblem('rate_limited', { retryAfterSeconds, headers: { 'retry-after': String(retryAfterSeconds) } });
      }
      // A place among the new faults is held for the statement, and kept only by the report that added one.
      const adding: Limit = { name: 'address_new', key: app.keys.crashAdded(hashed(address)), cap: ADDRESS_NEW_HOURLY, windowMs: HOUR_MS };
      const mayAdd = (await take([adding])).ok;
      let noted;
      try {
        noted = await crashNote(app.pg, note, mayAdd);
      } catch (error) {
        await app.limits.refund([...limits, ...(mayAdd ? [adding] : [])].map((limit) => limit.key));
        throw error;
      }
      if (mayAdd && !noted?.isAdded) await app.limits.refund([adding.key]);
      // The alert counts new faults only; a count that fails costs one report of it.
      if (noted?.isNew) await countNewCrash(app.redis, app.keys, noted.faultId, now).catch((error: unknown) => request.log.warn({ err: error }, 'crash report not counted for the alert'));
      else if (noted === null) request.log.warn(mayAdd ? 'crash report not kept: too many new faults in an hour' : 'crash report not kept: too many new faults from one address in an hour');
      return reply.code(204).send();
    },
  );
};
