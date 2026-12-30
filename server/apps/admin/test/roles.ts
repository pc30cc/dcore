import { expandGrants } from '@app/shared';
import { placesOf } from '../src/lib/sections';
import { adminWith, signInAs } from './panel';

/** The roles the database seeds and their grants (migrations 0002, 0024, 0026, 0033, 0035, 0062 and 0082), as they are written there. */
export const SEEDED_GRANTS: Readonly<Record<string, readonly string[]>> = {
  superadmin: ['*'],
  // users.chats and users.bulk are restricted (users.* does not cover them): 0033 and 0062 grant them by name.
  admin: ['users.*', 'moderation.*', 'reports.*', 'appeals.*', 'content.*', 'billing.read', 'config.*', 'campaigns.*', 'support.*', 'dashboard.read', 'audit.read', 'billing.catalog', 'users.chats', 'users.bulk', 'dashboard.revenue'],
  moderator: ['users.read', 'moderation.*', 'reports.*', 'appeals.*', 'dashboard.read', 'users.warn', 'users.suspend', 'users.ban', 'users.shadowban', 'users.lift', 'users.revoke_sessions', 'users.verify'],
  support: ['users.read', 'support.*', 'dashboard.read'],
  finance: ['users.read', 'billing.*', 'dashboard.read', 'dashboard.revenue'],
  marketing: ['campaigns.*', 'content.read', 'dashboard.read'],
  // dashboard.revenue: 0035 grants it to admin, finance and analyst.
  analyst: ['dashboard.read', 'dashboard.revenue'],
};

export const SEEDED_ROLES = Object.keys(SEEDED_GRANTS);

/** An admin of a seeded role, with its grants expanded as the API expands them. */
export const adminOf = (role: string) => adminWith(expandGrants(SEEDED_GRANTS[role]!), [role]);

export const signInRole = (role: string): void => signInAs(adminOf(role));

/** The addresses a role finds in the menu, whichever place they are in. */
export const pagesOf = (role: string): string[] => placesOf(adminOf(role)).flatMap((place) => place.sections.map((section) => `/${section.path}`));
