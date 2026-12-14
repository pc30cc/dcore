import { randomBytes } from 'node:crypto';
import { storageMarkPending, storageTestRecorded } from '@app/db';
import { STORAGE_REQUEST_ALTERED, type StorageTestStep, type StorageType, type StoredStorageLocation } from '@app/shared';
import {
  SEMAPHORE_TEST_WAIT_MS,
  STORAGE_DEADLINES,
  STORAGE_GRAMMAR,
  memberBucketVerdict,
  parseMarkKey,
  pwdNamesFolder,
  runDeadline,
  s3EndpointOf,
  storageImageProbeKey,
  storageMarkKey,
  storageProbeKey,
  storageTestDataSchema,
  type StorageBucket,
  type StorageCallOutcome,
  type StorageDriver,
  type StorageView,
  type StorageViewMember,
} from '@app/shared/server';
import type { Job } from 'bullmq';
import type { JobContext } from '../queues/types.js';
import { failureCode } from './common.js';
import { variantPutOptions } from './copy.js';
import { FtpBatch, FtpError, FtpMemberDriver, ftpMarkAnswers, ftpProveFolder, ftpWrite, type FtpPhaseReport } from './ftp.js';
import { storedVerdict, type StoragePool } from './pool.js';

/**
 * The Test (D26), `storage-ctl/test` (`test.<member>.<ms>`): run in the
 * worker, it takes one of the member's permits (waiting at most 20 s, then
 * `member_busy`), ignores the breaker and has 60 s. S3 steps: connect (the
 * outbound guard), versioning and object lock (both buckets), marks (a
 * foreign deployment's → `foreign_deployment`; another member's →
 * `location_taken`; the recorded one missing → `mark_missing`; none
 * recorded → one is written), places (a probe written through this member is
 * looked for through every other member: seen → `location_taken`),
 * dedicated (keys outside our grammar; before the first turn-on, keys of our
 * photo grammar → `foreign_data`), write, read, list, delete, gone (HEAD 404
 * while the bucket's mark answers), images (the copy's own calls on a
 * photo-named probe; at a typed address, a HEAD refused while a plain name's
 * HEAD answers 404, another refusal that repeats while the same call on a
 * plain name is answered, or an answer for the deleted probe while its plain
 * twin is proven gone → `request_altered`), rate (403 and 429 codes met;
 * those of an `images` step that read `request_altered` are not a rate limit
 * and are dropped). A passing Test records the member's settings version as
 * tested (the pool's rev and `cfg:v` move) and closes its breaker; its calls
 * never report to any member's breaker (a failing Test, of a store that is
 * off too, leaves every breaker as it was). FTP members are tested by their
 * own driver's steps.
 */

export interface TestStep {
  step: StorageTestStep;
  ok: boolean;
  ms: number;
  code?: string;
}

export interface TestResult {
  outcome: 'tested' | 'skipped';
  ok?: boolean;
  steps?: TestStep[];
}

class StepRecorder {
  readonly steps: TestStep[] = [];

  async run<T>(step: StorageTestStep, fn: () => Promise<T>, check?: (value: T) => string | null): Promise<T | null> {
    const started = performance.now();
    try {
      const value = await fn();
      const code = check ? check(value) : null;
      this.steps.push({ step, ok: code === null, ms: Math.round(performance.now() - started), ...(code ? { code } : {}) });
      return code === null ? value : null;
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      this.steps.push({ step, ok: false, ms: Math.round(performance.now() - started), code: typeof code === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(code) ? code : failureCode('generic', error) });
      return null;
    }
  }

  fail(step: StorageTestStep, code: string): void {
    this.steps.push({ step, ok: false, ms: 0, code });
  }

  get ok(): boolean {
    return this.steps.length > 0 && this.steps.every((s) => s.ok);
  }
}

class StepError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'StepError';
  }
}

/** The 403 and 429 codes a Test hears (the `rate` line); those heard while a step runs can be held, then kept or dropped. */
class HeardCodes {
  readonly codes = new Set<string>();
  private held: Set<string> | null = null;

  add(code: string): void {
    (this.held ?? this.codes).add(code);
  }

  /** Holds the codes heard from now on until the returned function says whether they are kept. */
  hold(): (keep: boolean) => void {
    const held = new Set<string>();
    this.held = held;
    return (keep) => {
      if (this.held === held) this.held = null;
      if (keep) for (const code of held) this.codes.add(code);
    };
  }
}

function endpointOf(pool: StoragePool, member: StorageViewMember): URL | null {
  const details = pool.detailsOf(member.id);
  if (!details) return null;
  if (details.endpoint) return details.endpoint;
  if (member.type === 'ftp') return null;
  try {
    const signing = typeof details.settings['signingRegion'] === 'string' ? (details.settings['signingRegion']) : null;
    return new URL(s3EndpointOf(member.type, details.location as StoredStorageLocation<Exclude<StorageType, 'ftp'>>, signing).endpoint);
  } catch {
    return null;
  }
}

/** A mark this member's earlier Test began to write but did not record (only while it has none). */
function pendingMarkOf(pool: StoragePool, member: StorageViewMember): string | null {
  return member.mark === null ? (pool.detailsOf(member.id)?.pendingMark ?? null) : null;
}

/**
 * The mark a Test writes into a member that has none: the one an earlier Test began to write, or a new one, kept
 * first (`storageMarkPending`) so that a write stopping half way stays this member's (its next Test, its removal).
 */
async function markToWrite(pool: StoragePool, member: StorageViewMember, pending: string | null): Promise<string> {
  if (pending) return pending;
  const mark = randomBytes(16).toString('hex');
  await storageMarkPending(pool.pg, member.id, mark);
  return mark;
}

/** Whether a key is one of this deployment's names in a bucket (variant, probe, mark, this deployment's database backup copy). */
function oursInBucket(name: string, deploymentId: string): boolean {
  return (
    STORAGE_GRAMMAR.s3Variant.test(name) ||
    STORAGE_GRAMMAR.probe.test(name) ||
    parseMarkKey(name) !== null ||
    STORAGE_GRAMMAR.upload.test(name) ||
    STORAGE_GRAMMAR.s3Backup.exec(name)?.[1] === deploymentId
  );
}

async function s3Steps(pool: StoragePool, view: StorageView, member: StorageViewMember, recorder: StepRecorder, heard: HeardCodes, signal: AbortSignal): Promise<{ newMark: string | null; markSeen: boolean; verdict: Record<string, unknown> | null; dedicated: boolean | undefined }> {
  const driver = member.driver!;
  const isPrimary = member.id === view.primaryId;
  const ctx = { signal };
  let newMark: string | null = null;
  let markSeen = false;
  let verdictRecord: Record<string, unknown> | null = null;
  let dedicated: boolean | undefined;

  const connected = await recorder.run('connect', async () => {
    if (member.source === 'env') return true;
    await pool.guard.refreshBlocked();
    const url = endpointOf(pool, member);
    if (!url) throw new StepError('endpoint_refused');
    await pool.guard.resolve(url.hostname, Number(url.port) || (url.protocol === 'https:' ? 443 : 80));
    return true;
  });
  if (!connected) return { newMark, markSeen, verdict: verdictRecord, dedicated };

  const states = await recorder.run('versioning', () => driver.bucketStates(ctx), (value) => {
    const verdict = memberBucketVerdict(member.type, value);
    const words = verdict.buckets.map((b) => b.versioning).filter((v) => v !== 'off');
    return words[0] ?? null;
  });
  const allStates = states ?? (await driver.bucketStates(ctx).catch(() => null));
  if (allStates) {
    const verdict = memberBucketVerdict(member.type, allStates);
    verdictRecord = storedVerdict(verdict, Date.now());
    await pool.recordVerdict(member.id, verdict, Date.now(), { skipSql: true }).catch(() => undefined);
    const lock = verdict.buckets.map((b) => b.objectLock).find((v) => v !== 'off');
    recorder.steps.push({ step: 'objectLock', ok: lock === undefined, ms: 0, ...(lock ? { code: lock } : {}) });
  } else {
    recorder.fail('objectLock', 'versioning_unknown');
  }

  await recorder.run('marks', async () => {
    const pending = pendingMarkOf(pool, member);
    const all = pool.liveMarks(view, await driver.marks(ctx));
    // A mark an earlier Test of this member wrote but did not record is its own (written again below).
    const listed = { ...all, marks: all.marks.filter((m) => !(m.deploymentId === view.deploymentId && m.mark === pending)) };
    // The member's `location_conflict` notice follows this listing: set while another mark is there, cleared once clean.
    await pool.recordPlaceConflict(view, member, listed, Date.now()).catch(() => undefined);
    if (listed.marks.some((m) => m.deploymentId !== view.deploymentId)) throw new StepError('foreign_deployment');
    const others = listed.marks.filter((m) => m.mark !== member.mark);
    if (others.length > 0) throw new StepError('location_taken');
    if (member.mark === null) {
      if (isPrimary) throw new StepError('mark_missing');
      const mark = await markToWrite(pool, member, pending);
      const key = storageMarkKey(view.deploymentId, mark);
      for (const bucket of driver.buckets) await driver.put(bucket, key, new TextEncoder().encode(JSON.stringify({ v: 1 })), { ...ctx, contentType: 'application/json' });
      newMark = mark;
      return true;
    }
    const seen = driver.buckets.every((bucket) => listed.marks.some((m) => m.bucket === bucket && m.mark === member.mark));
    if (!seen) throw new StepError('mark_missing');
    markSeen = true;
    return true;
  });
  const markKey = newMark ? storageMarkKey(view.deploymentId, newMark) : member.mark ? storageMarkKey(view.deploymentId, member.mark) : null;

  const probe = probeName();
  const body = randomBytes(64);
  await recorder.run('places', async () => {
    await driver.put('media', probe, body, { ...ctx, contentType: 'application/octet-stream' });
    if (await seenElsewhere(view, member, probe, signal)) throw new StepError('location_taken');
    return true;
  });

  if (!isPrimary) {
    await recorder.run('dedicated', async () => {
      let clean = true;
      for (const bucket of driver.buckets) {
        const page = await driver.list(bucket, '', null, ctx);
        if (page.items.some((item) => !oursInBucket(item.name, view.deploymentId))) clean = false;
      }
      dedicated = clean;
      if (!pool.detailsOf(member.id)?.everOn) {
        // Before a first turn-on no photo of ours can be there: one of our names is another installation's.
        const photos = await driver.list('media', 'p/', null, ctx);
        if (photos.items.some((item) => STORAGE_GRAMMAR.s3Variant.test(item.name))) throw new StepError('foreign_data');
      }
      return true;
    });
  }

  const written: StorageBucket[] = [];
  await recorder.run('write', async () => {
    for (const bucket of driver.buckets) {
      if (bucket !== 'media') await driver.put(bucket, probe, body, { ...ctx, contentType: 'application/octet-stream' });
      written.push(bucket);
    }
    return true;
  });
  await recorder.run('read', async () => {
    for (const bucket of written) {
      const back = await driver.get(bucket, probe, { ...ctx, maxBytes: 4_096 });
      if (!back || Buffer.compare(Buffer.from(back), body) !== 0) throw new StepError('read_mismatch');
    }
    return true;
  });
  await recorder.run('list', async () => {
    const page = await driver.list('media', 'st-probe/', null, ctx);
    if (!page.items.some((item) => item.name === probe)) throw new StepError('list_unsupported');
    return true;
  });
  await recorder.run('delete', async () => {
    for (const bucket of driver.buckets) await driver.delete(bucket, probe, ctx);
    return true;
  });
  await recorder.run('gone', async () => {
    if (!markKey) throw new StepError('mark_missing');
    for (const bucket of driver.buckets) {
      if ((await driver.head(bucket, probe, ctx)) !== null) throw new StepError('not_proven');
      if ((await driver.head(bucket, markKey, ctx)) === null) throw new StepError('mark_missing');
    }
    return true;
  });
  // The 403s of a step that reads `request_altered` came from the altered requests, not a rate limit: dropped.
  const release = heard.hold();
  await recorder.run('images', () => imageSteps(driver, member, pool.detailsOf(member.id)?.endpoint ?? null, signal));
  release(recorder.steps.at(-1)?.code !== STORAGE_REQUEST_ALTERED);
  return { newMark, markSeen, verdict: verdictRecord, dedicated };
}

/** A 1×1 lossless WebP: the body of the photo-named probe of a plain member (a sealed member's copies are opaque bytes). */
const PROBE_WEBP = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');

function rand16(): string {
  return randomBytes(12).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x').slice(0, 16);
}

/** The calls of the `images` step, by kind (a refused one is checked by the same kind of call on a plain name). */
type ImageCall = 'head' | 'put' | 'get' | 'delete';

/**
 * Whether a 403 of this member may be a rate limit: ArvanCloud answers its rate limit with AccessDenied, whether the
 * member was added as ArvanCloud or its S3 address (`s3.<region>.arvanstorage.ir`) was typed for another type.
 */
export function refusesForRate(type: StorageType, endpoint: URL | null): boolean {
  if (type === 'arvan') return true;
  const host = endpoint?.hostname.toLowerCase().replace(/\.$/, '') ?? '';
  return host === 'arvanstorage.ir' || host.endsWith('.arvanstorage.ir');
}

/**
 * The copy's own calls on a photo-named probe (`st-probe/<ms36>-<rand16>.webp`), in the media bucket, the only
 * one copies write to, with the copy's headers: HEAD while it is missing (404: the copy's first call), PUT, HEAD (its
 * size), GET (its bytes), DELETE, HEAD (404). A CDN or proxy in front of a bucket may treat image names apart (a
 * signed HEAD forwarded as a GET, a rewritten header), which breaks the signature: plain probes pass and every copy
 * is refused; a caching one may also answer for a key the store deleted. Only at a typed address (`typedAddress`:
 * the deployment's own, or one entered for the member; a derived one, R2's or ArvanCloud's own, is the provider's
 * S3 API itself) does the step read `request_altered`:
 * - a HEAD refused (`auth`) while a HEAD of a missing plain name answers 404 at once: such a front may alter only
 *   some HEADs, so no repeat decides it (a key without ListBucket is refused the plain HEAD too and keeps `auth`);
 * - another refusal (a PUT, GET or DELETE; or a HEAD at an ArvanCloud address, `refusesForRate`, whose AccessDenied
 *   may be its rate limit) while the same kind of call on a plain name is answered (a missing one's GET 404 and
 *   DELETE, a PUT of one with the same headers, deleted after), sent once more and refused again: one that does not
 *   repeat is a rate limit and the step goes on with the second answer;
 * - a found answer (2xx) for the probe after its DELETE while a plain twin with the same body and headers, written,
 *   read back (its size and bytes), deleted after it and then proven gone, and the probe still answers: something in
 *   front of the store answers from a copy. A twin that is not read back first (a write seen late) or that stays
 *   readable (a store that keeps deleted keys) keeps `not_proven`.
 * Any other failure keeps its own code. Six calls; a refusal adds one to three, an answer after the DELETE six.
 */
async function imageSteps(driver: StorageDriver, member: StorageViewMember, endpoint: URL | null, signal: AbortSignal): Promise<true> {
  const typedAddress = endpoint !== null;
  const rateLimitedBy403 = refusesForRate(member.type, endpoint);
  const ctx = { signal };
  const key = storageImageProbeKey(Date.now(), rand16());
  const body = member.encrypt ? randomBytes(64) : PROBE_WEBP;
  const putOptions = { ...ctx, ...variantPutOptions(member) };
  const refused = (error: unknown): boolean => {
    const cls = failureCode(member.type, error);
    return cls === 'auth' || cls === 'rate_or_auth';
  };
  /** The same kind of call on a plain name: whether it is answered. */
  const plainAnswers = async (kind: ImageCall): Promise<boolean> => {
    const plain = probeName();
    try {
      switch (kind) {
        case 'head':
          return (await driver.head('media', plain, ctx)) === null;
        case 'get':
          return (await driver.get('media', plain, { ...ctx, maxBytes: 4_096 })) === null;
        case 'delete':
          await driver.delete('media', plain, ctx);
          return true;
        case 'put':
          await driver.put('media', plain, body, putOptions);
          // A probe this misses is taken by the sweep.
          await driver.delete('media', plain, ctx).catch(() => undefined);
          return true;
      }
    } catch {
      return false;
    }
  };
  const call = async <T>(kind: ImageCall, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      if (!typedAddress || !refused(error) || !(await plainAnswers(kind))) throw error;
      // A HEAD refused for its name alone: the front alters it (a repeat it lets through proves nothing). Not where a
      // 403 may be a rate limit: there only a refusal that repeats decides.
      if (kind === 'head' && !rateLimitedBy403 && failureCode(member.type, error) === 'auth') throw new StepError(STORAGE_REQUEST_ALTERED);
      try {
        return await fn();
      } catch (again) {
        if (refused(again)) throw new StepError(STORAGE_REQUEST_ALTERED);
        throw again;
      }
    }
  };
  /**
   * The probe still answers after its DELETE: a plain twin (same body and headers) is written, read back (HEAD: its
   * size; GET: its bytes) and deleted the same way. Gone while the probe still answers → the probe's answer comes from
   * in front of the store. A twin not read back first (its absence after the DELETE then proves no delete), one that
   * answers after its DELETE too, or a call of it that fails, decides nothing (`not_proven`).
   */
  const answeredInFront = async (): Promise<boolean> => {
    const twin = probeName();
    let twinLeft = true;
    try {
      await driver.put('media', twin, body, putOptions);
      if ((await driver.head('media', twin, ctx))?.size !== body.length) return false;
      const back = await driver.get('media', twin, { ...ctx, maxBytes: 4_096 });
      if (!back || Buffer.compare(Buffer.from(back), body) !== 0) return false;
      await driver.delete('media', twin, ctx);
      if ((await driver.head('media', twin, ctx)) !== null) return false;
      twinLeft = false;
    } catch {
      return false;
    } finally {
      // A twin this misses is taken by the sweep.
      if (twinLeft) await driver.delete('media', twin, ctx).catch(() => undefined);
    }
    return (await call('head', () => driver.head('media', key, ctx))) !== null;
  };
  let left = false;
  try {
    if ((await call('head', () => driver.head('media', key, ctx))) !== null) throw new StepError('not_proven');
    // From the PUT on, a failure leaves the probe to delete (the sweep takes one this misses).
    left = true;
    await call('put', () => driver.put('media', key, body, putOptions));
    const stored = await call('head', () => driver.head('media', key, ctx));
    if (stored?.size !== body.length) throw new StepError('copy_size');
    const back = await call('get', () => driver.get('media', key, { ...ctx, maxBytes: 4_096 }));
    if (!back || Buffer.compare(Buffer.from(back), body) !== 0) throw new StepError('read_mismatch');
    await call('delete', () => driver.delete('media', key, ctx));
    if ((await call('head', () => driver.head('media', key, ctx))) !== null) {
      throw new StepError(typedAddress && (await answeredInFront()) ? STORAGE_REQUEST_ALTERED : 'not_proven');
    }
    left = false;
    return true;
  } finally {
    if (left) await driver.delete('media', key, ctx).catch(() => undefined);
  }
}

/**
 * The cross-member probe (D4): a probe written through one member is looked for through every other member whose
 * driver opens (S3 buckets and FTP folders, the deployment store included). Seen anywhere: the same place under
 * another name. A member that does not answer is skipped.
 */
async function seenElsewhere(view: StorageView, member: StorageViewMember, probe: string, signal: AbortSignal): Promise<boolean> {
  for (const other of view.members.values()) {
    if (other.id === member.id || !other.driver) continue;
    for (const bucket of other.driver.buckets) {
      const seen = await other.driver.head(bucket, probe, { signal }).catch(() => null);
      if (seen) return true;
    }
  }
  return false;
}

interface StepsResult {
  newMark: string | null;
  markSeen: boolean;
  verdict: Record<string, unknown> | null;
  dedicated: boolean | undefined;
  certSeen?: string | undefined;
  certPem?: string | undefined;
  listMode?: 'mlsd' | 'list-a' | 'list' | undefined;
}

/** Names directly in an FTP member's folder that are ours. */
const FTP_OWN_FOLDERS = new Set(['p', 'tmp', 'st-probe', 'st-id', 'db']);

function probeName(): string {
  return storageProbeKey(Date.now(), rand16());
}

function tempProbeName(): string {
  return `tmp/${Date.now().toString(36)}-${randomBytes(6).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x').slice(0, 8)}.probe`;
}

/**
 * The FTP Test (D12, D26): connect (the outbound guard), tls (verified, or pinned: the certificate the server
 * presents is read before logging in and must have the pasted fingerprint; it becomes the trust anchor of every
 * connection), login, folder (made, then PWD after CWD must name it, else `location_moved`), marks, places,
 * dedicated (and `foreign_data` before a first turn-on), write (a temporary file and SIZE), rename, renameOver (a
 * second temporary file over the target: DELE then RNTO), read, list (the listing mode), delete (DELE and the D14
 * proof with a known entry, then the folder's RMD), rmd (MKD and RMD of a probe folder).
 */
async function ftpSteps(pool: StoragePool, view: StorageView, member: StorageViewMember, recorder: StepRecorder, signal: AbortSignal): Promise<StepsResult> {
  const out: StepsResult = { newMark: null, markSeen: false, verdict: null, dedicated: undefined };
  const base = member.driver;
  if (!(base instanceof FtpMemberDriver)) {
    recorder.fail('connect', 'no_driver');
    return out;
  }
  const settings = base.settings;
  const isPrimary = member.id === view.primaryId;
  await pool.guard.refreshBlocked().catch(() => undefined);
  let driver = base;
  if (settings.protocol !== 'ftp' && settings.tls === 'pin') {
    // The pin is checked against the certificate the server presents, before any credential is sent.
    const started = performance.now();
    let seen: { pem: string; sha256: string };
    try {
      seen = await base.presentedCertificate(signal);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      const ms = Math.round(performance.now() - started);
      if (error instanceof FtpError && error.verb === 'AUTH') {
        // Connected; the TLS upgrade or its handshake failed.
        recorder.steps.push({ step: 'connect', ok: true, ms });
        recorder.steps.push({ step: 'tls', ok: false, ms: 0, code: error.code });
      } else {
        recorder.steps.push({ step: 'connect', ok: false, ms, code: typeof code === 'string' ? code : 'connection' });
      }
      return out;
    }
    out.certSeen = seen.pem;
    if (seen.sha256 !== settings.certSha256) {
      recorder.steps.push({ step: 'connect', ok: true, ms: Math.round(performance.now() - started) });
      recorder.fail('tls', 'cert_untrusted');
      return out;
    }
    out.certPem = seen.pem;
    driver = base.withAnchor(seen.pem);
  }
  const phases: FtpPhaseReport = (phase, ok, ms, code) => recorder.steps.push({ step: phase, ok, ms, ...(code ? { code } : {}) });
  try {
    await driver.withSession(
      { signal },
      async (session) => {
        const ok = await recorder.run('folder', async () => {
          await session.makeRoot(signal);
          const reply = await session.cwdPwd(driver.root, signal);
          if (!pwdNamesFolder(reply, driver.root)) throw new StepError('location_moved');
          return true;
        });
        if (!ok) return;

        await recorder.run('marks', async () => {
          const pending = pendingMarkOf(pool, member);
          const listing = await session.list('st-id', signal);
          const marks = listing.entries
            .map((e) => (e.dir ? null : parseMarkKey(`st-id/${e.name}`)))
            .filter((m): m is { deploymentId: string; mark: string } => m !== null && !pool.releasedMark(view, m))
            // A mark an earlier Test of this member wrote but did not record is its own (written again below).
            .filter((m) => !(m.deploymentId === view.deploymentId && m.mark === pending));
          await pool.recordPlaceConflict(view, member, { marks: marks.map((m) => ({ bucket: 'folder' as const, ...m })), others: 0 }, Date.now()).catch(() => undefined);
          if (marks.some((m) => m.deploymentId !== view.deploymentId)) throw new StepError('foreign_deployment');
          if (marks.some((m) => m.mark !== member.mark)) throw new StepError('location_taken');
          if (member.mark === null) {
            const mark = await markToWrite(pool, member, pending);
            await ftpWrite(session, storageMarkKey(view.deploymentId, mark), new TextEncoder().encode(JSON.stringify({ v: 1 })), signal);
            out.newMark = mark;
            return true;
          }
          if (!marks.some((m) => m.mark === member.mark)) throw new StepError('mark_missing');
          out.markSeen = true;
          return true;
        });
        const markKey = out.newMark ? storageMarkKey(view.deploymentId, out.newMark) : member.mark ? storageMarkKey(view.deploymentId, member.mark) : null;

        const placeProbe = probeName();
        const body = randomBytes(64);
        await recorder.run('places', async () => {
          await ftpWrite(session, placeProbe, body, signal);
          if (await seenElsewhere(view, member, placeProbe, signal)) throw new StepError('location_taken');
          return true;
        });

        if (!isPrimary) {
          await recorder.run('dedicated', async () => {
            const top = await session.list('', signal);
            out.dedicated = top.entries.every((e) => FTP_OWN_FOLDERS.has(e.name));
            if (!pool.detailsOf(member.id)?.everOn) {
              // Before a first turn-on none of our photos can be here: one of our names is another installation's.
              const days = await session.list('p', signal);
              const day = days.entries.filter((e) => /^[0-9]{8}$/.test(e.name)).map((e) => e.name).sort()[0];
              if (day) {
                const leaves = await session.list(`p/${day}`, signal);
                const leaf = leaves.entries.filter((e) => /^[0-9]{3}$/.test(e.name)).map((e) => e.name).sort()[0];
                if (leaf) {
                  const files = await session.list(`p/${day}/${leaf}`, signal);
                  if (files.entries.some((e) => STORAGE_GRAMMAR.ftpVariant.test(`p/${day}/${leaf}/${e.name}`))) throw new StepError('foreign_data');
                }
              }
            }
            return true;
          });
        }

        const first = randomBytes(64);
        const second = randomBytes(96);
        const temp = tempProbeName();
        const target = probeName();
        await recorder.run('write', async () => {
          await ftpWrite(session, temp, first, signal);
          return true;
        });
        await recorder.run('rename', async () => {
          await session.ensureDir('st-probe', signal);
          await session.rename(temp, target, signal);
          const size = await session.size(target, signal);
          if (size.reply !== 213 || size.size !== first.length) throw new StepError('not_proven');
          return true;
        });
        await recorder.run('renameOver', async () => {
          const over = tempProbeName();
          await ftpWrite(session, over, second, signal);
          // Servers differ on renaming over a file: the target is deleted first, as every write does.
          if ((await session.size(target, signal)).reply === 213) await session.dele(target, signal);
          await session.rename(over, target, signal);
          const size = await session.size(target, signal);
          if (size.reply !== 213 || size.size !== second.length) throw new StepError('not_proven');
          return true;
        });
        await recorder.run('read', async () => {
          const back = await session.retr(target, 4_096, signal);
          if (!back || Buffer.compare(Buffer.from(back), second) !== 0) throw new StepError('read_mismatch');
          return true;
        });
        await recorder.run('list', async () => {
          const listing = await session.list('st-probe', signal);
          out.listMode = listing.mode ?? undefined;
          if (!listing.names.includes(target.slice('st-probe/'.length))) throw new StepError('list_unsupported');
          if (!listing.complete) throw new StepError('list_capped');
          return true;
        });
        await recorder.run('delete', async () => {
          if (!(await ftpMarkAnswers(session, markKey, signal))) throw new StepError('mark_missing');
          const batch = new FtpBatch(session, signal);
          // The places probe is the known entry while the target goes; then it goes too (the folder's RMD proves it).
          if (!(await ftpProveFolder(batch, 'st-probe', [target])).has(target)) throw new StepError('not_proven');
          if (!(await ftpProveFolder(batch, 'st-probe', [placeProbe])).has(placeProbe)) throw new StepError('not_proven');
          if (!(await ftpMarkAnswers(session, markKey, signal))) throw new StepError('mark_missing');
          return true;
        });
        await recorder.run('rmd', async () => {
          const folder = probeName();
          await session.ensureDir('st-probe', signal);
          const made = await session.mkd(folder, signal);
          if (made < 200 || made >= 300) throw new StepError('rmd_failed');
          if ((await session.rmd(folder, signal)) !== 250) throw new StepError('rmd_failed');
          const listing = await session.list('st-probe', signal);
          if (listing.names.includes(folder.slice('st-probe/'.length))) throw new StepError('rmd_failed');
          await session.rmd('st-probe', signal);
          return true;
        });
      },
      'list',
      phases,
    );
  } catch (error) {
    // A failure while connecting was recorded by its phase; a broken connection later fails the step it hit.
    if (!recorder.steps.some((step) => !step.ok)) {
      const code = (error as { code?: unknown }).code;
      recorder.fail('connect', typeof code === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(code) ? code : 'connection');
    }
  } finally {
    if (driver !== base) await driver.close();
  }
  return out;
}

export async function testJob(job: Job, context: JobContext): Promise<TestResult> {
  const data = storageTestDataSchema.parse(job.data);
  const pool = context.services.storage;
  if (!pool) return { outcome: 'skipped' };
  // The member may be new: the pool is read again first (one statement).
  const view = await pool.refresh(true);
  const member = view?.members.get(data.memberId);
  if (!view || !member || member.source === 'retired') return { outcome: 'skipped' };
  const recorder = new StepRecorder();
  const heard = new HeardCodes();
  let answered = false;
  const stop = pool.lanes.listen(member.id, (outcome: StorageCallOutcome) => {
    if (outcome.cls === 'ok') answered = true;
    if ((outcome.status === 403 || outcome.status === 429) && outcome.code && /^[A-Za-z]{1,64}$/.test(outcome.code)) heard.add(outcome.code.toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 48));
  });
  const holder = pool.lanes.holder();
  const deadline = runDeadline(STORAGE_DEADLINES.testMs, pool.shutdownSignal);
  let extra: StepsResult = { newMark: null, markSeen: false, verdict: null, dedicated: undefined };
  let held = false;
  try {
    if (member.source === 'unreadable') recorder.fail('connect', 'unreadable');
    else if (!member.driver) recorder.fail('connect', 'endpoint_refused');
    else {
      held = await pool.lanes.acquirePermitWait(member.id, holder, member.concurrency, { timeoutMs: SEMAPHORE_TEST_WAIT_MS, signal: deadline.signal });
      if (!held) recorder.fail('connect', 'member_busy');
      // The Test's calls (this member's and the places probe's through the others) never report to a breaker: a
      // failing Test leaves every breaker as it was; a passing one closes this member's below.
      else if (member.kind === 's3') extra = await pool.lanes.asTest(() => s3Steps(pool, view, member, recorder, heard, deadline.signal));
      else extra = await pool.lanes.asTest(() => ftpSteps(pool, view, member, recorder, deadline.signal));
    }
  } finally {
    stop();
    deadline.dispose();
    if (held) await pool.lanes.releasePermit(member.id, holder);
  }
  recorder.steps.push({ step: 'rate', ok: true, ms: 0 });
  const passed = recorder.ok;
  const rateCodes = heard.codes;
  const lastTest = {
    at: Date.now(),
    ok: passed,
    settingsVersion: member.settingsVersion,
    steps: recorder.steps,
    ...(rateCodes.size > 0 ? { rateCodes: [...rateCodes].slice(0, 10) } : {}),
    ...(extra.dedicated !== undefined ? { dedicated: extra.dedicated } : {}),
    ...(extra.listMode ? { listMode: extra.listMode } : {}),
  };
  const recorded = await storageTestRecorded(pool.pg, {
    memberId: member.id,
    lastTest,
    settingsVersion: member.settingsVersion,
    passed,
    newMark: extra.newMark,
    markSeen: extra.markSeen,
    bucketVerdict: extra.verdict,
    ...(extra.certSeen !== undefined ? { certSeen: extra.certSeen } : {}),
    // A pinned member's anchor: the certificate the pasted fingerprint matched (kept until another one matches).
    ...(extra.certPem !== undefined ? { certPem: extra.certPem } : {}),
    answered: answered && member.source !== 'unreadable',
  });
  if (passed) await pool.lanes.breaker.close(member.id).catch(() => undefined);
  if (recorded.bumped) {
    await pool.announce().catch((error: unknown) => context.log.warn({ err: error }, 'storage: cfg:v not moved after a Test'));
    await pool.refresh(true);
  }
  context.log.info({ memberId: member.id, ok: passed, failed: recorder.steps.filter((s) => !s.ok).map((s) => `${s.step}:${s.code ?? ''}`) }, 'storage: Test');
  return { outcome: 'tested', ok: passed, steps: recorder.steps };
}
