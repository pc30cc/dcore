-- 0071 - Least privilege: the statistics tables and temporary tables.
--
-- - stats_daily, stats_revenue_daily and stats_moderation_daily are written
--   only by the stats_* functions the worker runs (EXECUTE for app_maint
--   alone, 0035 and 0064). They run with the caller's rights, so app_maint
--   now holds the writes they make (SELECT for their WHERE clauses and
--   ON CONFLICT, INSERT, UPDATE, DELETE), and app_rw loses the INSERT,
--   UPDATE, DELETE and TRUNCATE that 0009's default privileges gave it.
--   app_rw keeps SELECT: the dashboard and statistics routes read all three.
--   The worker's login role is in both groups; the API's only in app_rw.
--   app_ro's grants (0035: stats_daily and stats_revenue_daily) stay.
-- - TEMPORARY on the database: no application statement creates a
--   temporary table (none in packages/db/src, the processes' sources or the
--   migrations' functions; PgBouncer's transaction mode could not carry one
--   across statements anyway), so app_rw and app_ro lose it, and PUBLIC too:
--   a database made without deploy/postgres/roles.sh still grants it to
--   everyone, and every role holds what PUBLIC holds. The database's owner
--   keeps it (the migrations' role). roles.sh no longer grants it to the
--   two groups on a start.
--
-- The runner wraps the file in one transaction. Grants only: no data, no
-- lock beyond the catalog's. Running it again changes nothing.

DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_maint') THEN
    -- What the stats_* functions write, as the worker that runs them.
    GRANT SELECT, INSERT, UPDATE, DELETE ON stats_daily, stats_revenue_daily, stats_moderation_daily TO app_maint;
  ELSE
    RAISE NOTICE 'role app_maint does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    -- Read only: the panel's reads.
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON stats_daily, stats_revenue_daily, stats_moderation_daily FROM app_rw;
    GRANT SELECT ON stats_daily, stats_revenue_daily, stats_moderation_daily TO app_rw;
    EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM app_rw', current_database());
  ELSE
    RAISE NOTICE 'role app_rw does not exist: grants skipped (development database?)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_ro') THEN
    EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM app_ro', current_database());
  ELSE
    RAISE NOTICE 'role app_ro does not exist: grants skipped';
  END IF;
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
END
$grants$;
