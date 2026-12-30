import { z } from 'zod';
import { PUBLIC_UID_PATTERN, timeSchema } from './common.js';

/** The one personal channel of a user: `user:#<publicUid>` (a Centrifugo user-limited channel). */
export function userChannel(publicUid: string): string {
  if (!PUBLIC_UID_PATTERN.test(publicUid)) throw new TypeError('not a public user id');
  return `user:#${publicUid}`;
}

/**
 * The one channel of a phone's quiet connection, kept while the app is not
 * open: `news:#<publicUid>`. It says only that a push waits. A connection
 * that may subscribe to it may not subscribe to `user:#`, whose subscribers
 * are the people shown as online.
 */
export function newsChannel(publicUid: string): string {
  if (!PUBLIC_UID_PATTERN.test(publicUid)) throw new TypeError('not a public user id');
  return `news:#${publicUid}`;
}

/**
 * The one channel every connected app shares (Centrifugo namespace `cfg`:
 * any connected client may subscribe, no subscribe check, no presence, no
 * history). It carries `config` events only, published by the worker.
 */
export const BROADCAST_CHANNEL = 'cfg:all';

/**
 * The `meta` claim of a connection token, which Centrifugo hands the
 * subscribe check of every subscription on that connection: the session
 * (`sid`) and the issue time of the access token it was minted with (`ati`,
 * unix seconds), checked against the access-token deny list. `bg`: a phone's
 * quiet connection ({@link newsChannel}), which nobody sees as "online".
 * Not strict: keys added later do not refuse a connection.
 */
export const realtimeConnectionMetaSchema = z.object({
  sid: z.string().regex(/^[1-9][0-9]{0,18}$/),
  ati: z.number().int().positive(),
  bg: z.literal(true).optional(),
});
export type RealtimeConnectionMeta = z.infer<typeof realtimeConnectionMetaSchema>;

/** The disconnect a refused subscription closes its connection with: a terminal code (4500-4999), so the client does not reconnect with the same token. */
export const REALTIME_DISCONNECT_REVOKED = { code: 4501, reason: 'revoked' } as const;

/**
 * `POST /v1/realtime/token`: a connection token for the personal channel,
 * and the shared channel the app subscribes to after it (`broadcast`; absent:
 * none, and the app does not make one up).
 */
export const realtimeTokenSchema = z.object({
  wsUrl: z.url({ protocol: /^wss?$/ }),
  token: z.string().min(1),
  expiresAt: timeSchema,
  channel: z.string().regex(/^user:#[a-z2-7]{13}$/),
  broadcast: z.string().regex(/^cfg:[a-z0-9_]{1,32}$/).optional(),
});
export type RealtimeToken = z.infer<typeof realtimeTokenSchema>;
