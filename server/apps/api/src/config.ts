import {
  alertConfigOf,
  alertEnvShape,
  baseEnvShape,
  brandEnvShape,
  checkAlertEnv,
  databaseEnvShape,
  envBoolean,
  envInt,
  envList,
  envUrl,
  parseEnv,
  playIntegrityEnvShape,
  redisEnvShape,
  storageConfigOf,
  storageEnvShape,
  storagePoolEnvShape,
  storagePoolFlagsOf,
  storeConfigOf,
  storeEnvShape,
  type AlertConfig,
  type Env,
  type StorageConfig,
  type StoreConfig,
} from '@app/config';
import { parseKeyRing, sharesKey, type AdminStoreActions } from '@app/shared/server';
import { z } from 'zod';

/**
 * The API's configuration, read from the environment once at start-up. No
 * secret has a default: a missing key stops the process with the variable's
 * name (see .env.example).
 */

const originSchema = z.url({ protocol: /^https?$/ }).refine((value) => new URL(value).origin === value, {
  message: 'must be a bare origin such as https://admin.example.com (no path, no trailing slash)',
});

const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** A public host given as a URL or a bare host name (the first of a list); empty: unset. */
const publicHost = z
  .string()
  .transform((value, ctx) => {
    let text = value.trim().split(',')[0]?.trim() ?? '';
    if (text === '') return undefined;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
    let host: string;
    try {
      host = new URL(text).hostname.toLowerCase();
    } catch {
      host = '';
    }
    if (!HOST.test(host)) {
      ctx.addIssue({ code: 'custom', message: 'must be a fully qualified host name or a URL' });
      return z.NEVER;
    }
    return host;
  })
  .optional();

const base64urlSecret = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/, 'must be base64url')
  .refine((value) => value.length >= 43, 'must encode at least 32 bytes (43 base64url characters)');

/** 32 bytes, base64url (43 characters, no padding). */
const key32 = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, 'must be 32 bytes in base64url (43 characters)');

/** `{"1": "<base64url 32 bytes>"}`: keys by id, so new ones can be added. */
const keyRing = (name: string) =>
  z.string().superRefine((value, ctx) => {
    try {
      parseKeyRing(value, name);
    } catch (error) {
      // The message names the problem, never a key.
      ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'not a key ring' });
    }
  });

/** A ring parsed (null: it does not parse, which its own check reports). */
function ringOf(value: string, name: string): Map<number, Buffer> | null {
  try {
    return parseKeyRing(value, name);
  } catch {
    return null;
  }
}

/**
 * The value of ADMIN_TOTP_OFF_ACK that lets a production API start with ADMIN_TOTP_REQUIRED=false: a second,
 * deliberate setting beside the switch, in a test stack's own variables.
 */
export const ADMIN_TOTP_OFF_ACK_VALUE = 'test-stack-only';

/**
 * Why ADMIN_PASSKEY_RP_ID cannot serve the panel's origins, or null: it must
 * be a domain (not an address, not a single label but `localhost`) equal to
 * every origin's host or a suffix of it at a dot. Whether it is a public
 * suffix is the browser's check (the Public Suffix List is not shipped here).
 */
export function passkeyRpIdProblem(rpId: string, origins: readonly string[]): string | null {
  if (/^[0-9.]+$/.test(rpId)) return 'must be a domain, not an address';
  if (!rpId.includes('.') && rpId !== 'localhost') return 'must have at least two labels (a registrable domain), or be localhost';
  if (origins.length === 0) return 'needs CORS_ADMIN_ORIGINS (the panel origins it serves)';
  const outside = origins.filter((origin) => {
    const host = new URL(origin).hostname;
    return host !== rpId && !host.endsWith(`.${rpId}`);
  });
  return outside.length === 0 ? null : `must be the host of every CORS_ADMIN_ORIGINS entry or a suffix of it (${outside.join(', ')} is outside it)`;
}

const pem = (label: 'PUBLIC KEY' | 'PRIVATE KEY') =>
  z
    .string()
    // Environment files often carry PEM with literal \n.
    .transform((value) => value.replaceAll('\\n', '\n').trim())
    .refine((value) => value.startsWith(`-----BEGIN ${label}-----`), `must be a PEM "${label}"`);

const envSchema = z
  .object({
    ...baseEnvShape,
    ...databaseEnvShape,
    ...redisEnvShape,
    ...storageEnvShape,
    // The storage pool's switches the API reads (the worker reads the rest).
    STORAGE_ALLOW_INSECURE: storagePoolEnvShape.STORAGE_ALLOW_INSECURE,
    STORAGE_PRIVATE_ALLOW: storagePoolEnvShape.STORAGE_PRIVATE_ALLOW,
    // How long the database backups are kept (the backup service's own setting): the storage page names it at an abandon.
    BACKUP_KEEP_DAYS: envInt(14, { min: 1, max: 3_650 }),
    ...storeEnvShape,
    ...playIntegrityEnvShape,
    HOST: z.string().default('0.0.0.0'),
    PORT: envInt(8080, { min: 1, max: 65_535 }),
    DATABASE_APPLICATION_NAME: z.string().min(1).max(63).default('api'),

    /** Hops or CIDRs whose X-Forwarded-For is believed; `false` believes no one. */
    TRUST_PROXY: z.string().default('false'),
    BODY_LIMIT_BYTES: envInt(1_048_576, { min: 1_024, max: 50 * 1_048_576 }),
    /** The admin panel's origins; nothing else gets CORS. Empty: CORS is off. */
    CORS_ADMIN_ORIGINS: envList().pipe(z.array(originSchema)),

    RATE_LIMIT_MAX: envInt(300, { min: 1 }),
    RATE_LIMIT_WINDOW_MS: envInt(60_000, { min: 1_000 }),

    OPENAPI_ENABLED: envBoolean(true),

    READINESS_TIMEOUT_MS: envInt(1_000, { min: 50, max: 10_000 }),
    /** Probes inside this window share one check, so a busy probe costs the database nothing extra. */
    READINESS_CACHE_MS: envInt(1_000, { min: 0, max: 60_000 }),
    /** After SIGTERM, /readyz answers 503 for this long before the server stops accepting requests. */
    SHUTDOWN_DRAIN_MS: envInt(0, { min: 0, max: 60_000 }),
    /** In-flight requests get this long to finish; then the process exits anyway. */
    SHUTDOWN_TIMEOUT_MS: envInt(15_000, { min: 1_000, max: 120_000 }),

    AUTH_JWT_ALG: z.enum(['EdDSA', 'HS256']).default('EdDSA'),
    AUTH_JWT_ISSUER: z.string().min(1),
    /** An hour: a phone on a weak network asks for a new one once in a while, not every quarter; the deny list ends one at once. */
    AUTH_ACCESS_TOKEN_TTL_SECONDS: envInt(3_600, { min: 60, max: 3_600 }),
    AUTH_CLOCK_SKEW_SECONDS: envInt(30, { min: 0, max: 300 }),
    /** Names the signing key in each token's header, so keys can rotate. */
    AUTH_JWT_KID: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).default('k1'),
    AUTH_JWT_PRIVATE_KEY: pem('PRIVATE KEY').optional(),
    AUTH_JWT_PUBLIC_KEY: pem('PUBLIC KEY').optional(),
    AUTH_JWT_SECRET: base64urlSecret.optional(),
    /** Admin access tokens (in the panel's memory); never longer than AUTH_ACCESS_TOKEN_TTL_SECONDS. */
    ADMIN_ACCESS_TOKEN_TTL_SECONDS: envInt(600, { min: 60, max: 3_600 }),
    /** An admin session (the refresh cookie) ends this long after its last refresh. */
    ADMIN_SESSION_IDLE_HOURS: envInt(12, { min: 1, max: 72 }),
    /** And at the latest this long after the sign-in, however often it refreshes. */
    ADMIN_SESSION_MAX_DAYS: envInt(7, { min: 1, max: 30 }),
    /**
     * Admin sign-in asks for a TOTP code after the password. `false` takes the
     * second factor away from every admin (the password alone signs in, the
     * session is marked and the API warns at start): test stacks only.
     */
    ADMIN_TOTP_REQUIRED: envBoolean(true),
    /**
     * With NODE_ENV=production, ADMIN_TOTP_REQUIRED=false is refused (the process does not start) unless this is
     * exactly `test-stack-only`. Empty everywhere but a test stack; it changes nothing while the switch is on.
     */
    ADMIN_TOTP_OFF_ACK: z.string().optional(),
    /**
     * The WebAuthn relying party id of admin passkeys. Unset: the host of the panel's origin the request came
     * from. Set: a registrable suffix of every CORS_ADMIN_ORIGINS host (e.g. `example.com` for
     * `admin.example.com`), so a passkey keeps working when the panel moves to another host under it.
     */
    ADMIN_PASSKEY_RP_ID: z
      .string()
      .max(253)
      .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, 'must be a lower-case host name')
      .optional(),
    /** The previous key during a rotation: still accepted, never used to sign. */
    AUTH_JWT_PREVIOUS_KID: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
    AUTH_JWT_PREVIOUS_PUBLIC_KEY: pem('PUBLIC KEY').optional(),
    AUTH_JWT_PREVIOUS_SECRET: base64urlSecret.optional(),

    /** Feistel keys of public user ids (k1) and billing references (k2). Never rotated: every public id would change. */
    ID_PUBLIC_KEY: key32,
    ID_BILLING_KEY: key32,
    /** Peppers of the keyed hashes (phones, Google subs, device keys), by id; HASH_PEPPER_KID hashes new values. */
    HASH_PEPPERS: keyRing('HASH_PEPPERS'),
    HASH_PEPPER_KID: envInt(1, { min: 1, max: 255 }),
    /** Master keys of sealed values (phone numbers, TOTP secrets, session answers), by id; DATA_KEY_ID seals new ones. Never given to the worker. */
    DATA_KEYS: keyRing('DATA_KEYS'),
    DATA_KEY_ID: envInt(1, { min: 1, max: 255 }),
    /**
     * Keys of the provider credentials saved in the admin panel (purposes `providers.<kind>.secrets` only), by id;
     * PROVIDER_KEY_ID seals new ones. The worker holds these and not DATA_KEYS, so none of its keys opens another
     * sealed value; no key may appear in both rings. Required in production; unset elsewhere, panel entries read
     * `unreadable` and provider saves are refused (403 `read_only`), as the worker reads them without it.
     */
    PROVIDER_KEYS: keyRing('PROVIDER_KEYS').optional(),
    PROVIDER_KEY_ID: envInt(1, { min: 1, max: 255 }),
    /** Which edges are Cloudflare's: empty for the published ranges, `off`, a list, or `file:<path>`. */
    CF_EDGE_TRUST: z.string().default(''),
    /** Statement budgets: `enforce` in tests, `count` to see them, `off` in production. */
    PG_BUDGET: z.enum(['off', 'count', 'enforce']).optional(),

    /** BRAND and BRANDS_DIR (the same as the worker's); the template is refused in production. */
    ...brandEnvShape,
    /** Centrifugo connection tokens (HS256, the secret Centrifugo verifies them with); required in production. */
    CENTRIFUGO_TOKEN_HMAC_SECRET: z.string().min(32).optional(),
    /** The WebSocket URL apps connect to; default wss://<domains.realtime>/connection/websocket. */
    CENTRIFUGO_WS_URL: z.url({ protocol: /^wss?$/ }).optional(),
    /** A connection token's lifetime; a revoked one can still connect (without subscribing) until it ends. */
    REALTIME_TOKEN_TTL_SECONDS: envInt(3_600, { min: 300, max: 86_400 }),
    /** Centrifugo's server API, for the events the API publishes itself (likes, ended conversations); unset: none are published. */
    CENTRIFUGO_API_URL: envUrl(['http', 'https']).optional(),
    CENTRIFUGO_API_KEY: z.string().min(16).optional(),
    /** The key Centrifugo sends with each subscribe check (X-Realtime-Proxy-Key); unset: no subscribe-check listener. Required with CENTRIFUGO_TOKEN_HMAC_SECRET. */
    CENTRIFUGO_PROXY_KEY: z
      .string()
      .regex(/^[A-Za-z0-9_.~+/=-]{32,256}$/, 'must be 32 to 256 letters, digits or _ . ~ + / = -')
      .optional(),
    /** The port of the internal subscribe-check listener (HOST); reached on the stack network only. */
    REALTIME_PROXY_PORT: envInt(8081, { min: 1, max: 65_535 }),
    /** Replicas a chat send waits for (`WAIT n`) once its stream entry is appended; 0 (no replica): no wait. */
    WRITE_BEHIND_WAIT_REPLICAS: envInt(0, { min: 0, max: 5 }),
    WRITE_BEHIND_WAIT_MS: envInt(50, { min: 1, max: 1_000 }),

    /** The OAuth web client id Google ID tokens must be issued for (play sign-in); unset: Google sign-in is off. */
    GOOGLE_WEB_CLIENT_ID: z.string().regex(/^[0-9A-Za-z._-]{10,200}$/).optional(),
    /** SMS providers (app_config `auth.sms_routing` picks them per number); a provider without its key is not used. */
    SMS_KAVENEGAR_API_KEY: z.string().min(8).optional(),
    SMS_KAVENEGAR_TEMPLATE: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).optional(),
    SMS_SMSIR_API_KEY: z.string().min(8).optional(),
    SMS_SMSIR_TEMPLATE_ID: envInt(undefined, { min: 1 }).optional(),
    SMS_SMSIR_PARAMETER: z.string().regex(/^[A-Za-z0-9_]{1,40}$/).default('CODE'),
    SMS_TELNYX_API_KEY: z.string().min(8).optional(),
    SMS_TELNYX_VERIFY_PROFILE_ID: z.string().regex(/^[A-Za-z0-9-]{8,64}$/).optional(),
    SMS_TIMEOUT_MS: envInt(5_000, { min: 500, max: 30_000 }),
    /** The `fake` provider: `log` writes codes to the log (development), `memory` keeps them (tests), `off`. Never on in production. */
    SMS_FAKE: z.enum(['off', 'log', 'memory']).optional(),
    /** The website's origin: where the deletion forms are sent back to, and the only CORS origin of those routes; default https://<domains.legal>. */
    SITE_ORIGIN: originSchema.optional(),
    /** The app-links host (invite links `https://<host>/i/<code>`), a URL or a bare host; unset or empty: the brand's domains.links. */
    PUBLIC_LINKS_URL: publicHost,
    /** LiveKit's server API, reached directly (rooms, the room check); unset: calls answer 503. Clients get their signalling URL from the RTC settings. */
    LIVEKIT_API_URL: envUrl(['http', 'https', 'ws', 'wss']).optional(),
    LIVEKIT_API_KEY: z.string().regex(/^[A-Za-z0-9_-]{3,128}$/).optional(),
    LIVEKIT_API_SECRET: z.string().min(32).optional(),
    /** Keys the opaque per-call identities (`u:<hmac>`); the worker uses the same value. */
    LIVEKIT_IDENTITY_SECRET: z.string().min(32).optional(),
    /** Signs the origins document (Ed25519 seed, 32 bytes base64url; `origins:keygen` makes one). Required in production; unset elsewhere: GET /v1/origins answers 503. */
    ORIGINS_SIGNING_KEY: z
      .string()
      .regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/, 'must be an Ed25519 seed: 32 bytes in base64url (43 characters)')
      .optional(),
    /** The id apps know the signing key by (brand.json `origins.publicKeys`). */
    ORIGINS_SIGNING_KID: z.string().regex(/^[A-Za-z0-9._-]{1,32}$/).default('o1'),
    /** How long a signed origins document stays valid. */
    ORIGINS_TTL_DAYS: envInt(30, { min: 2, max: 365 }),
    /**
     * The panel's Cafe Bazaar actions, once a sandbox call confirmed their
     * request shapes: `refund` (a consumable's refund) and `cancel` (a
     * subscription's stop of renewal). Empty (the default): neither is offered.
     */
    BAZAAR_ADMIN_ACTIONS: envList().pipe(z.array(z.enum(['refund', 'cancel']))),
    /** The alert channels (ALERT_*: a Telegram bot and chat, and/or an HTTPS webhook), the same as the worker's; none: no alert check runs. */
    ...alertEnvShape,
  })
  .superRefine((env, ctx) => {
    const need = (key: keyof typeof env, why: string): void => {
      if (env[key] === undefined) ctx.addIssue({ code: 'custom', path: [key], message: `required ${why}` });
    };
    if (env.AUTH_JWT_ALG === 'EdDSA') {
      need('AUTH_JWT_PRIVATE_KEY', 'when AUTH_JWT_ALG is EdDSA');
      need('AUTH_JWT_PUBLIC_KEY', 'when AUTH_JWT_ALG is EdDSA');
      if (env.AUTH_JWT_PREVIOUS_KID) need('AUTH_JWT_PREVIOUS_PUBLIC_KEY', 'with AUTH_JWT_PREVIOUS_KID');
    } else {
      need('AUTH_JWT_SECRET', 'when AUTH_JWT_ALG is HS256');
      if (env.AUTH_JWT_PREVIOUS_KID) need('AUTH_JWT_PREVIOUS_SECRET', 'with AUTH_JWT_PREVIOUS_KID');
    }
    if (env.ID_PUBLIC_KEY === env.ID_BILLING_KEY) {
      ctx.addIssue({ code: 'custom', path: ['ID_BILLING_KEY'], message: 'must differ from ID_PUBLIC_KEY' });
    }
    const dataRing = ringOf(env.DATA_KEYS, 'DATA_KEYS');
    const providerRing = env.PROVIDER_KEYS !== undefined ? ringOf(env.PROVIDER_KEYS, 'PROVIDER_KEYS') : null;
    if (dataRing && !dataRing.has(env.DATA_KEY_ID)) ctx.addIssue({ code: 'custom', path: ['DATA_KEY_ID'], message: 'is not a key of DATA_KEYS' });
    if (providerRing && !providerRing.has(env.PROVIDER_KEY_ID)) ctx.addIssue({ code: 'custom', path: ['PROVIDER_KEY_ID'], message: 'is not a key of PROVIDER_KEYS' });
    if (dataRing && providerRing && sharesKey(dataRing, providerRing)) ctx.addIssue({ code: 'custom', path: ['PROVIDER_KEYS'], message: 'must not hold a key of DATA_KEYS' });
    if (env.NODE_ENV === 'production') need('PROVIDER_KEYS', 'in production (the panel\'s provider credentials; a ring of its own, not one of DATA_KEYS)');
    if (env.NODE_ENV === 'production' && !env.ADMIN_TOTP_REQUIRED && env.ADMIN_TOTP_OFF_ACK !== ADMIN_TOTP_OFF_ACK_VALUE) {
      // Names the variables, never their values.
      ctx.addIssue({
        code: 'custom',
        path: ['ADMIN_TOTP_REQUIRED'],
        message: `may be false in production only with ADMIN_TOTP_OFF_ACK=${ADMIN_TOTP_OFF_ACK_VALUE} beside it (test stacks); otherwise keep the second factor on`,
      });
    }
    if (env.ADMIN_PASSKEY_RP_ID !== undefined) {
      const problem = passkeyRpIdProblem(env.ADMIN_PASSKEY_RP_ID, env.CORS_ADMIN_ORIGINS);
      if (problem) ctx.addIssue({ code: 'custom', path: ['ADMIN_PASSKEY_RP_ID'], message: problem });
    }
    if (env.PG_BUDGET === 'enforce' && env.NODE_ENV === 'production') {
      ctx.addIssue({ code: 'custom', path: ['PG_BUDGET'], message: 'enforce refuses statements: tests only' });
    }
    if (env.ADMIN_ACCESS_TOKEN_TTL_SECONDS > env.AUTH_ACCESS_TOKEN_TTL_SECONDS) {
      ctx.addIssue({ code: 'custom', path: ['ADMIN_ACCESS_TOKEN_TTL_SECONDS'], message: 'may not be longer than AUTH_ACCESS_TOKEN_TTL_SECONDS' });
    }
    if (env.ADMIN_SESSION_IDLE_HOURS > env.ADMIN_SESSION_MAX_DAYS * 24) {
      ctx.addIssue({ code: 'custom', path: ['ADMIN_SESSION_IDLE_HOURS'], message: 'may not be longer than ADMIN_SESSION_MAX_DAYS' });
    }
    if (env.AUTH_JWT_PREVIOUS_KID !== undefined && env.AUTH_JWT_PREVIOUS_KID === env.AUTH_JWT_KID) {
      ctx.addIssue({ code: 'custom', path: ['AUTH_JWT_PREVIOUS_KID'], message: 'must differ from AUTH_JWT_KID' });
    }
    if (env.NODE_ENV === 'production' && env.BRAND === '_template') {
      ctx.addIssue({ code: 'custom', path: ['BRAND'], message: 'the template brand is not served in production' });
    }
    if (env.NODE_ENV === 'production') need('CENTRIFUGO_TOKEN_HMAC_SECRET', 'in production');
    if ((env.CENTRIFUGO_API_URL === undefined) !== (env.CENTRIFUGO_API_KEY === undefined)) {
      ctx.addIssue({ code: 'custom', path: ['CENTRIFUGO_API_KEY'], message: 'CENTRIFUGO_API_URL and CENTRIFUGO_API_KEY come together' });
    }
    if (env.NODE_ENV === 'production') need('CENTRIFUGO_API_URL', 'in production');
    // Every Centrifugo configuration of the repository sends each subscription to the subscribe check: tokens
    // minted without its listener would connect and then fail every subscription (and, without the check, a
    // revoked session's cached token would still subscribe).
    if (env.CENTRIFUGO_TOKEN_HMAC_SECRET !== undefined) need('CENTRIFUGO_PROXY_KEY', 'with CENTRIFUGO_TOKEN_HMAC_SECRET (the subscribe check Centrifugo calls)');
    if (env.CENTRIFUGO_PROXY_KEY !== undefined && (env.CENTRIFUGO_PROXY_KEY === env.CENTRIFUGO_TOKEN_HMAC_SECRET || env.CENTRIFUGO_PROXY_KEY === env.CENTRIFUGO_API_KEY)) {
      ctx.addIssue({ code: 'custom', path: ['CENTRIFUGO_PROXY_KEY'], message: 'must differ from CENTRIFUGO_TOKEN_HMAC_SECRET and CENTRIFUGO_API_KEY' });
    }
    if (env.REALTIME_PROXY_PORT === env.PORT) {
      ctx.addIssue({ code: 'custom', path: ['REALTIME_PROXY_PORT'], message: 'must differ from PORT' });
    }
    // Without it apps never learn of a host change and keep the hosts they were built with.
    if (env.NODE_ENV === 'production') need('ORIGINS_SIGNING_KEY', 'in production (the origins document; `origins:keygen` makes one)');
    if (env.SMS_KAVENEGAR_API_KEY !== undefined) need('SMS_KAVENEGAR_TEMPLATE', 'with SMS_KAVENEGAR_API_KEY');
    if (env.SMS_SMSIR_API_KEY !== undefined) need('SMS_SMSIR_TEMPLATE_ID', 'with SMS_SMSIR_API_KEY');
    if (env.SMS_TELNYX_API_KEY !== undefined) need('SMS_TELNYX_VERIFY_PROFILE_ID', 'with SMS_TELNYX_API_KEY');
    if (env.NODE_ENV === 'production' && env.SMS_FAKE !== undefined && env.SMS_FAKE !== 'off') {
      ctx.addIssue({ code: 'custom', path: ['SMS_FAKE'], message: 'the fake SMS provider is never used in production' });
    }
    const livekit = [env.LIVEKIT_API_URL, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET, env.LIVEKIT_IDENTITY_SECRET];
    if (livekit.some((v) => v !== undefined) && livekit.some((v) => v === undefined)) {
      ctx.addIssue({ code: 'custom', path: ['LIVEKIT_API_URL'], message: 'LIVEKIT_API_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET and LIVEKIT_IDENTITY_SECRET come together' });
    }
    if (env.LIVEKIT_IDENTITY_SECRET !== undefined && env.LIVEKIT_IDENTITY_SECRET === env.LIVEKIT_API_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['LIVEKIT_IDENTITY_SECRET'], message: 'must differ from LIVEKIT_API_SECRET' });
    }
    if (env.NODE_ENV === 'production' && env.LOG_PRETTY) {
      ctx.addIssue({ code: 'custom', path: ['LOG_PRETTY'], message: 'must be off in production (logs are JSON lines)' });
    }
    checkAlertEnv(env, (path, message) => ctx.addIssue({ code: 'custom', path: [path], message }));
  });

export type ApiEnv = z.output<typeof envSchema>;

/** Every variable this process reads; .env.example lists each one (a test compares them). */
export const envVariables: readonly string[] = Object.keys(envSchema.shape);

/** Fastify's trustProxy: none, all, the nearest N hops, or these addresses/CIDRs. */
export type TrustProxy = boolean | string[] | ((address: string, hop: number) => boolean);

export interface SigningKeyConfig {
  kid: string;
  /** PEM (EdDSA) or base64url secret (HS256). */
  privateKey?: string | undefined;
  publicKey?: string | undefined;
  secret?: string | undefined;
}

export interface ApiConfig {
  env: ApiEnv['NODE_ENV'];
  host: string;
  port: number;
  log: { level: ApiEnv['LOG_LEVEL']; pretty: boolean };
  trustProxy: TrustProxy;
  bodyLimitBytes: number;
  corsAdminOrigins: string[];
  database: {
    url: string;
    target: ApiEnv['DATABASE_TARGET'];
    applicationName: string;
    poolMax: number;
    statementTimeoutMs: number;
    idleInTransactionTimeoutMs: number;
    connectTimeoutMs: number;
  };
  /** kv-core, and kv-cache (`cacheUrl`, undefined: the same instance). */
  redis: { url: string; cacheUrl: string | undefined; keyPrefix: string };
  rateLimit: { max: number; windowMs: number };
  openapi: { enabled: boolean };
  readiness: { timeoutMs: number; cacheMs: number };
  shutdown: { drainMs: number; timeoutMs: number };
  auth: {
    alg: ApiEnv['AUTH_JWT_ALG'];
    issuer: string;
    accessTokenTtlSeconds: number;
    clockSkewSeconds: number;
    current: SigningKeyConfig;
    previous?: SigningKeyConfig | undefined;
  };
  /** Admin sign-in: the access token's lifetime, the session's idle and absolute limits, and whether a TOTP code is required. */
  admin: {
    accessTokenTtlSeconds: number;
    sessionIdleSeconds: number;
    sessionMaxSeconds: number;
    totpRequired: boolean;
    /** ADMIN_TOTP_OFF_ACK is `test-stack-only` (required in production while totpRequired is false). */
    totpOffAck: boolean;
    /** ADMIN_PASSKEY_RP_ID; null: each passkey ceremony uses the host of the request's panel origin. */
    passkeyRpId: string | null;
  };
  ids: { publicKey: string; billingKey: string };
  /** `providerKeys` is always set in production; undefined elsewhere when PROVIDER_KEYS is unset (panel provider entries unreadable, saves refused). */
  secrets: { hashPeppers: string; hashPepperKid: number; dataKeys: string; dataKeyId: number; providerKeys: string | undefined; providerKeyId: number };
  edgeTrust: string;
  pgBudget: 'off' | 'count' | 'enforce';
  brand: { id: string; dir: string | undefined };
  realtime: {
    tokenSecret: string | undefined;
    wsUrl: string | undefined;
    tokenTtlSeconds: number;
    /** Centrifugo's server API; undefined: the API publishes nothing. */
    api: { apiUrl: string; apiKey: string } | undefined;
    /** The internal subscribe-check listener; undefined without CENTRIFUGO_PROXY_KEY. */
    proxy: { key: string; port: number } | undefined;
  };
  /** The chat send's wait for replicas after its stream append (0: none). */
  writeBehind: { waitReplicas: number; waitTimeoutMs: number };
  google: { webClientId: string | undefined };
  sms: {
    kavenegar: { apiKey: string; template: string } | undefined;
    smsir: { apiKey: string; templateId: number; parameter: string } | undefined;
    telnyx: { apiKey: string; verifyProfileId: string } | undefined;
    timeoutMs: number;
    fake: 'off' | 'log' | 'memory';
  };
  /** Object storage and the CDN of photos; undefined without S3_* (the photo routes answer 503). */
  storage: StorageConfig | undefined;
  /**
   * The storage pool's switches: plain http and FTP to a member (never in
   * production), and the private addresses a member may be at, one by one.
   */
  storagePool: { allowInsecure: boolean; privateAllow: string[]; backupKeepDays: number };
  /** The website's origin (account deletion without signing in); undefined: https://<the brand's domains.legal>. */
  siteOrigin: string | undefined;
  /** The app-links host; undefined: the brand's domains.links. */
  linksHost: string | undefined;
  /** LiveKit's server API and the identity key of calls; undefined: calls answer 503. */
  livekit: { apiUrl: string; apiKey: string; apiSecret: string; identitySecret: string } | undefined;
  /** The origins document's signing key (always set in production; undefined: not served) and lifetime. */
  origins: { signingKey: string | undefined; kid: string; ttlSeconds: number };
  /**
   * Store credentials; a store left undefined answers 503 store_unavailable on its purchase routes.
   * `playIntegrity`: the sign-in code request's Play Integrity check (undefined: off).
   */
  store: StoreConfig;
  /** The admin actions offered for Cafe Bazaar (BAZAAR_ADMIN_ACTIONS); never beyond the documented ones. */
  bazaarAdminActions: AdminStoreActions;
  /** The alert channels and their language; no channel: no alert check runs. Secrets: never logged or answered. */
  alerts: AlertConfig;
}

function parseTrustProxy(value: string): TrustProxy {
  const trimmed = value.trim().toLowerCase();
  if (trimmed === 'false' || trimmed === '') return false;
  if (trimmed === 'true') return true;
  if (/^\d+$/.test(trimmed)) {
    const hops = Number(trimmed);
    // proxy-addr counts hops from the socket outwards, starting at 0.
    return (_address, hop) => hop < hops;
  }
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** The pool's two switches the API reads, checked as the worker checks them (a range or insecure transport in production refused). */
function storagePoolOf(env: { NODE_ENV: ApiConfig['env']; STORAGE_ALLOW_INSECURE: boolean; STORAGE_PRIVATE_ALLOW?: string | undefined; BACKUP_KEEP_DAYS: number }): ApiConfig['storagePool'] {
  // The worker-only switches take their defaults here; only the two above are read.
  const flags = storagePoolFlagsOf({ ...env, STORAGE_CONCURRENCY: 8, STORAGE_CTL_CONCURRENCY: 2, STORAGE_PRIMARY_MAX_RPS: 50, STORAGE_REPAIR_CAP: 50_000 });
  return { allowInsecure: flags.allowInsecure, privateAllow: flags.privateAllow, backupKeepDays: env.BACKUP_KEEP_DAYS };
}

export function loadConfig(source: Env = process.env): ApiConfig {
  const env = parseEnv(envSchema, source);
  return {
    env: env.NODE_ENV,
    host: env.HOST,
    port: env.PORT,
    log: { level: env.LOG_LEVEL, pretty: env.LOG_PRETTY },
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    bodyLimitBytes: env.BODY_LIMIT_BYTES,
    corsAdminOrigins: env.CORS_ADMIN_ORIGINS,
    database: {
      url: env.DATABASE_URL,
      target: env.DATABASE_TARGET,
      applicationName: env.DATABASE_APPLICATION_NAME,
      poolMax: env.DATABASE_POOL_MAX,
      statementTimeoutMs: env.DATABASE_STATEMENT_TIMEOUT_MS,
      idleInTransactionTimeoutMs: env.DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS,
      connectTimeoutMs: env.DATABASE_CONNECT_TIMEOUT_MS,
    },
    redis: { url: env.REDIS_URL, cacheUrl: env.REDIS_CACHE_URL, keyPrefix: env.REDIS_KEY_PREFIX },
    rateLimit: { max: env.RATE_LIMIT_MAX, windowMs: env.RATE_LIMIT_WINDOW_MS },
    openapi: { enabled: env.OPENAPI_ENABLED },
    readiness: { timeoutMs: env.READINESS_TIMEOUT_MS, cacheMs: env.READINESS_CACHE_MS },
    shutdown: { drainMs: env.SHUTDOWN_DRAIN_MS, timeoutMs: env.SHUTDOWN_TIMEOUT_MS },
    auth: {
      alg: env.AUTH_JWT_ALG,
      issuer: env.AUTH_JWT_ISSUER,
      accessTokenTtlSeconds: env.AUTH_ACCESS_TOKEN_TTL_SECONDS,
      clockSkewSeconds: env.AUTH_CLOCK_SKEW_SECONDS,
      current: {
        kid: env.AUTH_JWT_KID,
        privateKey: env.AUTH_JWT_PRIVATE_KEY,
        publicKey: env.AUTH_JWT_PUBLIC_KEY,
        secret: env.AUTH_JWT_SECRET,
      },
      previous: env.AUTH_JWT_PREVIOUS_KID
        ? {
            kid: env.AUTH_JWT_PREVIOUS_KID,
            publicKey: env.AUTH_JWT_PREVIOUS_PUBLIC_KEY,
            secret: env.AUTH_JWT_PREVIOUS_SECRET,
          }
        : undefined,
    },
    admin: {
      accessTokenTtlSeconds: env.ADMIN_ACCESS_TOKEN_TTL_SECONDS,
      sessionIdleSeconds: env.ADMIN_SESSION_IDLE_HOURS * 3_600,
      sessionMaxSeconds: env.ADMIN_SESSION_MAX_DAYS * 86_400,
      totpRequired: env.ADMIN_TOTP_REQUIRED,
      totpOffAck: env.ADMIN_TOTP_OFF_ACK === ADMIN_TOTP_OFF_ACK_VALUE,
      passkeyRpId: env.ADMIN_PASSKEY_RP_ID ?? null,
    },
    ids: { publicKey: env.ID_PUBLIC_KEY, billingKey: env.ID_BILLING_KEY },
    secrets: {
      hashPeppers: env.HASH_PEPPERS,
      hashPepperKid: env.HASH_PEPPER_KID,
      dataKeys: env.DATA_KEYS,
      dataKeyId: env.DATA_KEY_ID,
      providerKeys: env.PROVIDER_KEYS,
      providerKeyId: env.PROVIDER_KEY_ID,
    },
    edgeTrust: env.CF_EDGE_TRUST,
    pgBudget: env.PG_BUDGET ?? (env.NODE_ENV === 'test' ? 'enforce' : 'off'),
    brand: { id: env.BRAND, dir: env.BRANDS_DIR },
    realtime: {
      tokenSecret: env.CENTRIFUGO_TOKEN_HMAC_SECRET,
      wsUrl: env.CENTRIFUGO_WS_URL,
      tokenTtlSeconds: env.REALTIME_TOKEN_TTL_SECONDS,
      api: env.CENTRIFUGO_API_URL && env.CENTRIFUGO_API_KEY ? { apiUrl: env.CENTRIFUGO_API_URL, apiKey: env.CENTRIFUGO_API_KEY } : undefined,
      proxy: env.CENTRIFUGO_PROXY_KEY ? { key: env.CENTRIFUGO_PROXY_KEY, port: env.REALTIME_PROXY_PORT } : undefined,
    },
    writeBehind: { waitReplicas: env.WRITE_BEHIND_WAIT_REPLICAS, waitTimeoutMs: env.WRITE_BEHIND_WAIT_MS },
    google: { webClientId: env.GOOGLE_WEB_CLIENT_ID },
    sms: {
      kavenegar:
        env.SMS_KAVENEGAR_API_KEY && env.SMS_KAVENEGAR_TEMPLATE
          ? { apiKey: env.SMS_KAVENEGAR_API_KEY, template: env.SMS_KAVENEGAR_TEMPLATE }
          : undefined,
      smsir:
        env.SMS_SMSIR_API_KEY && env.SMS_SMSIR_TEMPLATE_ID !== undefined
          ? { apiKey: env.SMS_SMSIR_API_KEY, templateId: env.SMS_SMSIR_TEMPLATE_ID, parameter: env.SMS_SMSIR_PARAMETER }
          : undefined,
      telnyx:
        env.SMS_TELNYX_API_KEY && env.SMS_TELNYX_VERIFY_PROFILE_ID
          ? { apiKey: env.SMS_TELNYX_API_KEY, verifyProfileId: env.SMS_TELNYX_VERIFY_PROFILE_ID }
          : undefined,
      timeoutMs: env.SMS_TIMEOUT_MS,
      fake: env.SMS_FAKE ?? (env.NODE_ENV === 'production' ? 'off' : env.NODE_ENV === 'test' ? 'memory' : 'log'),
    },
    storage: storageConfigOf(env),
    storagePool: storagePoolOf(env),
    siteOrigin: env.SITE_ORIGIN,
    linksHost: env.PUBLIC_LINKS_URL,
    livekit:
      env.LIVEKIT_API_URL && env.LIVEKIT_API_KEY && env.LIVEKIT_API_SECRET && env.LIVEKIT_IDENTITY_SECRET
        ? { apiUrl: env.LIVEKIT_API_URL, apiKey: env.LIVEKIT_API_KEY, apiSecret: env.LIVEKIT_API_SECRET, identitySecret: env.LIVEKIT_IDENTITY_SECRET }
        : undefined,
    origins: { signingKey: env.ORIGINS_SIGNING_KEY, kid: env.ORIGINS_SIGNING_KID, ttlSeconds: env.ORIGINS_TTL_DAYS * 86_400 },
    store: storeConfigOf(env),
    bazaarAdminActions: {
      subscription: env.BAZAAR_ADMIN_ACTIONS.includes('cancel') ? ['cancel'] : [],
      consumable: env.BAZAAR_ADMIN_ACTIONS.includes('refund') ? ['refund'] : [],
    },
    alerts: alertConfigOf(env),
  };
}
