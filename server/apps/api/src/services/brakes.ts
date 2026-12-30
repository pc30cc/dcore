import { isClosed, wireTime, type BrakeId, type Config, type ControlEnd, type ControlId, type ControlValues, type Locale, type PausedPart } from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpProblem } from '../lib/problem.js';
import type { ConfigSnapshot } from './cfg.js';
import { pausedLabels } from './labels.js';

/**
 * The brakes on the app's side: which part a brake closes, the words for it
 * and the refusal. What they do besides, each where it belongs:
 *
 * - `app.closed`: every app route answers `503 maintenance` (plugins/client.ts);
 * - `open.signups`: a right code makes no new account (auth/sessions.ts);
 * - `open.uploads`: no ticket for a photo, a profile video or a face clip;
 * - `open.first_messages`: no letter before a match, and none of its packs on sale;
 * - `open.sales`: an empty catalogue that says so; what was paid is still given;
 * - `open.campaigns` and `open.pushes`: the worker's;
 * - `calls.voice` and `calls.video`: the calls' own switches.
 *
 * The state is the snapshot's (`app.cfg.get()`): no statement, and a brake
 * whose time is over is open there without anybody having touched it.
 */

/** The brakes a person of the app meets, with the name the app reads and the words they get (`paused.<words>`). */
const parts = {
  'open.signups': { part: 'signups', words: 'signups' },
  'open.uploads': { part: 'uploads', words: 'uploads' },
  'open.first_messages': { part: 'first_messages', words: 'letters' },
  'open.sales': { part: 'sales', words: 'sales' },
} as const satisfies Partial<Record<BrakeId, { part: PausedPart; words: keyof typeof pausedLabels }>>;
export type PartBrake = keyof typeof parts;

/** The calls have a refusal of their own; the document only says when they are back. */
const callParts = { 'calls.voice': 'voice_calls', 'calls.video': 'video_calls' } as const satisfies Partial<Record<BrakeId, PausedPart>>;

/** The sentence for a closed part: the owner's, else the server's own. */
function wordsFor(id: PartBrake, strings: Readonly<Record<string, string>>, locale: Locale): string {
  const { words } = parts[id];
  return strings[`paused.${words}`] ?? pausedLabels[words][locale];
}

/** `until` of a closed brake, absent when somebody has to open it. */
function untilOf(ends: ReadonlyMap<ControlId, ControlEnd>, id: BrakeId): { until?: string } {
  const untilMs = ends.get(id)?.untilMs ?? null;
  return untilMs === null ? {} : { until: wireTime(untilMs) };
}

/** `GET /v1/config` `paused`: what is closed now, in the document's language. */
export function pausedParts(values: ControlValues, ends: ReadonlyMap<ControlId, ControlEnd>, strings: Readonly<Record<string, string>>, locale: Locale): NonNullable<Config['paused']> {
  const said = (Object.keys(parts) as PartBrake[]).map((id) => ({ id, part: parts[id].part, text: wordsFor(id, strings, locale) }));
  const calls = (Object.keys(callParts) as (keyof typeof callParts)[]).map((id) => ({ id, part: callParts[id] }));
  return [...said, ...calls].filter(({ id }) => isClosed(id, values)).map(({ id, ...rest }) => ({ ...rest, ...untilOf(ends, id) }));
}

/** Whether a brake is closed now, and what to say about it; null: it is open. */
export function closedPart(snapshot: ConfigSnapshot, id: PartBrake, locale: Locale): { detail: string; until?: string } | null {
  if (!isClosed(id, snapshot.controls)) return null;
  return { detail: wordsFor(id, snapshot.strings.get(locale) ?? {}, locale), ...untilOf(snapshot.ends, id) };
}

/** `403 paused` while the brake is closed, in the request's language. */
export function refuseWhileClosed(app: FastifyInstance, request: Pick<FastifyRequest, 'locale'>, id: PartBrake): void {
  const closed = closedPart(app.cfg.get(), id, request.locale);
  if (closed === null) return;
  const { detail, ...until } = closed;
  throw new HttpProblem('paused', { detail, extensions: { part: parts[id].part, ...until } });
}

/**
 * {@link refuseWhileClosed} for a ticket to upload: a test account (the
 * stores' reviewers) gets its ticket all the same. The account is looked at
 * only while the brake is closed: its cached view, or one statement on a
 * miss, which the request's budget is given then.
 */
export async function refuseUploadWhileClosed(app: FastifyInstance, request: FastifyRequest, userId: string): Promise<void> {
  if (!isClosed('open.uploads', app.cfg.get().controls)) return;
  if (request.pgTally?.budget !== undefined) request.pgTally.budget += 1;
  const { result } = await app.account.load(userId);
  if (result.kind === 'account' && (result.view.flags & 1) !== 0) return;
  refuseWhileClosed(app, request, 'open.uploads');
}

/** Whether something may be offered for money now; what was paid is given whatever this says. */
export function salesOpen({ controls }: Pick<ConfigSnapshot, 'controls'>): boolean {
  return !isClosed('open.sales', controls);
}
