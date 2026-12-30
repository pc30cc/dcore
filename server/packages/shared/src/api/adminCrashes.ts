import { z } from 'zod';
import { crashKind } from '../codes.js';
import { CRASH_BUILD_MAX } from '../crash.js';
import { pageQuerySchema, pageSchema } from '../pagination.js';
import { adminRefSchema } from './adminUsers.js';
import { appStoreNameSchema, dateSchema, idSchema, timeSchema } from './common.js';

/**
 * The admin panel's crashes (`/v1/admin/system/crashes`, `system.read`; a
 * fault marked solved needs `system.write` and, while the deployment
 * requires one, the second factor). A fault is the reports that share their
 * kind and top frames; nothing on this wire is about a person.
 */

const int = z.number().int().nonnegative();
const build = z.number().int().min(1).max(CRASH_BUILD_MAX);

/** A fault is new for this long after its first report, or after it came back. */
export const CRASH_NEW_FOR_MS = 7 * 86_400_000;
/** Builds, days and values of one kind (phones, screens) a page lists at most. */
export const CRASH_LIST_BUILDS = 20;
export const CRASH_LIST_DAYS = 14;
export const CRASH_FAULT_BUILDS = 50;
export const CRASH_FAULT_DAYS = 30;
export const CRASH_FAULT_VALUES = 10;

/**
 * `open`: nobody said it is solved. `returned`: a build it was said to be
 * solved in reports it. `solved`: no such build does.
 */
export const crashFaultStates = ['open', 'returned', 'solved'] as const;
export type CrashFaultState = (typeof crashFaultStates)[number];

/** `state`: `open` holds the returned ones too. `build`: the faults that build reported, by its own reports. */
export const adminCrashesQuerySchema = pageQuerySchema.extend({
  build: z.coerce.number().int().min(1).max(CRASH_BUILD_MAX).optional(),
  kind: crashKind.schema.optional(),
  state: z.enum(['open', 'solved', 'all']).default('open'),
});
export type AdminCrashesQuery = z.infer<typeof adminCrashesQuerySchema>;

export const adminCrashFaultSchema = z.object({
  id: idSchema,
  kind: crashKind.schema,
  /** The class of the error; null: none was named (the app did not answer, or was ended). */
  error: z.string().nullable(),
  /** The frame it is named after, or the screen (one word) when the reports carry no frame; null: neither. */
  place: z.string().nullable(),
  /** Every report since the first; with `build`, that build's. */
  reports: int,
  /** UTC days with a report, and phone models (at most 100 are told apart). */
  days: int,
  phones: int,
  firstSeenAt: timeSchema,
  lastSeenAt: timeSchema,
  firstBuild: build,
  lastBuild: build,
  /** The reports of `lastBuild`. */
  lastBuildReports: int,
  state: z.enum(crashFaultStates),
  /** The build it was said to be solved in; null while open. */
  solvedBuild: build.nullable(),
});
export type AdminCrashFault = z.infer<typeof adminCrashFaultSchema>;

/** The first page's figures: the newest builds that reported anything, and every fault's reports of the last days (today last). */
export const adminCrashOverviewSchema = z.object({
  /** `crash.reports`: whether reports are taken now, and the days a fault stays after its last one. */
  enabled: z.boolean(),
  keepDays: int,
  builds: z.array(z.object({ build, name: z.string(), faults: int, reports: int })).max(CRASH_LIST_BUILDS),
  days: z.array(z.object({ day: dateSchema, reports: int })).length(CRASH_LIST_DAYS),
});
export type AdminCrashOverview = z.infer<typeof adminCrashOverviewSchema>;

export const adminCrashesPageSchema = pageSchema(adminCrashFaultSchema).extend({ overview: adminCrashOverviewSchema.optional() });
export type AdminCrashesPage = z.infer<typeof adminCrashesPageSchema>;

const counted = z.object({ value: z.string(), reports: int });

/** One kept stack and the phone it came from; null: the app did not say. */
export const adminCrashSampleSchema = z.object({
  id: idSchema,
  happenedAt: timeSchema,
  build,
  buildName: z.string(),
  store: appStoreNameSchema,
  phone: z.string().nullable(),
  android: z.string().nullable(),
  screen: z.string().nullable(),
  freeMemoryMb: int.nullable(),
  lowMemory: z.boolean(),
  openSeconds: int.nullable(),
  /** Empty: the report carried no frame. */
  stack: z.string(),
});
export type AdminCrashSample = z.infer<typeof adminCrashSampleSchema>;

export const adminCrashDetailSchema = adminCrashFaultSchema.extend({
  /** Reports of phones that were short of memory. */
  lowMemory: int,
  solvedAt: timeSchema.nullable(),
  /** Null while open, and when that admin's account is gone. */
  solvedBy: adminRefSchema.nullable(),
  returnedAt: timeSchema.nullable(),
  /** The newest build first. */
  builds: z.array(z.object({ build, name: z.string(), reports: int, lastSeenAt: timeSchema })).max(CRASH_FAULT_BUILDS),
  /** The last days, today last. */
  dayReports: z.array(z.object({ day: dateSchema, reports: int })).length(CRASH_FAULT_DAYS),
  /** The most reported first; an empty value stands for every one past the 100 told apart. */
  where: z.object({
    phones: z.array(counted).max(CRASH_FAULT_VALUES),
    androids: z.array(counted).max(CRASH_FAULT_VALUES),
    screens: z.array(counted).max(CRASH_FAULT_VALUES),
    stores: z.array(z.object({ value: appStoreNameSchema, reports: int })),
  }),
  /** The newest first. */
  samples: z.array(adminCrashSampleSchema),
});
export type AdminCrashDetail = z.infer<typeof adminCrashDetailSchema>;

export const adminCrashParamsSchema = z.object({ id: idSchema });

/** `PUT …/{id}/solved`: solved in this build (a report of it, or of a newer one, brings the fault back); null: open again. */
export const adminCrashSolveSchema = z.strictObject({ build: build.nullable() });
export type AdminCrashSolve = z.infer<typeof adminCrashSolveSchema>;
export const adminCrashSolvedSchema = z.object({ fault: adminCrashFaultSchema });
export type AdminCrashSolved = z.infer<typeof adminCrashSolvedSchema>;
