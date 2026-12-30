import { configValuesDelete, configValuesForUpdate, controlRowsPut, controlsLock, picturesForSetting, statementCounter, type PoolClient } from '@app/db';
import {
  adminConfigNeedsMfa,
  adminConfigWritePermission,
  controlEndKey,
  controlIds,
  controlKey,
  controlOf,
  controlProblem,
  isAdminConfigKey,
  ownValue,
  picturesIn,
  readControls,
  rowWith,
  rowsAt,
  sameControl,
  storedEnd,
  type ControlId,
  type ControlValue,
  type Permission,
} from '@app/shared';
import { campaignBrakes, pauseDueCampaigns } from '@app/shared/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { nextId } from '../auth/sessions.js';
import { actorOf, adminWrite } from './audit.js';
import { checkConfigRules, parseConfigValue, stableJson } from './configRules.js';
import { adminForbidden, fieldInvalid } from './problems.js';

/**
 * The one way a control is written, whoever asks: the control centre, the
 * brakes, a way back in the history, a value that cannot be read.
 *
 * One transaction: the controls' lock (two people at once are one after the
 * other), the rows, what the caller has to say to them, the values, and one
 * audit row (`config.update`) for each `app_config` row that moved, all with
 * the same `batch`. A control that is a part of an older setting is written
 * into that setting, under that setting's own rules; the parts beside it
 * stay as they are. The rows are taken as they count now ({@link rowsAt}):
 * a brake whose time is over is open, also when nobody has tidied it yet.
 *
 * After the commit every process loads the configuration again; this one
 * has done so before it answers, so whoever closed something and tries it
 * finds it closed. The campaigns a closed brake stops are marked at once,
 * also those the worker will not look at while it is closed.
 */

export interface ControlWrite {
  id: ControlId;
  /** Null: the app's own. */
  value: ControlValue | null;
  /** A switch off its own only: when it goes back by itself; null or absent: when somebody changes it. */
  untilMs?: number | null | undefined;
}

export interface ControlPublish {
  /** What to write, decided under the lock from the rows as they count now. */
  writes: readonly ControlWrite[] | ((now: ControlsNow) => readonly ControlWrite[] | Promise<readonly ControlWrite[]>);
  /** More to put into a setting beside the controls in it. */
  with?: ((key: string, row: unknown) => unknown) | undefined;
  /** The name it goes by in the history. */
  note?: string | undefined;
  /** The publish it takes back. */
  undoes?: string | undefined;
  /** What was stored cannot be read and goes, whatever it says. */
  mended?: boolean | undefined;
  /** Where in the body a write came from, for a refusal at its field. */
  pointer?: ((id: ControlId) => string) | undefined;
}

/** The rows a publish is about, under its lock. */
export interface ControlsNow {
  tx: PoolClient;
  /** As they are stored, the ends' too. */
  stored: Readonly<Record<string, unknown>>;
  /** As they count now. */
  rows: Readonly<Record<string, unknown>>;
}

/** The statements of {@link publishControls}: the lock, the rows, the pictures, the values, the rows that go, the audit rows. */
export const CONTROL_PUBLISH_STATEMENTS = 6;

/** The keys of the controls' rows, and of what lies beside them there. */
export const controlKeys: readonly string[] = [...new Set(controlIds.map(controlKey))];
/** With the rows of their ends. */
export const controlRowKeys: readonly string[] = [...controlKeys, ...controlIds.filter((id) => controlOf(id).kind === 'switch').map(controlEndKey)];

const inRow = (key: string) => controlIds.filter((id) => controlKey(id) === key);
/** The rows of the ends a setting's switches may have. */
export const endKeysOf = (key: string): string[] => inRow(key).filter((id) => controlOf(id).kind === 'switch').map(controlEndKey);

/** The permission a control is changed with; null: not from the panel. */
export function controlPermission(id: ControlId): Permission | null {
  const { setting, content } = controlOf(id);
  if (setting) return isAdminConfigKey(setting.key) ? adminConfigWritePermission(setting.key) : null;
  return content ? 'content.write' : 'config.write';
}

/** Refuses a caller who may not change one of `ids` (403), or has to prove who they are first. */
export async function mayChange(app: FastifyInstance, request: FastifyRequest, reply: FastifyReply, ids: readonly ControlId[]): Promise<void> {
  const { principal } = request;
  const roles = principal?.kind === 'admin' ? principal.roles : [];
  for (const id of ids) {
    const permission = controlPermission(id);
    if (permission === null) throw adminForbidden('read_only', 'This setting is not changed from the panel.');
    if (app.adminAuth.roles.allows(roles, permission) !== true) {
      throw adminForbidden('role', 'Your role does not allow this action.', { headers: { 'www-authenticate': 'Bearer error="insufficient_scope"' } });
    }
  }
  if (ids.map(controlKey).some((key) => isAdminConfigKey(key) && adminConfigNeedsMfa(key))) await app.requireMfa(request, reply);
}

/** One value against the registry: 422 at its field. */
export function checkControl(id: ControlId, value: ControlValue | null, pointer: string): void {
  if (value === null) return;
  const problem = controlProblem(id, value);
  if (!problem) return;
  if (problem.code === 'out_of_range') throw fieldInvalid(pointer, 'out_of_range', `Use a number from ${problem.min} to ${problem.max}.`);
  throw fieldInvalid(pointer, 'invalid', `This does not fit ${id} (${problem.code}).`);
}

/**
 * A setting as it counts now, for a route that writes it whole: `stored` are
 * its row and those of {@link endKeysOf}; undefined: it has none.
 */
export function settingNow(key: string, stored: Readonly<Record<string, unknown>>): unknown {
  return rowsAt(stored, Date.now()).rows[key];
}

/** What a control stands on in `row`, the row of its setting (undefined: there is none). */
const partIn = (row: unknown, id: ControlId) => readControls(row === undefined ? {} : { [controlKey(id)]: row }, [id]).values[id];

/** The ends that say nothing any more once the setting goes from `before` to `after`: those of the switches that moved. */
export function endsGone(key: string, stored: Readonly<Record<string, unknown>>, before: unknown, after: unknown): string[] {
  return inRow(key)
    .filter((id) => Object.hasOwn(stored, controlEndKey(id)) && !sameControl(partIn(before, id), partIn(after, id)))
    .map(controlEndKey);
}

/**
 * Moves the configuration's version without a word, before a save commits:
 * should this process die before it can tell the others, they find a new one
 * at their next look all the same, and load what was saved. Without Valkey
 * the announcement after the commit says so.
 */
async function moveVersion(app: FastifyInstance): Promise<void> {
  await app.redis.incr(app.keys.configVersion()).catch(() => undefined);
}

/**
 * Publishes `publish.writes` for the keys of `ids` (every control it may
 * write); the id it has in the history, or null when all of it was so
 * already.
 */
export async function publishControls(app: FastifyInstance, request: FastifyRequest, ids: readonly ControlId[], publish: ControlPublish): Promise<string | null> {
  const keys = [...new Set(ids.map(controlKey))];
  const ends = keys.flatMap(endKeysOf);
  const { adminId } = actorOf(request);
  const production = app.config.env === 'production';
  let stopsCampaigns = false;
  const batch = await adminWrite(app, request, async (tx, trail) => {
    await controlsLock(tx);
    const nowMs = Date.now();
    const stored = Object.fromEntries(await configValuesForUpdate(tx, [...keys, ...ends]));
    const now = rowsAt(stored, nowMs);
    const writes = typeof publish.writes === 'function' ? await publish.writes({ tx, stored, rows: now.rows }) : publish.writes;

    const batchId = nextId(app);
    const save = new Map<string, unknown>();
    const remove = new Set<string>();
    const pictures: { pointer: string; hash: string }[] = [];
    for (const key of keys) {
      const before = now.rows[key];
      const own = writes.filter(({ id }) => controlKey(id) === key);
      let after = own.reduce<unknown>((row, { id, value }) => rowWith(id, row, value), before);
      if (publish.with) after = publish.with(key, after);
      if (after !== undefined && isAdminConfigKey(key)) {
        after = parseConfigValue(key, after);
        checkConfigRules(key, before === undefined ? null : (before as never), after as never, { production, field: (fieldKey) => app.cfg.get().fieldsByKey.get(fieldKey) });
      }
      const moved: Record<string, { before?: string | null; after?: string | null }> = {};
      for (const { id, value, untilMs } of own) {
        const { kind, brake } = controlOf(id);
        if (kind !== 'switch') continue;
        const was = now.ends.get(id);
        // A brake's row says who closed it and when, also without an end; any other switch needs one only for its end.
        const stands = !sameControl(value ?? ownValue(id), ownValue(id)) && (brake === true || (untilMs ?? null) !== null);
        // Off its own already and without an end (the settings' own page leaves none): since when and by whom, its setting's row says.
        const { sinceMs, by } = was ?? (sameControl(partIn(before, id), ownValue(id)) ? { sinceMs: nowMs, by: adminId } : { sinceMs: null, by: null });
        const next = stands ? { untilMs: untilMs ?? null, sinceMs, by } : null;
        if (next) save.set(controlEndKey(id), storedEnd(next));
        const from = was ? storedEnd(was).until : undefined;
        const to = next ? storedEnd(next).until : undefined;
        if (from !== to) moved[id] = { ...(from !== undefined && { before: from }), ...(to !== undefined && { after: to }) };
      }
      // Ends that say nothing (any more) go with the write that made them so.
      for (const id of inRow(key)) {
        const end = controlEndKey(id);
        if (Object.hasOwn(stored, end) && !save.has(end) && (!now.ends.has(id) || own.some((write) => write.id === id))) remove.add(end);
      }
      const same = stableJson(before) === stableJson(after);
      const mended = publish.mended === true && stableJson(stored[key]) !== stableJson(after);
      if (!same) for (const { id, value } of own) pictures.push(...picturesIn(value, publish.pointer?.(id) ?? ''));
      // The row as it is stored may lag behind what counts (a brake that opened by itself): it is written then too.
      if (stableJson(stored[key]) !== stableJson(after)) {
        if (after === undefined) remove.add(key);
        else save.set(key, after);
      }
      if (same && Object.keys(moved).length === 0 && !mended) continue;
      trail.record({
        action: 'config.update',
        target: 'config',
        detail: {
          key,
          before: (mended ? stored[key] : before) ?? null,
          after: after ?? null,
          batch: batchId,
          ...(publish.note !== undefined && { note: publish.note }),
          ...(publish.undoes !== undefined && { undoes: publish.undoes }),
          ...(mended && { mended: true }),
          ...(Object.keys(moved).length > 0 && { ends: moved }),
        },
      });
    }
    if (trail.rows.length === 0) {
      trail.unchanged();
      return null;
    }
    if (pictures.length > 0) {
      const known = new Set(await picturesForSetting(tx, pictures.map((picture) => picture.hash)));
      const missing = pictures.find((picture) => !known.has(picture.hash));
      if (missing) throw fieldInvalid(missing.pointer, 'picture_missing', 'The library has no such picture (any more).');
    }
    if (save.size > 0) await controlRowsPut(tx, [...save].map(([key, value]) => ({ key, value })), adminId);
    if (remove.size > 0) await configValuesDelete(tx, [...remove]);
    stopsCampaigns = writes.some(({ id, value }) => value !== null && !sameControl(value, ownValue(id)) && campaignBrakes.some((brake) => brake === id));
    return batchId;
  }, { beforeCommit: () => moveVersion(app) });
  if (batch !== null) {
    if (stopsCampaigns) {
      // The worker does the same for what it finds closed; this is for a brake that is open again before it looks.
      await pauseDueCampaigns(app.redis, app.keys, Date.now()).catch((error: unknown) => request.log.warn({ err: error }, 'brakes: the campaigns were not marked; the worker does it'));
    }
    if (!(await app.cfg.announce())) request.log.warn({ keys }, 'config: saved; the announcement to the other processes is retried in the background');
    await statementCounter.detached(() => app.cfg.reload());
    request.log.info({ keys }, 'config: controls saved');
  }
  return batch;
}
