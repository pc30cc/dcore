import { exportAccount, exportOwnMessages, exportSupport, type ExportAccountRow, type ExportMessageRow } from '@app/db';
import {
  accountStatus,
  appealStatus,
  idTime,
  isLocale,
  messageKind,
  moderationKind,
  myReportState,
  photoRejectReason,
  photoStatus,
  realtimeEnvelope,
  reportContext,
  reportReason,
  socialPurposeIds,
  supportCategory,
  supportTicketStatus,
  textRejectReason,
  textState,
  userChannel,
  verificationPrompt,
  verificationRejectReason,
  verificationStatus,
  VIEW_ONCE_DAYS,
  wireTime,
  type Locale,
} from '@app/shared';
import {
  ADMIN_EXPORT_KEEP_SECONDS,
  ADMIN_EXPORT_LIMIT,
  EXPORT_EVERY_SECONDS,
  EXPORT_LINK_MIN_SECONDS,
  EXPORT_LINK_TTL_SECONDS,
  FLAG,
  FailClosedLimits,
  KIND,
  ProviderError,
  adminExportFailedValue,
  adminExportIdsIn,
  adminExportKeysOf,
  adminExportLimitKey,
  adminExportObjectKey,
  adminExportStoredValue,
  chatMediaKey,
  decodeImageBody,
  decodeVoiceBody,
  exportDataSchema,
  exportObjectKey,
  exportReadyValue,
  isViewOnce,
  photoVariantKey,
  placeNameOf,
  PROFILE_VIDEO_SERVED_MAX_BYTES,
  profileVideoKey,
  readViewOnceMarks,
  recordAdminExport,
  viewOnceStateOf,
  voicePromptKey,
  type ExportCities,
  type ExportData,
  type MediaStore,
} from '@app/shared/server';
import { DelayedError, type Job } from 'bullmq';
import { z } from 'zod';
import type { JobContext } from '../queues/types.js';
import { exportTexts, readmeText, type LeftOutFile } from './readme.js';
import { buildZip, type ZipEntry } from './zip.js';

/**
 * `account/export`: a copy of the person's data, as a ZIP in the private
 * bucket, then `account` with a presigned link to it, then (the same job,
 * delayed) the archive removed once the link ran out.
 *
 * The archive: `account.json` (account, preferences, consents, and each face
 * check with its times, the movements asked and how it ended; never its clip,
 * which nobody but the team sees and which goes with the decision),
 * `profile.json` (profile, fields, prompts, and the names of the home city
 * and of a stay not ended yet, as the API named them when the export was
 * asked for, never a cell or coordinates; the opening question), `social.json` (purposes, line,
 * map switch; never a location), `moderation.json` (warnings, suspensions
 * and bans with the reason shown and their times, and each appeal with its
 * text and outcome; never a shadowban), `blocks.json` (whom the person
 * blocked, by their display name now or as a deleted account, and when),
 * `hidden-numbers.json` (how many phone numbers the person hides from, and
 * when each was added: a number itself is not kept, and its hash is never
 * written), `reports.json` (the reports the person filed as their own list reads them,
 * with their own note; never whom they named, never the evidence),
 * `conversations.json` (when each began and whether it is still on; never
 * who the other person is), `messages.json` (the person's own messages, by
 * conversation), `purchases.json` (store purchases, subscriptions, the
 * wallet's movements), `support.json` (the person's support requests and the
 * messages they and the team wrote: the team as `team`, never which admin,
 * and never an internal note), `photos/<n>.webp` (the largest stripped
 * variant of each photo the person still has), `voice/<n>.m4a|ogg` (each
 * voice prompt's recording), `video/<id>.mp4` (the profile video while it
 * waits or is approved, up to its own limit), `chat-media/<message id>.webp|m4a|ogg` (the
 * files of the person's own photo and voice messages still kept, newest
 * first: never one unsent, even before its body is cleared, nor a view-once
 * photo once opened or expired) and `README.txt` (every file, and each one
 * left out: larger than {@link EXPORT_FILE_MAX_BYTES}, or past the archive's
 * budget, {@link EXPORT_ARCHIVE_BUDGET_BYTES}, as it is built in memory). A
 * message the person unsent is listed in `messages.json` as unsent, without
 * its body or file. One
 * statement reads the account, then a keyset read per {@link MESSAGES_PAGE}
 * messages, then one read of the support requests; the view-once marks of
 * the photos that need them are one MGET.
 *
 * Steps are kept in the job: a retry after the upload publishes the same
 * archive under the same event id, and a published one only waits for its
 * expiry. Before the announcement the job records the stored archive in
 * `exp:r:<uid>`, which `GET /v1/me/export` reads (a phone offline at the
 * announcement still finds the link).
 *
 * An admin's export (`data.admin`, see {@link adminExport}) builds the same
 * archive under its own prefix, with `about.json`, without `messages.json`
 * unless the admin may read chats, without `support.json` unless they may
 * read support requests and without `reports.json` unless they may read
 * reports; it is recorded in its own key, announced to nobody,
 * and removed a day after it was stored, or with the account's data
 * ({@link removeAdminExports}).
 */

export const MESSAGES_PAGE = 5_000;
const PHOTO_SIZE = 1080 as const;
/** The largest file the archive takes; a larger one is named in `README.txt` instead. */
export const EXPORT_FILE_MAX_BYTES = 4 * 1024 * 1024;
/** Below this much budget left, a file is listed as not fitting without being fetched. */
const ARCHIVE_FETCH_MIN_BYTES = 64 * 1024;
/** What a ZIP without ZIP64 holds ({@link buildZip} refuses more), less room for the headers' own bytes and `README.txt`. */
const ARCHIVE_MAX_BYTES = 0xffff_ffff - 64 * 1024 * 1024;
/**
 * The files' bytes the archive takes (it is built in memory): files are added
 * profile photos, voice prompts and the profile video first, then chat media newest first, and
 * one past this is named in `README.txt` instead. Never above
 * {@link ARCHIVE_MAX_BYTES}.
 */
export const EXPORT_ARCHIVE_BUDGET_BYTES = 512 * 1024 * 1024;
const ARCHIVE_MAX_ENTRIES = 0xffff - 1;
const VOICE_EXT: Record<number, string> = { 1: 'm4a', 2: 'ogg' };
const VOICE_MIME_EXT: Record<string, string> = { 'audio/mp4': 'm4a', 'audio/ogg': 'ogg' };

/** What a run ends with; a run that announced the archive ends delayed until its link runs out. */
export type ExportResult = { outcome: 'missing' | 'removed' };

export interface ExportOptions {
  /** The archive's budget ({@link EXPORT_ARCHIVE_BUDGET_BYTES} unless set). */
  archiveBudgetBytes?: number;
}

interface Built {
  bytes: Buffer;
  status: number;
}

async function later(job: Job, context: JobContext, atMs: number): Promise<never> {
  if (!context.token) throw new Error('a delayed step needs the job token');
  await job.moveToDelayed(Math.max(Date.now() + 1_000, atMs), context.token);
  throw new DelayedError();
}

/** Orders ids (decimal, without leading zeros) newest first. */
function newerFirst(a: string, b: string): number {
  if (a.length !== b.length) return b.length - a.length;
  return a < b ? 1 : a > b ? -1 : 0;
}

function json(value: unknown): Uint8Array {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** A file of one of the person's own photo or voice messages, as the archive names it. */
interface ChatMediaFile {
  name: string;
  conversationId: string;
  messageId: string;
  mediaId: string;
  flags: number;
  viewOnce: boolean;
}

/**
 * The file of a photo or voice message the person sent, unless it is gone
 * with the body (unsent and cleared; one unsent but not cleared yet is left
 * out by {@link ownMessages}); whether a view-once photo is still kept is
 * {@link keptMedia}'s.
 */
function chatMediaFileOf(m: ExportMessageRow): ChatMediaFile | null {
  if (!m.refId || (m.flags & FLAG.bodyRemoved) !== 0) return null;
  const base = { conversationId: m.conversationId, messageId: m.id, mediaId: m.refId, flags: m.flags };
  if (m.kind === KIND.voice) {
    const voice = decodeVoiceBody(m.body);
    const ext = voice ? VOICE_MIME_EXT[voice.mime] : undefined;
    return ext ? { ...base, name: `chat-media/${m.id}.${ext}`, viewOnce: false } : null;
  }
  if (m.kind !== KIND.image || !decodeImageBody(m.body)) return null;
  return { ...base, name: `chat-media/${m.id}.webp`, viewOnce: isViewOnce(m) };
}

/**
 * The person's own messages by conversation, and the files of their photo
 * and voice messages. A message the person unsent (their own unsend names it)
 * is listed as unsent, without its body, its file's id or its file, also while
 * its body is still stored (before its clear runs, or while a hold keeps it).
 */
async function ownMessages(
  context: JobContext,
  userId: string,
  conversationIds: readonly string[],
): Promise<{ conversations: { conversationId: string; messages: Record<string, unknown>[] }[]; media: ChatMediaFile[] }> {
  const byConversation = new Map<string, Record<string, unknown>[]>();
  const media: ChatMediaFile[] = [];
  // `<conversation>:<message id>` of each message an unsend of the person names (it comes after the message).
  const unsent = new Set<string>();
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
      if (m.kind === KIND.unsend && m.refId) unsent.add(`${m.conversationId}:${m.refId}`);
      const file = chatMediaFileOf(m);
      if (file) media.push(file);
    }
    if (page.length < MESSAGES_PAGE) break;
    const last: ExportMessageRow = page.at(-1)!;
    after = { conversationId: last.conversationId, id: last.id };
  }
  const conversations = [...byConversation].map(([conversationId, messages]) => ({
    conversationId,
    messages:
      unsent.size === 0
        ? messages
        : messages.map((entry) => (unsent.has(`${conversationId}:${String(entry['id'])}`) ? { id: entry['id'], kind: entry['kind'], unsent: true, flags: entry['flags'] } : entry)),
  }));
  return { conversations, media: media.filter((f) => !unsent.has(`${f.conversationId}:${f.messageId}`)) };
}

/**
 * The files still kept: every one but a view-once photo that is no longer
 * new (opened, or expired: the row's flags, its `vo:` mark, one MGET for
 * those whose row is not settled, and `days`). An unreadable read leaves the
 * unsettled view-once photos out: what may have been opened is not exported.
 */
async function keptMedia(context: JobContext, files: readonly ChatMediaFile[], days: number): Promise<ChatMediaFile[]> {
  const settled = FLAG.viewOnceOpened | FLAG.viewOnceCleared;
  const pending = files.filter((f) => f.viewOnce && (f.flags & settled) === 0).map((f) => f.mediaId);
  let marks: Map<string, string> | null = new Map();
  if (pending.length > 0) {
    try {
      marks = await readViewOnceMarks(context.redis, context.services.keys, pending);
    } catch (error) {
      context.log.warn({ err: error }, 'export: view-once marks not read; those photos are left out');
      marks = null;
    }
  }
  return files.filter((f) => {
    if (!f.viewOnce) return true;
    if (marks === null && (f.flags & settled) === 0) return false;
    return viewOnceStateOf({ id: f.messageId, flags: f.flags, refId: f.mediaId }, { marks: marks ?? undefined, days }) === 'new';
  });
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

/**
 * The archive's entries as they are added: each stored file read with the
 * per-file limit (a larger one is named in `README.txt` instead, as is one
 * past the archive's budget); a file no longer stored is skipped.
 */
/** The files of one archive within its byte budget; what does not fit is named for README.txt. Exported for tests. */
export class ArchiveEntries {
  readonly entries: ZipEntry[] = [];
  readonly leftOut: LeftOutFile[] = [];
  private bytes = 0;
  private readonly maxBytes: number;
  private readonly fetchMinBytes: number;

  constructor(
    private readonly media: MediaStore,
    budgetBytes: number,
  ) {
    this.maxBytes = Math.min(budgetBytes, ARCHIVE_MAX_BYTES);
    // 64 KiB for the real budgets; a tiny test budget gets a tiny floor.
    this.fetchMinBytes = Math.min(ARCHIVE_FETCH_MIN_BYTES, Math.floor(this.maxBytes / 1024));
  }

  add(entry: ZipEntry): void {
    this.entries.push(entry);
    this.bytes += ArchiveEntries.size(entry.name, entry.data.byteLength);
  }

  async file(name: string, bucket: string, key: string, maxBytes: number = EXPORT_FILE_MAX_BYTES): Promise<boolean> {
    if (this.entries.length >= ARCHIVE_MAX_ENTRIES) {
      this.leftOut.push({ name, why: 'archive_full' });
      return false;
    }
    // Once the budget is (all but) spent, the rest is listed without being fetched.
    if (this.maxBytes - this.bytes < ArchiveEntries.size(name, this.fetchMinBytes)) {
      this.leftOut.push({ name, why: 'archive_full' });
      return false;
    }
    let data: Uint8Array | null;
    try {
      data = await this.media.storage.getObject(bucket, key, { maxBytes });
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'too_large') {
        this.leftOut.push({ name, why: 'too_large' });
        return false;
      }
      throw error;
    }
    if (!data) return false;
    if (this.bytes + ArchiveEntries.size(name, data.byteLength) > this.maxBytes) {
      this.leftOut.push({ name, why: 'archive_full' });
      return false;
    }
    this.add({ name, data, compress: false });
    return true;
  }

  /** An entry's bytes in the archive at most: its data (stored, or deflated text no larger), its local and central headers and its name twice. */
  private static size(name: string, dataBytes: number): number {
    return dataBytes + 76 + 2 * Buffer.byteLength(name, 'utf8');
  }
}

const purposeCatalogueSchema = z.array(z.object({ id: z.number().int(), label: z.record(z.string(), z.string()) }));

/** `social.json`: the purposes (with their labels in the account's language, else English), the line and the map switch. */
function socialOf(data: Record<string, unknown>, locale: string): Record<string, unknown> | null {
  const social = data['social'] as { purposes?: number; line?: string; onMap?: boolean; updatedAt?: string } | null | undefined;
  if (!social) return null;
  const catalogue = purposeCatalogueSchema.safeParse(data['socialPurposes']);
  const labels = new Map((catalogue.success ? catalogue.data : []).map((p) => [p.id, p.label]));
  const short = locale.slice(0, 2);
  return {
    purposes: socialPurposeIds(social.purposes ?? 0).map((id) => {
      const label = labels.get(id);
      const text = label ? (label[short] ?? label['en'] ?? Object.values(label)[0]) : undefined;
      return { id, ...(text ? { label: text } : {}) };
    }),
    ...(social.line !== undefined ? { line: social.line } : {}),
    onMap: social.onMap ?? true,
    ...(social.updatedAt !== undefined ? { updatedAt: social.updatedAt } : {}),
  };
}

type Coded = Record<string, unknown> & { kind?: number; status?: number; context?: number; reason?: number };

/** `moderation.json`: kinds and appeal outcomes as words (the statement reads warnings, suspensions and bans only). */
function moderationOf(data: Record<string, unknown>): Record<string, unknown>[] {
  return ((data['moderation'] as (Coded & { appeals?: Coded[] })[] | undefined) ?? []).map(({ kind, appeals, ...rest }) => ({
    kind: kind === undefined ? undefined : (moderationKind.nameOrUndefined(kind) ?? kind),
    ...rest,
    appeals: (appeals ?? []).map(({ status, ...appeal }) => ({ ...appeal, status: status === undefined ? undefined : (appealStatus.nameOrUndefined(status) ?? status) })),
  }));
}

/** `reports.json`: as the person's own list reads them (context, reason, where it stands), with their own note. */
function reportsOf(data: Record<string, unknown>): Record<string, unknown>[] {
  return ((data['reports'] as (Coded & { filedAt?: string; note?: string; decidedAt?: string })[] | undefined) ?? []).map((r) => {
    const state = myReportState(r.status ?? 1);
    return {
      filedAt: r.filedAt,
      context: reportContext.nameOrUndefined(r.context ?? 0) ?? r.context,
      reason: reportReason.nameOrUndefined(r.reason ?? 0) ?? r.reason,
      ...(r.note !== undefined ? { note: r.note } : {}),
      state,
      ...(state !== 'open' && r.decidedAt !== undefined ? { decidedAt: r.decidedAt } : {}),
    };
  });
}

/** `blocks.json`: each person blocked, by their display name now, or as a deleted account. */
function blocksOf(data: Record<string, unknown>, locale: string): { name: string; at: string }[] {
  const deleted = exportTexts(locale).deletedAccount;
  return ((data['blocks'] as { name: string | null; at: string }[] | undefined) ?? []).map((b) => ({ name: b.name ?? deleted, at: b.at }));
}

type FaceCheckData = { startedAt?: string; sentAt?: string; decidedAt?: string; prompts?: number[]; durationMs?: number; status?: number; rejectReason?: number };

/** `account.json`'s face checks, oldest first: the movements, where each ended and why, as words. */
function faceChecksOf(data: Record<string, unknown>): Record<string, unknown>[] {
  return ((data['faceChecks'] as FaceCheckData[] | undefined) ?? []).map(({ prompts, status, rejectReason, ...rest }) => ({
    ...rest,
    prompts: (prompts ?? []).map((code) => verificationPrompt.nameOrUndefined(code) ?? code),
    status: status === undefined ? undefined : (verificationStatus.nameOrUndefined(status) ?? status),
    ...(rejectReason === undefined ? {} : { rejectReason: verificationRejectReason.nameOrUndefined(rejectReason) ?? rejectReason }),
  }));
}

/** `hidden-numbers.json`: how many phone numbers the person hides from, and when each was added. */
function hiddenNumbersOf(data: Record<string, unknown>): { count: number; addedAt: string[] } {
  const addedAt = (data['hiddenContacts'] as string[] | undefined) ?? [];
  return { count: addedAt.length, addedAt };
}

/** `profile.json`'s video: its state by name, and the archive's file while it waits or is approved. */
function videoOf(data: Record<string, unknown>, file: string | null): Record<string, unknown> | null {
  const video = data['video'] as { status?: number; rejectReason?: number; durationMs?: number; uploadedAt?: string } | null | undefined;
  if (!video || typeof video.status !== 'number') return null;
  return {
    status: photoStatus.nameOrUndefined(video.status) ?? video.status,
    ...(typeof video.rejectReason === 'number' ? { rejectReason: photoRejectReason.nameOrUndefined(video.rejectReason) ?? video.rejectReason } : {}),
    ...(typeof video.durationMs === 'number' ? { durationMs: video.durationMs } : {}),
    ...(video.uploadedAt ? { uploadedAt: video.uploadedAt } : {}),
    ...(file ? { file } : {}),
  };
}

/** `profile.json`'s opening question: its text, its state by name, and the reason of a rejection. */
function openerOf(data: Record<string, unknown>): Record<string, unknown> | null {
  const opener = data['opener'] as { text?: string; status?: number; rejectReason?: number; updatedAt?: string } | null | undefined;
  if (!opener || typeof opener.status !== 'number') return null;
  return {
    text: opener.text,
    status: textState.nameOrUndefined(opener.status) ?? opener.status,
    ...(typeof opener.rejectReason === 'number' ? { rejectReason: textRejectReason.nameOrUndefined(opener.rejectReason) ?? opener.rejectReason } : {}),
    ...(opener.updatedAt ? { updatedAt: opener.updatedAt } : {}),
  };
}

/** The answers as `profile.json` keeps them: a place by its name in the account's language, not by its code. */
function fieldsOf(data: Record<string, unknown>, locale: Locale): unknown {
  const fields = (data['fields'] as (Record<string, unknown> & { place?: string })[] | undefined) ?? [];
  return fields.map((field) => (field.place === undefined ? field : { ...field, place: placeNameOf(field.place, locale) ?? field.place }));
}

/** `profile.json`: the profile, its fields and prompts (with the file of a prompt's recording), the opening question, the video, and the city names. */
function profileOf(data: Record<string, unknown>, recordings: ReadonlyMap<number, string>, cities: ExportCities | undefined, videoFile: string | null, locale: string): Record<string, unknown> {
  const prompts = ((data['prompts'] as (Record<string, unknown> & { position?: number })[] | undefined) ?? []).map((p) => {
    const recording = p.position === undefined ? undefined : recordings.get(p.position);
    return recording ? { ...p, recording } : p;
  });
  return {
    profile: data['profile'] ?? null,
    fields: fieldsOf(data, isLocale(locale) ? locale : 'en'),
    prompts,
    opener: openerOf(data),
    video: videoOf(data, videoFile),
    ...(cities?.home ? { homeCity: cities.home } : {}),
    ...(cities?.travel ? { travelCity: { name: cities.travel.name, until: wireTime(cities.travel.untilMs) } } : {}),
  };
}

async function build(
  context: JobContext,
  media: MediaStore,
  userId: string,
  options: { admin?: AdminExport | undefined; cities?: ExportCities | undefined; archiveBudgetBytes?: number | undefined } = {},
): Promise<Built | null> {
  const { admin, cities } = options;
  const account: ExportAccountRow | null = await exportAccount(context.services.pg, userId);
  if (!account) return null;
  const { data } = account;
  const madeAt = new Date();
  const status = accountStatus.nameOrUndefined(account.status) ?? account.status;
  const accountData = data['account'] as Record<string, unknown>;
  const locale = typeof accountData['locale'] === 'string' ? accountData['locale'] : 'en';
  // An admin's copy says what it holds; what the admin may not read (chats, support requests, reports) is not read at all.
  const withMessages = admin?.messages ?? true;
  const withSupport = admin?.support ?? true;
  // A request made before reports were asked about holds none.
  const withReports = admin ? admin.reports === true : true;
  const messages = withMessages ? await ownMessages(context, userId, account.conversationIds) : null;
  const recordings = new Map<number, string>();
  for (const v of account.voicePrompts) {
    const ext = VOICE_EXT[v.audioMt];
    if (ext) recordings.set(v.position, `voice/${v.position + 1}.${ext}`);
  }

  // Processing has no file yet; a rejected video's files are swept.
  const video = account.video && (account.video.status === 2 || account.video.status === 3) ? account.video : null;
  const videoFile = video ? `video/${video.id}.mp4` : null;

  const archive = new ArchiveEntries(media, options.archiveBudgetBytes ?? EXPORT_ARCHIVE_BUDGET_BYTES);
  if (admin) archive.add({ name: 'about.json', data: json({ messages: admin.messages, support: admin.support, reports: withReports, createdAt: wireTime(madeAt.getTime()) }) });
  archive.add({
    name: 'account.json',
    data: json({ account: { ...accountData, status }, preferences: data['preferences'] ?? null, consents: data['consents'], faceChecks: faceChecksOf(data) }),
  });
  archive.add({ name: 'profile.json', data: json(profileOf(data, recordings, cities, videoFile, locale)) });
  archive.add({ name: 'social.json', data: json(socialOf(data, locale)) });
  archive.add({ name: 'moderation.json', data: json(moderationOf(data)) });
  archive.add({ name: 'blocks.json', data: json(blocksOf(data, locale)) });
  archive.add({ name: 'hidden-numbers.json', data: json(hiddenNumbersOf(data)) });
  if (withReports) archive.add({ name: 'reports.json', data: json(reportsOf(data)) });
  archive.add({ name: 'conversations.json', data: json(data['conversations']) });
  if (messages) archive.add({ name: 'messages.json', data: json(messages.conversations) });
  archive.add({ name: 'purchases.json', data: json({ purchases: data['purchases'], subscriptions: data['subscriptions'], wallet: data['wallet'] }) });
  if (withSupport) archive.add({ name: 'support.json', data: json({ requests: await supportRequests(context, userId) }) });

  // Processing photos have no variants yet; rejected ones are not the profile's.
  for (const photo of account.photos.filter((p) => p.status === 2 || p.status === 3)) {
    await archive.file(`photos/${photo.position + 1}.webp`, media.mediaBucket, photoVariantKey(photo.id, photo.blobVer, PHOTO_SIZE));
  }
  const owner = context.services.publicIds.user.encode(userId);
  for (const v of account.voicePrompts) {
    const name = recordings.get(v.position);
    if (name) await archive.file(name, media.mediaBucket, voicePromptKey(owner, v.audioId));
  }
  if (video && videoFile) await archive.file(videoFile, media.mediaBucket, profileVideoKey(owner, video.id), PROFILE_VIDEO_SERVED_MAX_BYTES);
  if (messages) {
    const days = typeof data['viewOnceDays'] === 'number' ? data['viewOnceDays'] : VIEW_ONCE_DAYS;
    // Newest first: past the budget, the older files are the ones named in README.txt.
    const kept = (await keptMedia(context, messages.media, days)).sort((a, b) => newerFirst(a.messageId, b.messageId));
    for (const f of kept) await archive.file(f.name, media.privateBucket, chatMediaKey(f.conversationId, f.mediaId));
  }

  const files = archive.entries.map((e) => e.name);
  const entries = [...archive.entries, { name: 'README.txt', data: Buffer.from(readmeText(locale, { files, leftOut: archive.leftOut, madeAt, fileMaxBytes: EXPORT_FILE_MAX_BYTES }), 'utf8') }];
  return { bytes: buildZip(entries, madeAt), status: account.status };
}

export async function exportJob(job: Job, context: JobContext, options: ExportOptions = {}): Promise<ExportResult> {
  const { services, log } = context;
  const data: ExportData = exportDataSchema.parse(job.data);
  if (data.admin) return adminExport(job, context, data, data.admin, options);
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
    const built = await build(context, media, data.userId, { cities: data.cities, archiveBudgetBytes: options.archiveBudgetBytes });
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

/**
 * Writes this export's record while its request names it (see {@link recordAdminExport}). A job queued
 * before reports were asked about (no `reports`) is recorded beside its request, under the contents' name
 * without `r0`, and holds no reports.
 */
function recordOf(context: JobContext, data: ExportData, admin: AdminExport, value: string): Promise<'recorded' | 'later' | 'gone'> {
  const contents = { messages: admin.messages, support: admin.support, reports: admin.reports ?? true };
  return recordAdminExport(context.redis, context.services.keys, data.userId, contents, data.exportId, value);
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
async function adminExport(job: Job, context: JobContext, data: ExportData, admin: AdminExport, options: ExportOptions): Promise<ExportResult> {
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
      const built = await build(context, media, data.userId, { admin, cities: data.cities, archiveBudgetBytes: options.archiveBudgetBytes });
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
    log.info({ exportId: data.exportId, bytes, messages: admin.messages, support: admin.support, reports: admin.reports === true }, 'export: an admin’s archive stored');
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
