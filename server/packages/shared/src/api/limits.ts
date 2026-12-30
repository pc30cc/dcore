/**
 * Admin API limits that plain code needs without the wire schemas (a
 * field's words in the panel name the number). Kept free of zod, so
 * importing one never brings the schemas along; the modules that define the
 * schemas re-export them where they always were.
 */

/** Passwords: at least 12 characters (Unicode code points, NFKC), at most 128. */
export const ADMIN_PASSWORD_MIN = 12;
export const ADMIN_PASSWORD_MAX = 128;

export const ORIGINS_PER_ROLE_MAX = 8;
export const ORIGINS_BOOTSTRAP_MAX = 8;
/** The longest entry (characters). */
export const ORIGINS_URL_MAX = 300;

/** The latest end a penalty may have, from now. */
export const PENALTY_MAX_DAYS = 3_650;

/** The longest name a publish of controls is given (characters). */
export const CONTROL_NOTE_MAX = 120;

/** The fewest and most people one bulk action names. */
export const BULK_USERS_MIN = 2;
export const BULK_USERS_MAX = 50;

/** The most rows one export carries. */
export const AUDIT_EXPORT_MAX_ROWS = 10_000;

/** Passkeys: at most this many per admin, each named in 1 to 40 characters. */
export const ADMIN_PASSKEYS_MAX = 10;
export const ADMIN_PASSKEY_NAME_MAX = 40;

/** Plans and prices ask for the password (or a passkey) again when the last one is this many minutes ago or more. */
export const ADMIN_FRESH_MINUTES = 10;
