import type { SocialHome } from '@app/db';
import {
  SOCIAL_LIMITS,
  socialPurposeIds,
  wireTime,
  type AppConfig,
  type Locale,
  type SocialCard,
  type SocialConfig,
  type SocialPlan,
} from '@app/shared';
import { cellCentre, cellIdToHex, haversineKm, hexToCellId, holdsContactDetails, parentCell, shownDistance, type CardSource, type LatLng } from '@app/shared/server';
import type { Redis } from 'ioredis';
import { HttpProblem } from '../lib/problem.js';
import { renderCard, type CardRenderer } from './cards.js';

/**
 * Social mode beside the routes: the config document's part, the purposes'
 * labels, a social card, and the map read from the worker's snapshot
 * (`socmap:*`, kv-cache, `social-map` every 5 minutes): the same counts for
 * every viewer, less the people who have hidden the viewer's number; a
 * number per cell and never a person.
 */

export type SocialSettings = AppConfig['social.settings'];
type Purpose = SocialSettings['purposes'][number];

/**
 * A new social text (a plan's title or note, a plan's join message; the
 * social line when it changes, see `PUT /v1/me/social`) that holds contact
 * details ({@link holdsContactDetails}: a link, a contact, a card number or
 * an IBAN; money words are let through) is refused: 422 `line_rejected` with
 * `reason` `contact`, its field named by `pointer` in the body.
 */
export function refuseSocialContact(text: string | null | undefined, pointer: string, message: string): void {
  if (!text || !holdsContactDetails(text)) return;
  throw socialContactProblem(pointer, message);
}

/** The refusal of {@link refuseSocialContact}. */
export function socialContactProblem(pointer: string, message: string): HttpProblem {
  return new HttpProblem('line_rejected', { detail: message, errors: [{ in: 'body', pointer, code: 'contact', message }], extensions: { reason: 'contact' } });
}

/** A purpose's label in `locale`, else English, else the first one given. */
export function purposeLabel(purpose: Purpose, locale: Locale): string {
  return purpose.label[locale] ?? purpose.label.en ?? Object.values(purpose.label).find((l) => l !== undefined) ?? String(purpose.id);
}

/** The ids of the purposes offered now. */
export function enabledPurposeIds(settings: SocialSettings): Set<number> {
  return new Set(settings.purposes.filter((p) => p.enabled).map((p) => p.id));
}

/** Plans are open: their switch and social mode's both on. */
export function socialPlansOpen(settings: SocialSettings): boolean {
  return settings.enabled && settings.plans.enabled;
}

/**
 * `GET /v1/config`'s `social`: the enabled purposes in the document's
 * language, the map only with a tiles template, and `plans` true only while
 * plans are open (their switch with social mode's).
 */
export function socialConfigOf(settings: SocialSettings, locale: Locale): SocialConfig {
  return {
    enabled: settings.enabled,
    purposes: settings.purposes.filter((p) => p.enabled).map((p) => ({ id: p.id, label: purposeLabel(p, locale) })),
    map: settings.map ? { tiles: settings.map.tiles, attribution: settings.map.attribution, maxZoom: settings.map.max_zoom } : null,
    plans: socialPlansOpen(settings),
  };
}

export interface SocialCardExtras {
  /** km between the two cell centres; null: no distance (either side hides it, or no place). */
  km: number | null;
  /** The purposes' bit set. */
  purposes: number;
  line: string | null;
  wavedAtYou: boolean;
}

/** Someone in social mode as a list shows them: never a birth date, a cell or a position; only the purposes offered now. */
export function renderSocialCard(
  deps: CardRenderer,
  offered: ReadonlySet<number>,
  userId: string,
  card: CardSource,
  extras: SocialCardExtras,
  locale: Locale,
): SocialCard {
  const full = renderCard(deps, userId, card, { km: extras.km }, locale);
  return {
    id: full.id,
    name: full.name,
    ...(full.age !== undefined ? { age: full.age } : {}),
    verified: full.verified,
    photos: full.photos.slice(0, 3),
    ...(full.city ? { city: full.city } : {}),
    ...(full.traveling ? { traveling: true as const } : {}),
    ...(full.distance ? { distance: full.distance } : {}),
    purposes: socialPurposeIds(extras.purposes).filter((id) => offered.has(id)),
    ...(extras.line ? { line: extras.line } : {}),
    ...(extras.wavedAtYou ? { wavedAtYou: true as const } : {}),
  };
}

/** A plan as a page shows it, before its host's card is drawn. */
export interface SocialPlanView {
  id: string;
  hostId: string;
  /** km to the host's cell centre; null: none. */
  hostKm: number | null;
  hostPurposes: number;
  hostLine: string | null;
  purpose: number;
  title: string;
  note: string | null;
  startsAtMs: number;
  cityId: number | null;
  /** km to the plan's cell centre; null: none. */
  km: number | null;
  capacity: number;
  going: number;
  status: SocialPlan['status'];
  mine?: boolean | undefined;
  myRequest?: SocialPlan['myRequest'];
  pending?: number | undefined;
}

/**
 * A plan as its viewer reads it: the host as a social card, the plan's own
 * city (of the cell it was posted in) and rounded distance between cell
 * centres, never shown while the viewer or the host hides distances.
 */
export function renderSocialPlan(
  deps: CardRenderer,
  offered: ReadonlySet<number>,
  plan: SocialPlanView,
  card: CardSource,
  hidesDistance: boolean,
  locale: Locale,
): SocialPlan {
  const host = renderSocialCard(
    deps,
    offered,
    plan.hostId,
    card,
    { km: hidesDistance ? null : plan.hostKm, purposes: plan.hostPurposes, line: plan.hostLine, wavedAtYou: false },
    locale,
  );
  const city = plan.cityId !== null ? deps.cities.get(plan.cityId) : undefined;
  const showDistance = !hidesDistance && card.hd !== true && plan.km !== null && Number.isFinite(plan.km) && plan.km >= 0;
  return {
    id: plan.id,
    host,
    purpose: plan.purpose,
    title: plan.title,
    ...(plan.note ? { note: plan.note } : {}),
    startsAt: wireTime(plan.startsAtMs),
    ...(city ? { city: { id: city.id, name: deps.cities.nameOf(city, locale) } } : {}),
    ...(showDistance ? { distance: shownDistance(plan.km!) } : {}),
    capacity: plan.capacity,
    going: plan.going,
    status: plan.status,
    ...(plan.mine ? { mine: true as const } : {}),
    ...(plan.myRequest ? { myRequest: plan.myRequest } : {}),
    ...(plan.pending !== undefined ? { pending: plan.pending } : {}),
  };
}

// ─── The map ──────────────────────────────────────────────────────────────

export interface Bbox {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** `w,s,e,n` in degrees, west below east and south below north; null when the box is not one. */
export function parseBbox(text: string): Bbox | null {
  const parts = text.split(',').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [west, south, east, north] = parts as [number, number, number, number];
  if (west < -180 || east > 180 || south < -90 || north > 90) return null;
  if (!(west < east) || !(south < north)) return null;
  return { west, south, east, north };
}

/** The resolution a box is answered at, by its diagonal: over 400 km r3, over 40 km r5, else r7. */
export function mapResolution(box: Bbox): 3 | 5 | 7 {
  const diagonal = haversineKm({ lat: box.south, lng: box.west }, { lat: box.north, lng: box.east });
  if (diagonal > 400) return 3;
  if (diagonal > 40) return 5;
  return 7;
}

export function inBox(box: Bbox, point: LatLng, marginKm = 0): boolean {
  const dLat = marginKm / 111;
  const cos = Math.max(0.05, Math.cos((point.lat * Math.PI) / 180));
  const dLng = dLat / cos;
  return point.lat >= box.south - dLat && point.lat <= box.north + dLat && point.lng >= box.west - dLng && point.lng <= box.east + dLng;
}

/** A resolution-3 cell's children reach past its centre by at most about this (its circumradius, with room). */
const R3_REACH_KM = 160;

export interface MapCell {
  id: string;
  lat: number;
  lng: number;
  count: number;
}

const round = (n: number) => Math.round(n * 1e5) / 1e5;

function counted(hash: Record<string, string>): [string, number][] {
  return Object.entries(hash)
    .map(([cell, n]): [string, number] => [cell, Number(n)])
    .filter(([, n]) => Number.isInteger(n) && n > 0);
}

/**
 * The map of a box from the snapshot: the resolution-3 index, then (for r5
 * and r7) the hashes of the r3 cells whose children may lie in the box, in
 * one pipeline. Cells whose centre is in the box, the most populated first,
 * at most `SOCIAL_LIMITS.mapCells`. No snapshot yet: no cells. `without`
 * holds the r7 cell of each person not to count.
 */
export async function readSocialMap(
  cache: Redis,
  keys: { socialMapIndex(): string; socialMapCells(r3: string, res?: 5 | 7): string },
  box: Bbox,
  res: 3 | 5 | 7,
  without: readonly string[] = [],
): Promise<MapCell[]> {
  const index = counted(await cache.hgetall(keys.socialMapIndex()));
  let cells: [string, number][];
  if (res === 3) {
    cells = index;
  } else {
    const near = index.filter(([cell]) => validCentre(cell, box, R3_REACH_KM));
    if (near.length === 0) return [];
    const pipeline = cache.pipeline();
    for (const [r3] of near) pipeline.hgetall(keys.socialMapCells(r3, res));
    const replies = (await pipeline.exec()) ?? [];
    cells = [];
    for (const [error, hash] of replies) {
      if (error) throw error;
      cells.push(...counted((hash ?? {}) as Record<string, string>));
    }
  }
  const fewer = new Map<string, number>();
  for (const person of without) {
    const cell = cellIdToHex(parentCell(hexToCellId(person), res));
    fewer.set(cell, (fewer.get(cell) ?? 0) + 1);
  }
  const shown: MapCell[] = [];
  for (const [cell, all] of cells) {
    const count = all - (fewer.get(cell) ?? 0);
    const centre = count > 0 ? centreOf(cell) : null;
    if (centre && inBox(box, centre)) shown.push({ id: cell, lat: round(centre.lat), lng: round(centre.lng), count });
  }
  shown.sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : 1));
  return shown.slice(0, SOCIAL_LIMITS.mapCells);
}

function centreOf(hex: string): LatLng | null {
  try {
    return cellCentre(hexToCellId(hex));
  } catch {
    return null;
  }
}

function validCentre(hex: string, box: Bbox, marginKm: number): boolean {
  const centre = centreOf(hex);
  return centre !== null && inBox(box, centre, marginKm);
}

/** What a person's own map needs beside the snapshot, as `keys.socialHome` keeps it. */
export interface OwnMap {
  /** The resolution-5 cell the map opens at; null: no place. */
  home: string | null;
  /** The resolution-7 cells of the people not counted to this person. */
  without: string[];
}

export function ownMapOf(home: SocialHome): OwnMap {
  return { home: home.cell === null ? null : cellIdToHex(parentCell(home.cell, 5)), without: home.hiderCells.map((cell) => cellIdToHex(cell)) };
}

export function encodeOwnMap(own: OwnMap): string {
  return `${own.home ?? '-'}${own.without.length > 0 ? `|${own.without.join(',')}` : ''}`;
}

export function decodeOwnMap(stored: string): OwnMap {
  const [home, without] = stored.split('|');
  return { home: !home || home === '-' ? null : home, without: without ? without.split(',') : [] };
}
