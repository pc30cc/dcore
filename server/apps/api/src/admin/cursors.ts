import { decodeCursor, encodeCursor } from '@app/shared';
import { z } from 'zod';
import { HttpProblem } from '../lib/problem.js';

/**
 * The keys of the admin lists' cursors: a small object encoded by
 * `encodeCursor`, read back against its schema; a cursor that does not
 * decode, or is another list's, is a 400 at `/cursor`.
 */

/**
 * A cursor's time to the microsecond (`2026-11-30T10:00:00.123456Z`), as the
 * time-ordered lists write it: a real UTC time, so a hand-made one is a 400
 * at `/cursor`, never a cast error of the statement.
 */
export const exactTimeKeySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/)
  .refine((at) => {
    const millis = `${at.slice(0, 23)}Z`;
    const ms = Date.parse(millis);
    return !at.startsWith('0000') && Number.isFinite(ms) && new Date(ms).toISOString() === millis;
  });

export function readCursorKey<S extends z.ZodType>(schema: S, cursor: string | undefined): z.output<S> | null {
  if (cursor === undefined) return null;
  const key = decodeCursor(schema, cursor);
  if (key === null) throw badCursor();
  return key;
}

export function badCursor(): HttpProblem {
  return new HttpProblem('validation_failed', {
    detail: 'The cursor is not valid.',
    errors: [{ in: 'query', pointer: '/cursor', code: 'invalid', message: 'not a cursor of this list' }],
  });
}

/** A page of `rows` read with `limit + 1`, the next cursor from the last row shown. */
export function pageOf<R, T>(rows: readonly R[], limit: number, map: (row: R) => T, keyOf: (row: R) => unknown): { items: T[]; nextCursor: string | null } {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { items: page.map(map), nextCursor: rows.length > limit && last !== undefined ? encodeCursor(keyOf(last)) : null };
}

export { fieldInvalid } from './problems.js';
