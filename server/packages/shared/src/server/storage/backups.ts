import { createHash } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import type { StreamedBody } from '../clients/s3.js';

/** A backup file is never read more than this much at a time. */
export const BACKUP_READ_BYTES = 64 * 1024;
/** The slowest a store may take a streamed body (bytes per second) before the call's own time limit ends it. */
export const BACKUP_MIN_BYTES_PER_SECOND = 128 * 1024;

/**
 * The local file could not be read as listed (opened, its size, a read): the member is not at fault, so no breaker,
 * health record or slow share hears of it. Its code names no path.
 */
export class LocalReadError extends Error {
  readonly code = 'local_read';

  constructor(readonly errno: string) {
    super('the local backup file could not be read');
    this.name = 'LocalReadError';
  }
}

export function isLocalRead(error: unknown): error is LocalReadError {
  return error instanceof LocalReadError;
}

function localReadOf(error: unknown): LocalReadError {
  if (error instanceof LocalReadError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  return new LocalReadError(typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(code) ? code : 'unknown');
}

/** A local file of a known size whose byte ranges are read in chunks of at most {@link BACKUP_READ_BYTES}. */
export interface StorageFileSource {
  readonly size: number;
  /** The bytes from `start` (inclusive) to `end` (exclusive), in order; a failed read throws {@link LocalReadError}. */
  read(start: number, end: number): AsyncIterable<Uint8Array>;
  /** The read of this source that failed, if one did (a call that broke while sending it is the file's fault, not the member's). */
  readonly failure: LocalReadError | null;
}

/** A source over one open handle; `close` gives the handle back. */
export interface OpenedFileSource extends StorageFileSource {
  close(): Promise<void>;
}

/**
 * Opens a backup file once: its handle's size (`fstat`) must be the size it was listed with, and every range is read
 * from that handle by position, so a file renamed or replaced meanwhile is never mixed in. The caller closes it.
 */
export async function openBackupFile(path: string, size: number): Promise<OpenedFileSource> {
  if (!Number.isSafeInteger(size) || size < 0) throw new RangeError('a file has a whole size');
  let handle: FileHandle;
  try {
    handle = await open(path, 'r');
  } catch (error) {
    throw localReadOf(error);
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== size) throw new LocalReadError('ESIZE');
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw localReadOf(error);
  }
  let failure: LocalReadError | null = null;
  let closed = false;
  const fail = (error: unknown): never => {
    failure ??= localReadOf(error);
    throw failure;
  };
  async function* chunks(start: number, end: number): AsyncIterable<Uint8Array> {
    let at = start;
    while (at < end) {
      const length = Math.min(BACKUP_READ_BYTES, end - at);
      const buffer = Buffer.allocUnsafe(length);
      let read = 0;
      try {
        ({ bytesRead: read } = await handle.read(buffer, 0, length, at));
      } catch (error) {
        fail(error);
      }
      // The file is shorter than its handle said: it changed under us.
      if (read === 0) fail(new LocalReadError('ESHORT'));
      at += read;
      yield buffer.subarray(0, read);
    }
  }
  return {
    size,
    get failure() {
      return failure;
    },
    read(start: number, end: number): AsyncIterable<Uint8Array> {
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > size || start > end) throw new RangeError('not a range of the file');
      if (closed) fail(new LocalReadError('ECLOSED'));
      return chunks(start, end);
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      await handle.close().catch(() => undefined);
    },
  };
}

/**
 * A range of a source as a body S3 signs: one pass reads it to hash it, and every request that sends it reads it
 * again (never held whole in memory). A range that does not read back to its length is a {@link LocalReadError}.
 */
export async function streamedRange(source: StorageFileSource, start: number, end: number): Promise<StreamedBody> {
  const hash = createHash('sha256');
  let read = 0;
  for await (const chunk of source.read(start, end)) {
    if (chunk.length > BACKUP_READ_BYTES) throw new RangeError('a chunk is larger than a read');
    hash.update(chunk);
    read += chunk.length;
  }
  if (read !== end - start) throw new LocalReadError('ESHORT');
  return { size: end - start, sha256: hash.digest('hex'), open: () => source.read(start, end) };
}

/** A call that sends `bytes`: the member's own time limit, and a second per 128 KiB on top. */
export function streamTimeoutMs(baseMs: number, bytes: number): number {
  return baseMs + Math.ceil(bytes / BACKUP_MIN_BYTES_PER_SECOND) * 1_000;
}
