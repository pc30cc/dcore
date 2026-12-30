import { z } from 'zod';
import { pageSchema } from '../pagination.js';
import { idSchema, timeSchema } from './common.js';
import { ADMIN_PASSKEY_NAME_MAX } from './limits.js';

/**
 * The admin panel's own account routes (`/v1/admin/auth/*`, `/v1/admin/me*`,
 * `/v1/admin/admins*`, `/v1/admin/roles`). Admin ids are small integers in
 * the database and decimal strings on the wire, like every other id.
 *
 * Sign-in is two steps: e-mail and password give an `mfaToken` (5 minutes,
 * single use), and a TOTP code with it gives the access token (10 minutes,
 * in the panel's memory) and the refresh cookie (HttpOnly, Secure,
 * SameSite=Strict, Path=/v1/admin/auth, rotated on every refresh). An admin
 * without TOTP enrols first (`/totp/enroll`, then `/totp/confirm`); nothing
 * else works before that.
 *
 * A deployment may turn the second step off (`ADMIN_TOTP_REQUIRED=false`):
 * the password step then answers `session`, the completed sign-in (and sets
 * the refresh cookie). An admin without TOTP also gets an enrolment ticket
 * (`enrollRequired`); one with TOTP gets no ticket, since there is no code
 * step to take. `/v1/admin/me` says which way the deployment signs in
 * (`totpRequired`).
 *
 * An admin with TOTP may also add passkeys (`/v1/admin/me/passkeys`, at
 * most 10): after the password, one of them stands in for the code
 * (`/v1/admin/auth/passkey/options`, then `/v1/admin/auth/passkey`). The
 * ceremonies' options and credentials are WebAuthn's JSON forms
 * (base64url binary members).
 */

export { ADMIN_FRESH_MINUTES, ADMIN_PASSWORD_MAX, ADMIN_PASSWORD_MIN } from './limits.js';

/** The largest admin id (admin_users.id is an integer column). */
export const ADMIN_ID_MAX = 2_147_483_647;
export const adminIdSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/, 'must be a decimal admin id')
  .refine((value) => Number(value) <= ADMIN_ID_MAX, 'must be a decimal admin id');
export const adminEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, 'must be an e-mail address');
export const adminDisplayNameSchema = z.string().trim().min(1).max(80);
/** A role key as `admin_roles.key` holds it. */
export const adminRoleKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,31}$/);
/** The panel sends what was typed; the policy (length, not the e-mail) is the server's answer. */
export const adminPasswordInputSchema = z.string().min(1).max(1_024);
export const adminMfaTokenSchema = z.string().regex(/^amf1\.[A-Za-z0-9_-]{43}$/, 'must be an MFA token');
export const totpCodeSchema = z.string().regex(/^[0-9]{6}$/, 'must be 6 digits');

// ─── Signing in ────────────────────────────────────────────────────────────

export const adminLoginRequestSchema = z.object({ email: z.string().min(1).max(320), password: adminPasswordInputSchema });

export const adminAccessTokenSchema = z.object({ accessToken: z.string().min(1), expiresAt: timeSchema });
export type AdminAccessToken = z.infer<typeof adminAccessTokenSchema>;

/** The password step's answer with a ticket: always while TOTP is required, and for enrolment while it is not. */
export const adminLoginTicketSchema = z.object({
  mfaToken: adminMfaTokenSchema,
  /** No TOTP yet: `/totp/enroll`, then `/totp/confirm`. Otherwise `/totp`. */
  enrollRequired: z.boolean(),
  expiresAt: timeSchema,
  /**
   * Only while the deployment requires no second factor: the sign-in is
   * complete (the same answer as `/totp`, and the refresh cookie is set);
   * the ticket is then needed only to set up TOTP. Absent: the code step follows.
   */
  session: adminAccessTokenSchema.optional(),
  /** The account has a passkey for the host this request came from: `/passkey/options` may stand in for the code. */
  passkey: z.boolean(),
});

/** No second factor required and TOTP already set up: the completed sign-in alone, with no ticket for a code. */
export const adminLoginSessionSchema = z.object({
  enrollRequired: z.literal(false),
  session: adminAccessTokenSchema,
});

export const adminLoginResultSchema = z.union([adminLoginTicketSchema, adminLoginSessionSchema]);
export type AdminLoginResult = z.infer<typeof adminLoginResultSchema>;

export const adminMfaRequestSchema = z.object({ mfaToken: adminMfaTokenSchema });
export const adminTotpRequestSchema = z.object({ mfaToken: adminMfaTokenSchema, code: totpCodeSchema });

/** Shown once: the QR code's text and the same secret for typing in by hand. */
export const adminTotpEnrollmentSchema = z.object({
  otpauthUri: z.string().startsWith('otpauth://totp/'),
  secret: z.string().regex(/^[A-Z2-7]{32}$/),
});
export type AdminTotpEnrollment = z.infer<typeof adminTotpEnrollmentSchema>;

// ─── Passkeys ──────────────────────────────────────────────────────────────

export { ADMIN_PASSKEY_NAME_MAX, ADMIN_PASSKEYS_MAX } from './limits.js';

const base64url = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(/^[A-Za-z0-9_-]*$/, 'must be base64url');

/** A credential id (16 to 1023 bytes) in base64url. */
const credentialIdSchema = base64url(22, 1_364);

export const adminPasskeyNameSchema = z.string().trim().min(1).max(ADMIN_PASSKEY_NAME_MAX);

/** The transports a browser may report; others are dropped when a passkey is stored. */
export const adminPasskeyTransports = ['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb'] as const;

const descriptorSchema = z.object({
  id: credentialIdSchema,
  type: z.literal('public-key'),
  transports: z.array(z.enum(adminPasskeyTransports)).optional(),
});

const userVerificationSchema = z.enum(['required', 'preferred', 'discouraged']);
const hintsSchema = z.array(z.enum(['hybrid', 'security-key', 'client-device']));
const attachmentSchema = z.enum(['platform', 'cross-platform']);
/** The extensions the server asks for (credProps: whether the browser made a discoverable credential). */
const extensionInputsSchema = z.object({ credProps: z.boolean().optional() });

/** `PublicKeyCredentialRequestOptionsJSON`: what `navigator.credentials.get` takes, for the sign-in. */
export const adminPasskeyRequestOptionsSchema = z.object({
  challenge: base64url(16, 128),
  timeout: z.number().int().positive().optional(),
  rpId: z.string().optional(),
  allowCredentials: z.array(descriptorSchema).optional(),
  userVerification: userVerificationSchema.optional(),
  hints: hintsSchema.optional(),
  extensions: extensionInputsSchema.optional(),
});
export type AdminPasskeyRequestOptions = z.infer<typeof adminPasskeyRequestOptionsSchema>;

/** `PublicKeyCredentialCreationOptionsJSON`: what `navigator.credentials.create` takes, to add a passkey. */
export const adminPasskeyCreationOptionsSchema = z.object({
  rp: z.object({ name: z.string(), id: z.string().optional() }),
  user: z.object({ id: base64url(1, 86), name: z.string(), displayName: z.string() }),
  challenge: base64url(16, 128),
  pubKeyCredParams: z.array(z.object({ alg: z.number().int(), type: z.literal('public-key') })),
  timeout: z.number().int().positive().optional(),
  excludeCredentials: z.array(descriptorSchema).optional(),
  authenticatorSelection: z
    .object({
      authenticatorAttachment: attachmentSchema.optional(),
      requireResidentKey: z.boolean().optional(),
      residentKey: z.enum(['discouraged', 'preferred', 'required']).optional(),
      userVerification: userVerificationSchema.optional(),
    })
    .optional(),
  hints: hintsSchema.optional(),
  attestation: z.enum(['none', 'indirect', 'direct', 'enterprise']).optional(),
  extensions: extensionInputsSchema.optional(),
});
export type AdminPasskeyCreationOptions = z.infer<typeof adminPasskeyCreationOptionsSchema>;

const clientExtensionResultsSchema = z.record(z.string(), z.unknown());

/** `AuthenticationResponseJSON`: what `navigator.credentials.get` gave, in its JSON form. */
export const adminPasskeyAssertionSchema = z.object({
  id: credentialIdSchema,
  rawId: credentialIdSchema,
  response: z.object({
    clientDataJSON: base64url(1, 4_096),
    authenticatorData: base64url(50, 4_096),
    signature: base64url(1, 2_048),
    userHandle: base64url(0, 128).nullish(),
  }),
  authenticatorAttachment: attachmentSchema.nullish(),
  clientExtensionResults: clientExtensionResultsSchema,
  type: z.literal('public-key'),
});
export type AdminPasskeyAssertion = z.infer<typeof adminPasskeyAssertionSchema>;

/** `RegistrationResponseJSON`: what `navigator.credentials.create` gave, in its JSON form. */
export const adminPasskeyAttestationSchema = z.object({
  id: credentialIdSchema,
  rawId: credentialIdSchema,
  response: z.object({
    clientDataJSON: base64url(1, 4_096),
    attestationObject: base64url(1, 32_768),
    authenticatorData: base64url(1, 8_192).optional(),
    transports: z.array(z.string().max(32)).max(16).optional(),
    publicKeyAlgorithm: z.number().int().optional(),
    publicKey: base64url(1, 8_192).optional(),
  }),
  authenticatorAttachment: attachmentSchema.nullish(),
  clientExtensionResults: clientExtensionResultsSchema,
  type: z.literal('public-key'),
});
export type AdminPasskeyAttestation = z.infer<typeof adminPasskeyAttestationSchema>;

/** The sign-in's passkey step: the ticket and what the browser signed with the challenge of `/passkey/options`. */
export const adminPasskeySignInRequestSchema = z.object({ mfaToken: adminMfaTokenSchema, credential: adminPasskeyAssertionSchema });

/** Adding a passkey asks for the current password first (as a password change does). */
export const adminPasskeyOptionsRequestSchema = z.object({ currentPassword: adminPasswordInputSchema });
export const adminPasskeyAddRequestSchema = z.object({ name: adminPasskeyNameSchema, credential: adminPasskeyAttestationSchema });
export const adminPasskeyRenameRequestSchema = z.object({ name: adminPasskeyNameSchema });
export const adminPasskeyRemoveRequestSchema = z.object({ currentPassword: adminPasswordInputSchema });

export const adminPasskeySchema = z.object({
  id: idSchema,
  name: z.string(),
  createdAt: timeSchema,
  lastUsedAt: timeSchema.nullable(),
  /** The authenticator says it is backed up (a synced passkey). */
  backedUp: z.boolean(),
  /** Made on the host this request came from (or ADMIN_PASSKEY_RP_ID): only those are offered at sign-in here. */
  thisDomain: z.boolean(),
});
export type AdminPasskey = z.infer<typeof adminPasskeySchema>;
export const adminPasskeyListSchema = z.object({ items: z.array(adminPasskeySchema) });
export type AdminPasskeyList = z.infer<typeof adminPasskeyListSchema>;

// ─── The password given again ──────────────────────────────────────────────

/**
 * The writes of plans and prices want the password or a passkey given within
 * the last {@link ADMIN_FRESH_MINUTES} minutes (signing in counts). Later
 * they answer 403 `fresh_required`: the panel asks, sends the answer to
 * `/v1/admin/auth/confirm` (or `/confirm/passkey/options`, then
 * `/confirm/passkey`), and sends the refused request once more.
 */
export const adminConfirmRequestSchema = z.object({ password: adminPasswordInputSchema });
export const adminConfirmPasskeyRequestSchema = z.object({ credential: adminPasskeyAssertionSchema });
/** `until`: when it will be asked for again. */
export const adminConfirmedSchema = z.object({ until: timeSchema });
export type AdminConfirmed = z.infer<typeof adminConfirmedSchema>;

export const adminLogoutRequestSchema = z.object({
  /** Every session of this admin, not only this one. */
  all: z.boolean().optional(),
});

// ─── Accounts ──────────────────────────────────────────────────────────────

export const adminAccountSchema = z.object({
  id: adminIdSchema,
  email: z.string(),
  displayName: z.string(),
  roles: z.array(adminRoleKeySchema),
  createdAt: timeSchema,
  createdBy: adminIdSchema.nullable(),
  lastLoginAt: timeSchema.nullable(),
  totpEnabled: z.boolean(),
  disabledAt: timeSchema.nullable(),
  /** Set while 5 wrong passwords or codes keep the account locked. */
  lockedUntil: timeSchema.nullable(),
});
export type AdminAccount = z.infer<typeof adminAccountSchema>;

export const adminMeSchema = adminAccountSchema.extend({
  /** Every catalogue permission the roles grant (what the panel may show). */
  permissions: z.array(z.string()),
  sessionId: idSchema,
  /** Whether sign-in asks for a TOTP code (ADMIN_TOTP_REQUIRED); false: the password alone signs any admin in. */
  totpRequired: z.boolean(),
});
export type AdminMe = z.infer<typeof adminMeSchema>;

export const adminSessionSchema = z.object({
  id: idSchema,
  createdAt: timeSchema,
  refreshedAt: timeSchema,
  expiresAt: timeSchema,
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  current: z.boolean(),
  /** Whether a second factor (a TOTP code) signed this session in. */
  mfa: z.boolean(),
});
export const adminSessionListSchema = z.object({ items: z.array(adminSessionSchema) });

export const adminPasswordChangeRequestSchema = z.object({ currentPassword: adminPasswordInputSchema, newPassword: adminPasswordInputSchema });

export const adminListSchema = pageSchema(adminAccountSchema);

export const adminCreateRequestSchema = z.object({
  email: adminEmailSchema,
  displayName: adminDisplayNameSchema,
  roles: z.array(adminRoleKeySchema).min(1).max(16),
  /** Omitted: the server makes one and answers it once. */
  password: adminPasswordInputSchema.optional(),
});

/** A new account, or a password reset: `initialPassword` is shown once and never stored in clear. */
export const adminCreatedSchema = z.object({ admin: adminAccountSchema, initialPassword: z.string().optional() });
export const adminPasswordResetSchema = z.object({ admin: adminAccountSchema, initialPassword: z.string() });

export const adminUpdateRequestSchema = z
  .object({ displayName: adminDisplayNameSchema.optional(), roles: z.array(adminRoleKeySchema).min(1).max(16).optional() })
  .refine((body) => body.displayName !== undefined || body.roles !== undefined, 'nothing to change');

export const adminRoleSchema = z.object({
  key: adminRoleKeySchema,
  names: z.record(z.string(), z.string()),
  /** The grants as stored (`users.*`, `*`, ...). */
  grants: z.array(z.string()),
  /** Every catalogue permission they cover. */
  permissions: z.array(z.string()),
});
export const adminRoleListSchema = z.object({ items: z.array(adminRoleSchema) });
