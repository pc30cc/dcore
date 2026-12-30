-- 0109 - Where somebody is from: a profile field answered with a province or
-- a city.
--
-- profile_field_defs.type 6 is a place of the app's own list of provinces and
-- cities. Its answer is the place's code in profile_field_values.txt (`p:4` a
-- province, `c:112931` a city), as a country's is, and the name is written
-- when it is shown: a corrected name is right on every card at once. Like a
-- country it is never asked at sign-up.
--
-- The runner wraps the file in one transaction. A second run puts the same
-- two rules in place again and changes nothing else.

ALTER TABLE profile_field_defs
  DROP CONSTRAINT IF EXISTS profile_field_defs_type_check,
  DROP CONSTRAINT IF EXISTS profile_field_defs_required;
ALTER TABLE profile_field_defs
  ADD CONSTRAINT profile_field_defs_type_check CHECK (type BETWEEN 1 AND 6),
  ADD CONSTRAINT profile_field_defs_required CHECK (NOT is_required OR (NOT is_sensitive AND type NOT IN (5, 6)));

COMMENT ON COLUMN profile_field_defs.type IS
  '1 single choice, 2 multiple choice, 3 short text, 4 number, 5 country, 6 place (a province or a city of the app''s own list). It never changes once saved.';
COMMENT ON TABLE profile_field_values IS
  'One typed value per (user, field): opt for single choice, opts for multiple choice, num for numbers, txt for text, country codes and place codes (p:<province>, c:<city>). The API validates option ids against the catalog and place codes against its table of provinces and cities.';
