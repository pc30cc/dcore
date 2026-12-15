/**
 * Admin permissions: code-defined strings `area.verb`. The database only
 * assigns them to roles (`admin_role_permissions`), where a grant is a
 * permission, `area.*` (every permission of the area) or `*` (everything).
 *
 * A `restricted` permission is never covered by its area's wildcard: only
 * `*` or the permission itself grants it. That keeps provider secrets, test
 * accounts and the admin accounts with the owner role (`*`) even where a
 * role holds `config.*` or `users.*`.
 *
 * Routes name the permission they need (`app.requirePermission('users.ban')`);
 * the catalogue is a type, so a misspelt permission does not compile.
 */

export interface PermissionInfo {
  /** Not covered by `area.*`: only `*` or the exact grant. */
  readonly restricted?: true;
}

export const permissionCatalog = {
  'dashboard.read': {},
  /** Money figures on the dashboard and in the statistics (revenue, MRR, conversion). */
  'dashboard.revenue': {},

  'users.read': {},
  'users.view_phone': {},
  'users.test_account': { restricted: true },
  'users.edit': {},
  'users.warn': {},
  'users.suspend': {},
  'users.ban': {},
  'users.shadowban': {},
  'users.lift': {},
  'users.revoke_sessions': {},
  'users.verify': {},
  'users.gift': {},
  'users.delete': {},
  'users.export': {},
  /** Correcting a person's birth date or gender (asked through support). */
  'users.basics': {},
  /**
   * Reading any conversation of a person and its messages (the user page's
   * chats). Restricted: `users.*` does not cover it; the seeded admin role
   * holds it by name (0033), superadmin through `*`.
   */
  'users.chats': { restricted: true },
  /**
   * The same actions on many chosen people at once (up to 50), each person
   * still needing the action's own permission. Restricted: `users.*` does
   * not cover it; the seeded admin role holds it by name (0062), superadmin
   * through `*`.
   */
  'users.bulk': { restricted: true },

  'moderation.read': {},
  'moderation.decide': {},
  'moderation.terms': {},
  'moderation.device_bans': {},
  /** Removing the bans the server writes by itself (an under-age sign-up's year): the owner only. */
  'moderation.device_bans_auto': { restricted: true },

  'reports.read': {},
  'reports.assign': {},
  'reports.resolve': {},
  'reports.view_chat': {},
  'reports.hold': {},

  'appeals.read': {},
  'appeals.decide': {},

  'content.read': {},
  'content.write': {},

  'billing.read': {},
  /** Plans (features, quotas, names, order, archive) and store products. */
  'billing.catalog': {},
  'billing.write': {},
  'billing.grant': {},
  'billing.refund': {},

  'campaigns.read': {},
  'campaigns.write': {},
  /** Scheduling and cancelling campaigns and their sending rules (`campaigns.*` covers it). */
  'campaigns.send': {},

  'config.read': {},
  'config.write': {},
  'config.providers': { restricted: true },
  /**
   * The values the published privacy policy and terms state: retention
   * lengths, the legal text versions, the child-safety contact. Restricted:
   * `config.*` does not cover it; superadmin holds it through `*`.
   */
  'config.legal': { restricted: true },

  'support.read': {},
  'support.write': {},
  /** Support settings, saved replies and tags (`support.*` covers it). */
  'support.manage': {},

  'admins.read': { restricted: true },
  'admins.manage': { restricted: true },

  'audit.read': {},
  'system.read': {},
  /** Acting on the jobs and health page: failed jobs retried or removed, failed stream entries deleted, maintenance started. */
  'system.write': {},

  /**
   * The numbers that sign in with a fixed code (app_config
   * `auth.review_accounts`). Restricted, and seeded to no role: the owner
   * role holds it through `*`.
   */
  'auth.review_accounts': { restricted: true },
} as const satisfies Record<string, PermissionInfo>;

export type Permission = keyof typeof permissionCatalog;

export const permissions = Object.keys(permissionCatalog) as Permission[];

/** The key of the role that holds `*` and manages admins (seeded as role 1). */
export const OWNER_ROLE = 'superadmin';

/** A grant as `admin_role_permissions` stores it (its CHECK). */
export const PERMISSION_GRANT = /^(\*|[a-z_]+\.(\*|[a-z_]+))$/;

export function isPermission(value: string): value is Permission {
  return Object.hasOwn(permissionCatalog, value);
}

function isRestricted(permission: Permission): boolean {
  return (permissionCatalog[permission] as PermissionInfo).restricted === true;
}

/** Whether one grant covers `permission`. */
export function grantCovers(grant: string, permission: Permission): boolean {
  if (grant === '*') return true;
  if (grant === permission) return true;
  if (!grant.endsWith('.*') || isRestricted(permission)) return false;
  return permission.startsWith(grant.slice(0, -1));
}

/** Whether any of `grants` covers `permission`. */
export function grantsAllow(grants: Iterable<string>, permission: Permission): boolean {
  for (const grant of grants) if (grantCovers(grant, permission)) return true;
  return false;
}

/** The areas of the catalogue (`users` of `users.read`), in catalogue order. */
export const permissionAreas: readonly string[] = [...new Set(permissions.map((permission) => permission.slice(0, permission.indexOf('.'))))];

/** Whether `permission` is restricted (only `*` or the exact grant gives it). */
export function isRestrictedPermission(permission: Permission): boolean {
  return isRestricted(permission);
}

/** A grant this build can read: `*`, a catalogue permission, or `area.*` of an area that has permissions. */
export function isKnownGrant(grant: string): boolean {
  if (grant === '*') return true;
  if (grant.endsWith('.*')) return permissionAreas.includes(grant.slice(0, -2));
  return isPermission(grant);
}

/** Every catalogue permission `grants` cover, in catalogue order. */
export function expandGrants(grants: Iterable<string>): Permission[] {
  const list = [...grants];
  return permissions.filter((permission) => list.some((grant) => grantCovers(grant, permission)));
}
