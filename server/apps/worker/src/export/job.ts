import { exportAccount, exportOwnMessages, exportSupport, type ExportMessageRow } from '@app/db';
import { accountStatus, idTime, messageKind, realtimeEnvelope, supportCategory, supportTicketStatus, userChannel, wireTime } from '@app/shared';
import {
  ADMIN_EXPORT_KEEP_SECONDS,
  ADMIN_EXPORT_LIMIT,
  EXPORT_EVERY_SECONDS,
  EXPORT_LINK_MIN_SECONDS,
  EXPORT_LINK_TTL_SECONDS,
  FailClosedLimits,
  adminExportFailedValue,
  adminExportIdsIn,
  adminExportKeysOf,
  adminExportLimitKey,
  adminExportObjectKey,
  adminExportStoredValue,
  exportDataSchema,
  exportObjectKey,
  exportReadyValue,
  photoVariantKey,
  recordAdminExport,
  type ExportData,
  type MediaStore,
} from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import type { JobContext } from '../queues/types.js';
import { buildZip, type ZipEntry } from './zip.js';

/**
 * `account/export`: a copy of the person's data, as a ZIP in the private
 * bucket, then `account` with a presigned link to it, then (the same job,
 * delayed) the archive removed once the link ran out.
 *
 * The archive: `account.json` (account, profile, fields, prompts,
 * preferences, consents), `conversations.json` (when each began and whether
 * it is still on; never who the other person is), `messages.json` (the
 * person's own messages, by conversation), `purchases.json` (store
 * purchases, subscriptions, the wallet's movements), `support.json` (the
 * person's support requests and the messages they and the team wrote: the
 * team as `team`, never which admin, and never an internal note) and
 * `photos/<n>.webp`
 * (the largest stripped variant of each photo the person still has). One
 * statement reads the account, then a keyset read per {@link MESSAGES_PAGE}
 * messages, then one read of the support requests.
 *
 * Steps are kept in the job: a retry after the upload publishes the same
 * archive under the same event id, and a published one only waits for its
 * expiry. Before the announcement the job records the stored archive in
 * `exp:r:<uid>`, which `GET /v1/me/export` reads (a phone offline at the
 * announcement still finds the link).
 *
 * An admin's export (`data.admin`, see {@link adminExport}) builds the same
 * archive under its own prefix, with `about.json`, without `messages.json`
 * unless the admin may read chats and without `support.json` unless they may
 * read support requests; it is recorded in its own key, announced to nobody,
 * and removed a day after it was stored, or with the account's data
 * ({@link removeAdminExports}).
 */

export const MESSAGES_PAGE = 5_000;
const PHOTO_SIZE = 1080 as const;

/** What a run ends with; a run that announced the archive ends delayed until its link runs out. */
export type ExportResult = { outcome: 'missing' | 'removed' };

interface Built {
  bytes: Buffer;
  status: number;
}

async function later(job: Job, context: JobContext, atMs: number): Promise<never> {
  if (!context.token) throw new Error('a delayed step needs the job token');
  await job.moveToDelayed(Math.max(Date.now() + 1_000, atMs), context.token);
  throw new DelayedError();
}

function json(value: unknown): Uint8Array {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function ownMessages(context: JobContext, userId: string, conversationIds: readonly string[]): Promise<{ conversationId: string; messages: Record<string, unknown>[] }[]> {
  const byConversation = new Map<string, Record<string, unknown>[]>();
  let after: Pick<ExportMessageRow, 'conversationId' | 'id'> | null = null;
  for (;;) {
    const page: ExportMessageRow[] = await exportOwnMessages(context.services.pg, userId, conversationIds, after, MESSAGES_PAGE);
    for (const m of page) {
      const list = byConversation.get(m.conversationId) ?? [];
      list.push({
        id: m.id,
        kind: messageKind.nameOrUndefined(m.kind) ?? m.kind,
        ...(m.refId ? { refId: m.refId } : {}),
        ...(m.body !== null ? { body: m.body } : {}),
        flags: m.flags,
      });
      byConversation.set(m.conversationId, list);
    }
    if (page.length < MESSAGES_PAGE) break;
    const last: ExportMessageRow = page.at(-1)!;
    after = { conversationId: last.conversationId, id: last.id };
  }
  return [...byConversation].map(([conversationId, messages]) => ({ conversationId, messages }));
}

/** The person's support requests as the export shows them (codes as words, the team never by name). */
async function supportRequests(context: JobContext, userId: string): Promise<Record<string, unknown>[]> {
  const rows = await exportSupport(context.services.pg, userId);
  return rows.map((t) => ({
    id: t.id,
    category: supportCategory.nameOrUndefined(t.category) ?? t.category,
    ...(t.subject !== null ? { subject: t.subject } : {}),
    status: supportTicketStatus.nameOrUndefined(t.status) ?? t.status,
    createdAt: wireTime(t.createdAtMs),
    ...(t.closedAtMs !== null ? { closedAt: wireTime(t.closedAtMs) } : {}),
    messages: t.messages.map((m) => ({ from: m.staff ? 'team' : 'you', body: m.body, at: wireTime(m.atMs) })),
  }));
}

async function photos(media: MediaStore, rows: readonly { id: string; position: number; status: number; blobVer: number }[]): Promise<ZipEntry[]> {
  const entries: ZipEntry[] = [];
  // Processing photos have no variants yet; rejected ones are not the profile's.
  for (const photo of rows.filter((p) => p.status === 2 || p.status === 3)) {
    // A variant is far below 4 MB; a larger object is not ours to hand out.
    const bytes = await media.storage.getObject(media.mediaBucket, photoVariantKey(photo.id, photo.blobVer, PHOTO_SIZE), { maxBytes: 4 * 1024 * 1024 });
    if (bytes) entries.push({ name: `photos/${photo.position + 1}.webp`, data: bytes, compress: false });
  }
  return entries;
}

async function build(context: JobContext, media: MediaStore, userId: string, admin?: { messages: boolean; support: boolean }): Promise<Built | null> {
  const account = await exportAccount(context.services.pg, userId);
  if (!account) return null;
  const { data } = account;
  const status = accountStatus.nameOrUndefined(account.status) ?? account.status;
  // An admin's copy says what it holds; what the admin may not read (chats, support requests) is not read at all.
  const withMessages = admin?.messages ?? true;
  const withSupport = admin?.support ?? true;
  const entries: ZipEntry[] = [
    ...(admin ? [{ name: 'about.json', data: json({ messages: admin.messages, support: admin.support, createdAt: wireTime(Date.now()) }) }] : []),
    {
      name: 'account.json',
      data: json({
        account: { ...(data['account'] as Record<string, unknown>), status },
        profile: data['profile'] ?? null,
        fields: data['fields'],
        prompts: data['prompts'],
        preferences: data['preferences'] ?? null,
        consents: data['consents'],
      }),
    },
    { name: 'conversations.json', data: json(data['conversations']) },
    ...(withMessages ? [{ name: 'messages.json', data: json(await ownMessages(context, userId, account.conversationIds)) }] : []),
    { name: 'purchases.json', data: json({ purchases: data['purchases'], subscriptions: data['subscriptions'], wallet: data['wallet'] }) },
    ...(withSupport ? [{ name: 'support.json', data: json({ requests: await supportRequests(context, userId) }) }] : []),
    ...(await photos(media, account.photos)),
  ];
  return { bytes: buildZip(entries), status: account.status };
}

export async function exportJob(job: Job, context: JobContext): Promise<ExportResult> {
  const { services, log } = context;
  const data: ExportData = exportDataSchema.parse(job.data);
  if (data.admin) return adminExport(job, context, data, data.admin);
  const media = services.media;
  // Failed (and retried) rather than dropped: the person asked for it.
  if (!media) throw new Error('export: no object storage is configured');

  if (data.stored && data.published) {
    if (Date.now() < data.stored.expiresAtMs) return later(job, context, data.stored.expiresAtMs);
    await media.storage.deleteObject(media.privateBucket, data.stored.key);
    log.info({ exportId: data.exportId }, 'export: the archive was removed after its link ran out');
    return { outcome: 'removed' };
  }

  let status: number | null = null;
  let bytes = 0;
  if (!data.stored) {
    const built = await build(context, media, data.userId);
    if (!built) {
      log.info({ exportId: data.exportId }, 'export: the account is gone; nothing to export');
      return { outcome: 'missing' };
    }
    const key = exportObjectKey(data.exportId);
    await media.storage.putObject(media.privateBucket, key, built.bytes, { contentType: 'application/zip' });
    data.stored = { key, eventId: services.ids.nextId(), expiresAtMs: Date.now() + EXPORT_LINK_TTL_SECONDS * 1_000 };
    await job.updateData(data);
    status = built.status;
    bytes = built.bytes.length;
  }

  const stored = data.stored;
  // Recorded first, so a phone that reads the state when the announcement arrives finds it ready.
  await context.redis.set(services.keys.exportReady(data.userId), exportReadyValue(data.exportId, stored.expiresAtMs), 'EX', EXPORT_EVERY_SECONDS);
  const remaining = Math.floor((stored.expiresAtMs - Date.now()) / 1_000);
  if (remaining >= EXPORT_LINK_MIN_SECONDS) {
    if (services.realtime) {
      const link = await media.storage.presignGet({ bucket: media.privateBucket, key: stored.key, expiresInSeconds: remaining });
      // A retry after the upload reads the status again (one statement) rather than keeping it in the job.
      status ??= (await exportAccount(services.pg, data.userId))?.status ?? null;
      // An account deleted meanwhile is not told (its status is not one an app reads).
      const wire = status === null ? undefined : accountStatus.nameOrUndefined(status);
      if (wire !== undefined && wire !== 'purged') {
        const payload = { status: wire, export: { url: link.url, expiresAt: wireTime(stored.expiresAtMs) } };
        // The event id is the job's, so a retried publish is delivered once.
        await services.realtime.publish(userChannel(services.publicIds.user.encode(data.userId)), realtimeEnvelope('account', stored.eventId, Date.now(), payload));
      }
    } else {
      log.warn({ exportId: data.exportId }, 'export: no Centrifugo configured; the link was not sent');
    }
  }
  data.published = true;
  await job.updateData(data);
  log.info({ exportId: data.exportId, bytes }, 'export: archive stored and announced');
  // The same job removes the archive once the link has run out.
  return later(job, context, stored.expiresAtMs);
}

/** Whether this run is the job's last attempt (a failure then is final). */
function lastAttempt(job: Job): boolean {
  // A job made by hand (tests, a tool) may carry neither.
  const opts = job.opts as Job['opts'] | undefined;
  const made = Number.isFinite(job.attemptsMade) ? job.attemptsMade : 0;
  return made + 1 >= (opts?.attempts ?? 1);
}

type AdminExport = NonNullable<ExportData['admin']>;

/** Writes this export's record while its request names it (see {@link recordAdminExport}). */
function recordOf(context: JobContext, data: ExportData, admin: AdminExport, value: string): Promise<'recorded' | 'later' | 'gone'> {
  return recordAdminExport(context.redis, context.services.keys, data.userId, admin, data.exportId, value);
}

/**
 * Gives the asking admin's daily count back for an export given up (the
 * account gone, or the last attempt failed), through the limits' own refund
 * script, as the API does for one it did not queue. Once per export: a marker
 * set NX first, so a give-up that runs again (a stalled job run twice, a
 * retried job) gives nothing more back. Only within the limit's day of the
 * request: a count older than that belongs to a window that has ended (the
 * window may still turn meanwhile; then a count of the next one is given
 * back, never more than one). Never throws.
 */
async function refundAdminExport(context: JobContext, data: ExportData, admin: AdminExport): Promise<void> {
  const { redis, services, log } = context;
  if (Date.now() - idTime(data.exportId).getTime() >= ADMIN_EXPORT_LIMIT.windowMs) return;
  try {
    const first = await redis.set(services.keys.adminExportRefunded(data.exportId), '1', 'PX', ADMIN_EXPORT_LIMIT.windowMs, 'NX');
    if (first !== 'OK') return;
    await new FailClosedLimits(redis).refund([adminExportLimitKey(services.keys, admin.adminId)]);
  } catch (error) {
    log.warn({ err: error, exportId: data.exportId }, 'export: the admin’s count was not given back');
  }
}

/**
 * An admin's export: the archive under `admin-exports/`, recorded as stored
 * (with the time it is removed) for `GET /v1/admin/users/{id}/export`, then
 * (the same job, delayed) removed {@link ADMIN_EXPORT_KEEP_SECONDS} after it
 * was stored. Nothing is announced to the person. An account gone meanwhile,
 * or a last attempt that fails, is recorded as failed, and the admin's count
 * is given back. An archive stored after the person's exports were removed
 * (the account deleted while it was built) is removed at once.
 */
async function adminExport(job: Job, context: JobContext, data: ExportData, admin: AdminExport): Promise<ExportResult> {
  const { services, log } = context;
  try {
    const media = services.media;
    if (!media) throw new Error('export: no object storage is configured');
    if (data.stored && data.published) {
      if (Date.now() < data.stored.expiresAtMs) return await later(job, context, data.stored.expiresAtMs);
      await media.storage.deleteObject(media.privateBucket, data.stored.key);
      log.info({ exportId: data.exportId }, 'export: an admin’s archive was removed after its day');
      return { outcome: 'removed' };
    }
    let bytes = 0;
    if (!data.stored) {
      const built = await build(context, media, data.userId, admin);
      if (!built) {
        await recordOf(context, data, admin, adminExportFailedValue(data.exportId));
        await refundAdminExport(context, data, admin);
        log.info({ exportId: data.exportId }, 'export: the account is gone; nothing to export');
        return { outcome: 'missing' };
      }
      const key = adminExportObjectKey(data.exportId);
      await media.storage.putObject(media.privateBucket, key, built.bytes, { contentType: 'application/zip' });
      // No event goes out: the export's own id stands in the slot.
      data.stored = { key, eventId: data.exportId, expiresAtMs: Date.now() + ADMIN_EXPORT_KEEP_SECONDS * 1_000 };
      await job.updateData(data);
      bytes = built.bytes.length;
    }
    const stored = data.stored;
    if ((await recordOf(context, data, admin, adminExportStoredValue(data.exportId, stored.expiresAtMs))) === 'gone') {
      // The person's exports were removed while this one was built (the account was deleted): it goes too.
      await media.storage.deleteObject(media.privateBucket, stored.key);
      await refundAdminExport(context, data, admin);
      log.info({ exportId: data.exportId }, 'export: the person’s exports were removed meanwhile; the archive was removed');
      return { outcome: 'missing' };
    }
    data.published = true;
    await job.updateData(data);
    log.info({ exportId: data.exportId, bytes, messages: admin.messages, support: admin.support }, 'export: an admin’s archive stored');
    return await later(job, context, stored.expiresAtMs);
  } catch (error) {
    // Given up for good before it was recorded as stored: the panel shows it failed, and the count is given back.
    if (!(error instanceof DelayedError) && !data.published && lastAttempt(job)) {
      await recordOf(context, data, admin, adminExportFailedValue(data.exportId)).catch((recordError: unknown) =>
        log.warn({ err: recordError, exportId: data.exportId }, 'export: the failure was not recorded; the request reads failed once it is old'),
      );
      await refundAdminExport(context, data, admin);
    }
    throw error;
  }
}

/**
 * Removes every admin export of a person (a deleted or purged account): the
 * archives the keys name (each set of contents' request, the earlier exports
 * it lists, and its record) from the private bucket, then the keys, read
 * again as they are deleted so an archive whose job recorded it meanwhile
 * goes too. A job still building one finds the account gone, or its request
 * gone (and removes what it stored). A storage failure throws before any key
 * goes, so a retry finds them again. Without object storage only the keys go
 * (each archive's own job removes it at the end of its day). Returns how many
 * exports' archives it deleted (one never stored counts too: deleting it is
 * harmless).
 */
export async function removeAdminExports(context: JobContext, userId: string): Promise<number> {
  const { redis, services, log } = context;
  const media = services.media;
  const keys = adminExportKeysOf(services.keys, userId);
  const removeAll = async (exportIds: readonly string[]) => {
    if (!media) return;
    for (const exportId of exportIds) await media.storage.deleteObject(media.privateBucket, adminExportObjectKey(exportId));
  };
  const named = adminExportIdsIn(await redis.mget(...keys));
  await removeAll(named);
  const taking = redis.multi();
  for (const key of keys) taking.getdel(key);
  const replies = await taking.exec();
  if (!replies) throw new Error('export: the removal of the keys was not run');
  for (const [error] of replies) if (error) throw error;
  const left = adminExportIdsIn(replies.map(([, value]) => value as string | null));
  await removeAll(left);
  const removed = new Set([...named, ...left]).size;
  if (!media && removed > 0) log.warn({ exports: removed }, 'export: no object storage configured; the admin exports’ archives go at the end of their day');
  return media ? removed : 0;
}
