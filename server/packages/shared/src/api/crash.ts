import { z } from 'zod';
import { crashKind } from '../codes.js';
import { CRASH_BUILD_MAX, CRASH_STACK_MAX } from '../crash.js';
import { appStoreNameSchema, timeSchema } from './common.js';

/** A described detail: one that does not fit is left out, and the report still counts. */
const detail = z.string().max(200).optional().catch(undefined);
const count = z.number().int().min(0).max(100_000_000).optional().catch(undefined);

/**
 * `POST /v1/events/crash` (no sign-in): the app ended, or stopped answering.
 *
 * Nothing here names a person, a session or an installed app, and a key the
 * shape does not know (a message, an id) is dropped before anything reads
 * it. `stack` is class and method names with line numbers, one frame a line,
 * as `StackTraceElement.toString()` writes them, each cause under a
 * `Caused by: <class>` line; the server reads it line by line and drops
 * whatever is not a class name or a frame (`cleanStack`).
 */
export const crashReportBodySchema = z.object({
  kind: crashKind.schema,
  /** The version code; below the ceiling, so a fault can always be said to be solved in a newer one. */
  build: z.number().int().min(1).max(CRASH_BUILD_MAX - 1),
  /** The version name (`1.4.0`). */
  buildName: detail,
  store: appStoreNameSchema,
  /** `Build.VERSION.RELEASE`. */
  osVersion: detail,
  /** `Build.MANUFACTURER` and `Build.MODEL`. */
  maker: detail,
  model: detail,
  /** The phone's free memory in MB, and whether Android called it low. */
  freeMemoryMb: count,
  lowMemory: z.boolean().default(false),
  /** How long the app had been open. */
  openSeconds: count,
  /** The app's own name of the screen, one Latin word. */
  screen: detail,
  /** When it happened (absent, in the future or over a month old: now). */
  at: timeSchema.optional().catch(undefined),
  /** Empty when Android gave none (an app ended for want of memory). */
  stack: z.string().max(CRASH_STACK_MAX),
});
export type CrashReportBody = z.infer<typeof crashReportBodySchema>;
