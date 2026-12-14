import { many, one, sql } from '../query.js';
import { defineQuery } from './define.js';

/**
 * The home location: an H3 r7 cell and the cell's centre (never the phone's
 * position), the city the API resolved for that centre, the source and the
 * country. Written only when one of them changes; the discovery row follows
 * through its trigger. The account's own country is filled in from it when
 * sign-up did not set one.
 */
export interface HomeLocation {
  cell: string;
  centre: { lat: number; lng: number };
  cityId: number | null;
  source: number;
  country: string;
}

export const writeHomeLocation = defineQuery({ name: 'location.writeHome', statements: 1 }, async (db, userId: string, home: HomeLocation) => {
  const row = await one<{ written: boolean }>(
    db,
    sql`
WITH loc AS (
  INSERT INTO user_locations AS l (user_id, home_h3, home_geo, home_city_id, source, country)
  VALUES (${userId}::bigint, ${home.cell}::bigint,
          ST_SetSRID(ST_MakePoint(${home.centre.lng}::float8, ${home.centre.lat}::float8), 4326)::geography,
          ${home.cityId}::integer, ${home.source}::smallint, ${home.country}::char(2))
  ON CONFLICT (user_id) DO UPDATE SET
     home_h3 = EXCLUDED.home_h3, home_geo = EXCLUDED.home_geo, home_city_id = EXCLUDED.home_city_id,
     source = EXCLUDED.source, country = EXCLUDED.country, updated_at = now()
   WHERE (l.home_h3, l.home_city_id, l.source, l.country)
         IS DISTINCT FROM (EXCLUDED.home_h3, EXCLUDED.home_city_id, EXCLUDED.source, EXCLUDED.country)
  RETURNING l.user_id
), own AS (
  UPDATE users SET country = ${home.country}::char(2) WHERE id = ${userId}::bigint AND country IS NULL AND status NOT IN (7, 8)
)
SELECT EXISTS (SELECT 1 FROM loc) AS written`,
  );
  return row.written;
});

/**
 * A stay elsewhere (the `travel_mode` feature): the city's cell and centre
 * replace home for discovery until `until`. Only an account that already has
 * a home location can travel (the row must exist). The discovery row follows
 * through its trigger.
 */
export interface TravelLocation {
  cell: string;
  centre: { lat: number; lng: number };
  cityId: number;
  country: string;
  until: Date;
}

export const writeTravel = defineQuery({ name: 'location.writeTravel', statements: 1 }, async (db, userId: string, travel: TravelLocation) => {
  const row = await one<{ written: boolean }>(
    db,
    sql`
WITH t AS (
  UPDATE user_locations
     SET travel_h3 = ${travel.cell}::bigint,
         travel_geo = ST_SetSRID(ST_MakePoint(${travel.centre.lng}::float8, ${travel.centre.lat}::float8), 4326)::geography,
         travel_city_id = ${travel.cityId}::integer, travel_country = ${travel.country}::char(2),
         travel_until = ${travel.until}::timestamptz, updated_at = now()
   WHERE user_id = ${userId}::bigint
  RETURNING user_id
)
SELECT EXISTS (SELECT 1 FROM t) AS written`,
  );
  return row.written;
});

/** Ends a stay now; false when there was none running. */
export const endTravel = defineQuery({ name: 'location.endTravel', statements: 1 }, async (db, userId: string) => {
  const row = await one<{ ended: boolean }>(
    db,
    sql`
WITH t AS (
  UPDATE user_locations
     SET travel_h3 = NULL, travel_geo = NULL, travel_city_id = NULL, travel_country = NULL, travel_until = NULL, updated_at = now()
   WHERE user_id = ${userId}::bigint AND travel_until IS NOT NULL
  RETURNING user_id
)
SELECT EXISTS (SELECT 1 FROM t) AS ended`,
  );
  return row.ended;
});

/**
 * Clears up to `limit` stays that have ended (the worker, every few
 * minutes), so the discovery rows go back home; the people whose stay was
 * cleared, to refresh their caches.
 */
export const endExpiredTravel = defineQuery({ name: 'location.endExpiredTravel', statements: 1 }, async (db, limit: number) => {
  const rows = await many<{ user_id: string }>(
    db,
    sql`
UPDATE user_locations l
   SET travel_h3 = NULL, travel_geo = NULL, travel_city_id = NULL, travel_country = NULL, travel_until = NULL, updated_at = now()
  FROM (SELECT user_id FROM user_locations
         WHERE travel_until IS NOT NULL AND travel_until <= now()
         ORDER BY travel_until LIMIT ${limit}::integer
           FOR UPDATE SKIP LOCKED) due
 WHERE l.user_id = due.user_id
RETURNING l.user_id::text AS user_id`,
  );
  return rows.map((r) => r.user_id);
});
