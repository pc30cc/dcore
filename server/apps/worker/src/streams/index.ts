import { isDataError, isTransientDatabaseError } from '@app/db';
import { idTime } from '@app/shared';
import { createKeys, parseLikeEntry, parseMessageEntry, StreamEntryError } from '@app/shared/server';
import type { WorkerConfig } from '../config.js';
import type { JobContext } from '../queues/types.js';
import type { ConsumerDefinition } from '../worker.js';
import type { ErrorKind } from './consumer.js';
import { likeBatchHandler } from './likes.js';
import { matchEntryHandler } from './matches.js';
import { messageBatchHandler } from './messages.js';
import { isMissingPartition, outsideEntries } from './partitions.js';

/** The consumer group of the write-behind streams. */
export const WRITE_BEHIND_GROUP = 'pg';

/** A write-behind entry delivered more often than this is logged as an error on every further delivery. */
export const WRITE_BEHIND_ALERT_DELIVERIES = 10;

/**
 * What a write-behind handler's failure means: PostgreSQL unreachable or
 * refusing connections is an outage (wait, give nothing up); a row that
 * found no partition of a registered parent is retried (the partition is
 * made: `./partitions.ts`); a malformed entry, or a row the database
 * refuses for its data (class 22 or 23), can never be written (dead-letter
 * it); anything else is retried.
 */
export function classifyWriteBehindError(error: unknown): ErrorKind {
  if (isTransientDatabaseError(error)) return 'unavailable';
  if (isMissingPartition(error)) return 'failed';
  if (error instanceof StreamEntryError || isDataError(error)) return 'rejected';
  return 'failed';
}

/** One statement that succeeds once PostgreSQL takes work again. */
export async function probeDatabase(context: JobContext): Promise<void> {
  await context.services.pg.query('SELECT 1');
}

/**
 * The stream consumers every worker runs (unless STREAMS_ENABLED is off):
 * `wb:like` and `wb:msg` in batch mode (one INSERT per batch of up to 500,
 * 250 ms linger, their watermarks kept) and `wb:match` one entry at a time
 * (a few handlers at once: matches are rare, and each waits out a short
 * grace).
 *
 * None ever dead-letters an entry for its delivery count alone (a like, a
 * message or a match is user data; one that keeps failing is logged as an
 * error on each delivery past {@link WRITE_BEHIND_ALERT_DELIVERIES}), and a
 * database outage only pauses them. A like or a message whose row no
 * partition will ever take (`outside`, checked after five deliveries) is
 * dead-lettered. Dead letters keep no like comment and no message body.
 * Each keeps its stream's record (`ops:wb:<stream>`: `./record.ts`), which
 * the alert checks read.
 */
export function defaultConsumers(config: WorkerConfig): ConsumerDefinition[] {
  if (!config.streams.enabled) return [];
  const keys = createKeys(config.redis.keyPrefix);
  const failures = {
    classify: classifyWriteBehindError,
    probe: probeDatabase,
    maxDeliveries: 0,
    alertDeliveries: WRITE_BEHIND_ALERT_DELIVERIES,
    redactFields: ['c'],
  } as const;
  return [
    {
      kind: 'batch',
      stream: keys.stream('like'),
      group: WRITE_BEHIND_GROUP,
      deadLetterStream: keys.streamDead('like'),
      watermarkKey: keys.streamWatermark('like'),
      recordKey: keys.opsWriteBehind('like'),
      ...failures,
      waiting: isMissingPartition,
      outside: (entries, context) => outsideEntries(context, 'likes', entries, (fields) => idTime(parseLikeEntry(fields).id).getTime()),
      handler: (entries, context) => likeBatchHandler(context)(entries),
    },
    {
      kind: 'batch',
      stream: keys.stream('msg'),
      group: WRITE_BEHIND_GROUP,
      deadLetterStream: keys.streamDead('msg'),
      watermarkKey: keys.streamWatermark('msg'),
      recordKey: keys.opsWriteBehind('msg'),
      ...failures,
      waiting: isMissingPartition,
      outside: (entries, context) => outsideEntries(context, 'messages', entries, (fields) => idTime(parseMessageEntry(fields).id).getTime()),
      // A dead letter keeps no message body.
      redactFields: ['b'],
      handler: (entries, context) => messageBatchHandler(context)(entries),
    },
    {
      stream: keys.stream('match'),
      group: WRITE_BEHIND_GROUP,
      deadLetterStream: keys.streamDead('match'),
      recordKey: keys.opsWriteBehind('match'),
      startId: '0',
      concurrency: 8,
      blockMs: 2_000,
      ...failures,
      handler: (entry, context) => matchEntryHandler(context)(entry),
    },
  ];
}

export * from './batch.js';
export * from './likes.js';
export * from './matches.js';
export * from './messages.js';
export * from './partitions.js';
export * from './record.js';
