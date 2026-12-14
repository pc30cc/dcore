-- Travel (the `travel_mode` plan feature).
--
-- The worker clears stays that have ended every few minutes, so the discovery
-- row goes back to the home cell; this index lets it find them without a scan.
-- Only rows with a stay are in it, and there are few at any time.
--
-- On a large database build it by hand first with CREATE INDEX CONCURRENTLY
-- under the same name (the file says IF NOT EXISTS).

CREATE INDEX IF NOT EXISTS user_locations_travel_until_idx ON user_locations (travel_until) WHERE travel_until IS NOT NULL;
