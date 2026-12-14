-- 0052 - GIF search settings.
--
-- - app_config: chat.gif (off; 20000 provider calls a UTC day before only
--   cached answers are served). The provider itself is a Providers entry
--   (`providers.gif`, written by the panel), not seeded here.
--
-- The runner wraps the file in one transaction. It adds one row and changes
-- no schema.

-- ─── app_config ───────────────────────────────────────────────────────────
INSERT INTO app_config (key, value) VALUES
  ('chat.gif', '{"enabled": false, "dailySearchCap": 20000}')
ON CONFLICT (key) DO NOTHING;
