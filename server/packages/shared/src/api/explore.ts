import { z } from 'zod';
import { exploreKinds } from '../appConfig.js';
import { cursorSchema } from '../pagination.js';
import { entitlementFeatureKeys, profileCardSchema, timeSchema } from './common.js';

/**
 * Explore (`GET /v1/explore`, `GET /v1/explore/{tab}`): lists beside the
 * deck, defined in the panel (`explore.tabs`). The tab list says each tab's
 * kind and name in the request's language; a tab the plan does not cover is
 * `locked` with the feature that opens it. A `visitors` tab is the profile
 * views list (`GET /v1/views`), never asked for here. A `collection` tab is
 * listed only while there is a collection this week: it carries the
 * collection's name and `until`, when it stops being this week's.
 */

export const exploreTabSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{1,23}$/),
  kind: z.enum(exploreKinds),
  label: z.string().min(1),
  locked: z.literal(true).optional(),
  /** The plan feature the tab needs (set with `locked`, and on an open tab that needs one). */
  feature: z.enum(entitlementFeatureKeys).optional(),
  /** A collection tab only: the end of the ISO week, or of the collection's last day when that is earlier. */
  until: timeSchema.optional(),
});
export type ExploreTab = z.infer<typeof exploreTabSchema>;

export const exploreTabsSchema = z.object({ tabs: z.array(exploreTabSchema) });
export type ExploreTabs = z.infer<typeof exploreTabsSchema>;

export const EXPLORE_PAGE_MAX = 30;

export const exploreParamsSchema = z.object({ tab: z.string().regex(/^[a-z][a-z0-9_]{1,23}$/) });

export const exploreQuerySchema = z.object({
  cursor: cursorSchema.optional(),
  limit: z.coerce.number().int().min(1).max(EXPLORE_PAGE_MAX).default(20),
});

/**
 * One page of a tab, best first. The list is prepared by the worker and kept
 * a few minutes; while it is being prepared the page is empty with
 * `building: true` (ask again shortly). `nextCursor` is absent at the end of
 * the list; a cursor from an older list ends the paging.
 */
export const explorePageSchema = z.object({
  cards: z.array(profileCardSchema),
  nextCursor: cursorSchema.optional(),
  building: z.literal(true).optional(),
});
export type ExplorePage = z.infer<typeof explorePageSchema>;
