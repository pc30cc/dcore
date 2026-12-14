-- 0062 - Admin: the same action on many chosen people at once (users.bulk).
--
-- - users.bulk is restricted (packages/shared/src/permissions.ts): users.* does
--   not cover it, so the admin role gets it by name; superadmin's '*' covers
--   it. Each person of a bulk action still needs the action's own permission.
-- - admin_user_summary(): the list and the search also carry users.locale,
--   so a bulk message can be written in the language each chosen person reads.
--
-- The runner wraps the file in one transaction. One row; one function is
-- replaced (CREATE OR REPLACE keeps its grants, comment and the functions
-- that call it). No table, column or index changes.
INSERT INTO admin_role_permissions (role_id, permission)
SELECT r.id, 'users.bulk' FROM admin_roles r WHERE r.key = 'admin'
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION admin_user_summary(u users) RETURNS jsonb
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = public, pg_temp
  RETURN admin_user_ref(u) || jsonb_build_object(
    'shadowbanned', u.is_shadowbanned,
    'test', (u.flags & 1) <> 0,
    'verified', u.is_verified,
    'country', u.country,
    'createdAtMs', floor(extract(epoch FROM id_time(u.id)) * 1000)::bigint,
    'lastActiveOn', u.last_active_on,
    'locale', u.locale);
