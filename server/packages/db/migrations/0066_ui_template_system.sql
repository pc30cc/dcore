-- 0066 - profiles.ui_template takes code 3, `system` (uiTemplateChoice in
-- packages/shared/src/codes.ts).
--
-- - profiles_ui_template: CHECK (ui_template BETWEEN 0 AND 3), under the
--   same name. It is dropped and added NOT VALID, then validated: the
--   runner wraps the file in one transaction, so the scan of the
--   validation runs under the drop's lock. Every stored code is 0 to 2,
--   inside the new range.
-- - The column's comment names the new code.
--
-- The CHECK is replaced only while it is not this one yet, and validated
-- only while it is not valid yet, so a second run changes nothing (no drop,
-- no scan). No row, function, trigger or index changes; account_view() and
-- the data export carry the code as they do.

-- ─── profiles.ui_template ─────────────────────────────────────────────────
DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c
                  WHERE c.conrelid = 'public.profiles'::regclass AND c.conname = 'profiles_ui_template'
                    AND pg_get_expr(c.conbin, c.conrelid) = '((ui_template >= 0) AND (ui_template <= 3))') THEN
    ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_ui_template;
    ALTER TABLE profiles ADD CONSTRAINT profiles_ui_template CHECK (ui_template BETWEEN 0 AND 3) NOT VALID;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint c
              WHERE c.conrelid = 'public.profiles'::regclass AND c.conname = 'profiles_ui_template' AND NOT c.convalidated) THEN
    ALTER TABLE profiles VALIDATE CONSTRAINT profiles_ui_template;
  END IF;
END
$check$;

COMMENT ON COLUMN profiles.ui_template IS
  'The visual template the person chose: 0 default (follows the default of app_config ui.templates), 1 neon, 2 white, 3 system (the app shows neon while the device is in dark mode and white while it is not, when both are offered; otherwise as default; the device''s mode is never stored). A choice stays stored when the panel stops offering it; the app then shows the default.';
