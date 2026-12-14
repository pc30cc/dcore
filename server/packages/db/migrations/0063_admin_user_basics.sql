-- 0063 - Admin: correcting a person's birth date or gender (users.basics).
--
-- - users.basics is not restricted (packages/shared/src/permissions.ts): the
--   support role gets it by name; the admin role holds it through users.* and
--   gets it by name only where its grants no longer cover it (a role's grants
--   are stored without a permission a wildcard of theirs covers).
--   superadmin's '*' covers it.
-- - The correction itself needs no schema change: discovery and
--   social_discovery take the new values from their triggers on users
--   (users_discovery_sync, users_social_sync), which also move the profile's
--   version (the card).
--
-- The runner wraps the file in one transaction. Two rows at most; no table,
-- column, function or index changes.
INSERT INTO admin_role_permissions (role_id, permission)
SELECT r.id, 'users.basics' FROM admin_roles r
WHERE r.key IN ('admin', 'support')
  AND NOT EXISTS (SELECT 1 FROM admin_role_permissions p WHERE p.role_id = r.id AND p.permission IN ('*', 'users.*'))
ON CONFLICT DO NOTHING;
