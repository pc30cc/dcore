/**
 * Valkey key names, in one place. Every name carries the deployment prefix
 * (`REDIS_KEY_PREFIX`, e.g. `app:`), so several environments can share an
 * instance; clients are created without ioredis' own `keyPrefix`, and Lua
 * scripts get the full names in `KEYS[]`.
 *
 * `<uid>` is the raw user id (decimal), never the public id: these names
 * stay on the server.
 */

const PREFIX = /^[a-z0-9][a-z0-9:_-]{0,31}:$/;
const SEGMENT = /^[A-Za-z0-9._:+-]{1,200}$/;

function seg(value: string | number | bigint): string {
  const text = String(value);
  if (!SEGMENT.test(text)) throw new TypeError(`"${text.slice(0, 40)}" cannot be part of a key name`);
  return text;
}

/** `YYYYMMDD` in UTC, the day part of daily keys. */
export function utcDay(time: Date | number): string {
  return new Date(time).toISOString().slice(0, 10).replaceAll('-', '');
}

export type KeyBuilder = ReturnType<typeof createKeys>;

export function createKeys(prefix: string) {
  if (!PREFIX.test(prefix)) throw new TypeError('the key prefix must be lowercase and end with ":"');
  const k = (...parts: (string | number | bigint)[]): string => prefix + parts.map(seg).join(':');
  return {
    prefix,
    /** Any other name under the prefix; prefer a named builder. */
    raw: k,

    // Ids and leases
    idLease: (generator: number) => k('idgen', generator),
    jobLease: (job: string) => k('lease', job),

    // Sessions
    denySession: (sid: string | bigint) => k('deny', 'sid', sid),
    denyUser: (uid: string | bigint) => k('deny', 'uid', uid),
    refreshGrace: (sid: string | bigint) => k('rtg', sid),

    // Sign-in
    otp: (phoneHash: string) => k('otp', phoneHash),
    otpPhoneLimit: (phoneHash: string) => k('otp', 'rl', 'p', phoneHash),
    otpIpLimit: (ip: string) => k('otp', 'rl', 'ip', ip),
    otpPrefixLimit: (prefix: string, hour: string) => k('otp', 'rl', 'cc', prefix, hour),
    otpChallenge: (challengeId: string) => k('otp', 'c', challengeId),
    otpResendWait: (phoneHash: string) => k('otp', 'rl', 'w', phoneHash),
    otpVerifyIpLimit: (ip: string) => k('otp', 'rl', 'v', ip),
    otpInstallLimit: (installId: string) => k('otp', 'rl', 'i', installId),
    otpReviewWrong: (phoneHash: string) => k('otp', 'rl', 'rv', phoneHash),
    signInIpLimit: (route: string, ip: string) => k('si', 'rl', route, ip),
    googleNonce: (nonceId: string) => k('gn', nonceId),
    /** An admin's sign-in between the password and the TOTP code (kv-core, 5 min, single use), by the token's SHA-256. */
    adminMfa: (tokenHash: string) => k('adm', 'mfa', tokenHash),
    /** Admin logins from every address together (fixed window, kv-core). */
    adminLoginLimit: () => k('adm', 'rl', 'login'),
    deletionRequest: (token: string) => k('delreq', token),
    deletionRequestByPhone: (phoneHash: string) => k('delreq', 'p', phoneHash),
    minorPhone: (phoneHash: string) => k('minor', phoneHash),
    minorDevice: (deviceKeyHash: string) => k('minor', 'd', deviceKeyHash),
    rateLimit: (route: string, key: string) => k('rl', route, key),

    // Own account
    meVersion: (uid: string | bigint) => k('mev', uid),
    /** `shape`: the generation of the cached view's form, so builds that read `account_view()` differently never share a view. */
    meView: (uid: string | bigint, version: number, shape: number) => k('me', uid, version, `s${shape}`),
    location: (uid: string | bigint) => k('loc', uid),
    device: (did: string | bigint) => k('dev', did),
    upload: (photoId: string | bigint) => k('up', photoId),
    entitlements: (uid: string | bigint, store: number) => k('ent', uid, store),
    /** Moves after every change of a person's subscriptions or wallet (kv-core): cached entitlements of an older version are not used. */
    entitlementsVersion: (uid: string | bigint) => k('entv', uid),
    /** Moves after every wallet change (kv-core): cached entitlements of an older wallet version are not shown, the plan in them still counts. */
    entitlementsWalletVersion: (uid: string | bigint) => k('entwv', uid),
    /** Set (kv-core) once the person was told that the period of a suspension or ban ended, so a later run of its end job tells nothing. */
    moderationEndTold: (actionId: string | bigint) => k('mend', actionId),

    // Store purchases: one verification per token at a time and the Play RTDN dedupe (kv-core); the
    // record of a token the server has verified, so a repeat or a restore costs no statement (kv-cache)
    iapLock: (tokenHash: string) => k('iap', 'lock', tokenHash),
    iapToken: (store: number, tokenHash: string) => k('iap', 't', store, tokenHash),
    /** A known token asked at the store again on the app's word (kv-core, NX, 15 min): at most once per token in that time. */
    iapReverify: (tokenHash: string) => k('iap', 'rv', tokenHash),
    rtdnSeen: (messageId: string) => k('rtdn', messageId),
    /** Up to when (epoch ms) Google Play's voided purchases have been applied (kv-core): the daily sweep's next window starts there. */
    playVoidedMark: () => k('iap', 'vd', 'wm'),
    /** Calls made to a store's API in one period (kv-core): `d<yyyymmdd>` per UTC day, `m<minute>` per minute since the epoch. */
    iapStoreCalls: (store: number, period: string) => k('iap', 'n', store, period),
    // Boosts (kv-core): the running boost's end (epoch ms) and the start lock; the per-cell zsets are `boosted`
    boostActive: (uid: string | bigint) => k('boost', uid),
    boostLock: (uid: string | bigint) => k('boost', 'lock', uid),
    /** The week's data export (kv-core, set by the API: the export's id). */
    exportRequest: (uid: string | bigint) => k('exp', uid),
    /** The export once its archive is stored (kv-core, set by the worker: its id and when its link runs out). */
    exportReady: (uid: string | bigint) => k('exp', 'r', uid),

    // Config
    configVersion: () => k('cfg', 'v'),
    catalogueVersion: () => k('cfg', 'catv'),
    configChannel: () => k('cfg', 'changed'),

    // Activity
    activeDay: (day: string) => k('la', day),
    lastSeen: (uid: string | bigint) => k('ls', uid),
    presence: (uid: string | bigint) => k('pres', uid),
    accountsHidden: () => k('vis', 'out'),
    /** People whose card changed lately (zset uid → a per-person increasing stamp, about the time in ms). */
    profilesChanged: () => k('vis', 'chg'),

    // Deck (kv-cache): the prepared queue (ids only), its metadata, the refill guard, cards, boosts, seen filters
    deckQueue: (uid: string | bigint) => k('deck', uid),
    deckMeta: (uid: string | bigint) => k('deckm', uid),
    deckLock: (uid: string | bigint) => k('deck', 'lock', uid),
    card: (uid: string | bigint, version: number | string, catalogue: number | string) => k('card', uid, version, catalogue),
    boosted: (cellR5: string | bigint) => k('bst', cellR5),
    /** Bloom filter of the people `uid` swiped in 15-day period `period`; tier 0, 1 (`:x`), 2 (`:y`). */
    seen: (uid: string | bigint, period: number, tier: 0 | 1 | 2) =>
      tier === 0 ? k('seen', uid, period) : k('seen', uid, period, tier === 1 ? 'x' : 'y'),
    seenCount: (uid: string | bigint, period: number) => k('seen', uid, period, 'n'),

    // Likes received (kv-core): weekly buckets of pending likers ({@link likeWeek}), the cap marker, the rebuilt flag
    likesIn: (uid: string | bigint, week: number) => k('lkin', uid, week),
    likesInFull: (uid: string | bigint, week: number) => k('lkin', uid, week, 'full'),
    likesReady: () => k('lk', 'ready'),
    /** The super likers among a bucket's likers (small: super likes are rationed). */
    likesInSuper: (uid: string | bigint, week: number) => k('lkin', uid, week, 's'),
    /** The day's one open like on a free plan (the liker's id), chosen once a day. */
    likesReveal: (uid: string | bigint, day: string) => k('lkr', uid, day),
    /** Set when two people matched: a like between them sent again later (a resend, a stale card) changes nothing. */
    likesMatched: (a: string | bigint, b: string | bigint) => (BigInt(a) < BigInt(b) ? k('lkm', a, b) : k('lkm', b, a)),
    /** Set while one of the two blocks the other: a like between them enters no bucket and tells nobody. */
    likesBlocked: (a: string | bigint, b: string | bigint) => (BigInt(a) < BigInt(b) ? k('lkb', a, b) : k('lkb', b, a)),
    /** Held for a minute while a super like of `target` by `actor` is paid from the wallet, so a resend cannot pay twice. */
    superLikePaying: (actor: string | bigint, target: string | bigint) => k('slp', actor, target),

    // Swipes (kv-core): daily, weekly and monthly quotas (`q:likes:<uid>:<yyyymmdd>`, `q:sl:<uid>:<yyyyww>`)
    quota: (feature: string, uid: string | bigint, period: string) => k('q', feature, uid, period),

    // Write-behind streams (kv-core): `wb:like`, `wb:match` (W3), `wb:msg` (W4), their dead letters and watermarks
    stream: (name: 'like' | 'match' | 'msg') => k('wb', name),
    streamDead: (name: 'like' | 'match' | 'msg') => k('wb', name, 'dead'),
    /** The smallest app id not yet durable in PostgreSQL for that stream (every id below it is). */
    streamWatermark: (name: 'like' | 'msg') => k('wb', name, 'wm'),

    // Conversations (matches): eligibility cache (kv-cache), lists and their versions (kv-core)
    matchState: (matchId: string | bigint) => k('mt', matchId),
    /** Set for an hour when a conversation ends, so an announcement that read the match before the end does nothing. */
    matchEnded: (matchId: string | bigint) => k('mte', matchId),
    conversationList: (uid: string | bigint) => k('cl', uid),
    conversationVersion: (uid: string | bigint) => k('cv', uid),
    /** Set while a conversation list's peers were checked against the visibility rule less than a minute ago. */
    conversationListChecked: (uid: string | bigint) => k('cl', 'ok', uid),
    /** A person's name, first photo and badge for lists, under their own-account version `mev` (kv-cache). */
    peerSummary: (uid: string | bigint, version: number) => k('ps', uid, version),

    // dashboard
    /** A day's counter (`ev:<name>:<yyyymmdd>`, kv-core, 45 days): swipes, messages, provider calls. */
    statsCounter: (name: string, day: string) => k('ev', name, day),
    /** The day's active people as a HyperLogLog (`hll:dau:<yyyymmdd>`, kv-core, 45 days), for weekly and monthly counts. */
    statsDau: (day: string) => k('hll', 'dau', day),
    /** The stats/live snapshot (JSON, kv-core, 10 min). */
    statsLive: () => k('stats', 'live'),
    /** The raw ids of test accounts (set, kv-core, 15 min), kept by stats/live and moved at once by a flip; the live read intersects it with `la:<today>`. */
    statsTestIds: () => k('stats', 'testids'),
    /** A new random value on every flip of a test flag (kv-core, no TTL; never a repeat, even after the key was lost): a TestAccounts set that loaded under another value reloads. */
    statsTestVersion: () => k('stats', 'testv'),
    /** The newest day stats/rollup finished (`YYYY-MM-DD`, kv-core, 45 days). */
    statsLastDay: () => k('stats', 'last'),
    /** A revenue read for its parameters and the newest rolled-up day (JSON, kv-cache, 5 min). */
    statsRevenue: (lastDay: string, from: string, to: string, currency: string) => k('stats', 'rev', lastDay, from, to, currency),
    /** The system/heartbeat beat (`{at, workerId}`, kv-core, 90 s); the same name as the worker's `heartbeatKey(prefix)`. */
    workerHeartbeat: () => k('worker', 'heartbeat'),

    // content
    /** A catalogue edit left discovery's filter columns to be walked again (kv-core, no TTL): the time of the latest such edit, ms. */
    catalogueDirty: () => k('cat', 'dirty'),
    /** Held for ten minutes after a `cfg:catv` bump (kv-core, PX): a bump asked for meanwhile waits. */
    catalogueBumpGate: () => k('cat', 'catv', 'gate'),
    /** A `cfg:catv` bump waits for the gate (kv-core, no TTL; the fields-resync job applies it). */
    catalogueBumpPending: () => k('cat', 'catv', 'pending'),
    /** Where an unfinished discovery walk stopped (kv-core, 1 day): `<marker>|<last user id>`, resumed while the marker is unchanged. */
    catalogueWalkCursor: () => k('cat', 'walk'),
    /** Accounts whose sensitive answers a purge deletes, recorded before the delete; their notes (own view version, `vis:chg`) not written yet (kv-core set, no TTL: emptied as they are written). */
    fieldsPurgeOwed: () => k('cat', 'purge', 'owed'),

    // revenue
    /** One admin action on a purchase at a time (the acting admin's id, kv-core, 120 s; released when it ends). */
    adminPurchaseLock: (purchaseId: string | bigint) => k('iap', 'adm', purchaseId),
    /** A grant or wallet write of one dialog (`requestId`) is done once (kv-core, 1 h; removed when its transaction fails). */
    adminOnce: (adminId: string | number, requestId: string) => k('adm', 'once', adminId, requestId),

    // growth
    /** Campaigns the tick looks at, by the time of the next look (kv-core zset, ms; no TTL). */
    campaignDue: () => k('cmp', 'due'),
    /** Campaigns sending now (kv-core set; rebuilt by the hourly sweep). */
    campaignRunning: () => k('cmp', 'running'),
    /** Why a due campaign waits (kv-core hash, id → busy | daily_limit | memory). */
    campaignHold: () => k('cmp', 'hold'),
    /** Campaigns started in a UTC day (kv-core counter, 2 days). */
    campaignStarts: (day: string) => k('cmp', 'starts', day),
    /** A campaign's recipients by the time their push is due (kv-core zset uid → ms, 4 days). */
    campaignQueue: (id: string | number) => k('cmp', id, 'q'),
    /** The last user id the campaign's prepare read (kv-core, 4 days). */
    campaignCursor: (id: string | number) => k('cmp', id, 'pc'),
    /** Set once the whole audience is queued (kv-core, 4 days). */
    campaignPrepared: (id: string | number) => k('cmp', id, 'pd'),
    /** A campaign's counters (kv-core hash, 30 days): its results until they are kept in the row. */
    campaignCounters: (id: string | number) => k('cmp', id, 'n'),
    /** Who opened the app from a campaign (kv-core HyperLogLog, 30 days). */
    campaignOpens: (id: string | number) => k('cmp', id, 'op'),
    /** A sample of at most 20,000 recipients not active on their send day (kv-core zset uid → hash, 4 days), to count who came back. */
    campaignTracked: (id: string | number) => k('cmp', id, 'r'),
    /** The campaign was cancelled: nothing more is sent (kv-core, 4 days). */
    campaignCancelled: (id: string | number) => k('cmp', id, 'x'),
    /** Campaign pushes a person got on a local day (kv-core counter, 2 days). */
    campaignPersonDay: (uid: string | bigint, day: string) => k('cmp', 'u', uid, day),
    /** An audience estimate of a draft's revision (JSON, kv-cache, 10 min). */
    campaignEstimate: (id: string | number, rev: number) => k('cmp', 'est', id, rev),
    /** A deck preview's state and result (JSON, kv-cache, 10 min), read by the admin who asked only. */
    deckPreview: (previewId: string) => k('deckpv', previewId),

    // app
    /**
     * What each process applied of the providers (kv-core hash; field `api:<hostname>` or `worker:<workerId>`, value JSON
     * `{ atMs, hash, kinds, moderation? }`; written after every rebuild and every 60 s; fields older than an hour pruned).
     */
    providersApplied: () => k('prov', 'applied'),
    /** A pool member's counters of a day (`st:m:<id>:<yyyymmdd>`, kv-core hash, 8 days): copied, copyFailed, deleted, deleteFailed, skipped, sourceMissing, lastErr, lastErrAt. */
    storageCounters: (memberId: number, day: string) => k('st', 'm', memberId, day),
    /** A member's request token bucket (`st:rl:<id>`, kv-core hash, 10 s). */
    storageRate: (memberId: number) => k('st', 'rl', memberId),
    /** A member's circuit breaker (`st:cb:<id>`, kv-core hash, no TTL). */
    storageBreaker: (memberId: number) => k('st', 'cb', memberId),
    /** A member's permits across every process (`st:sem:<id>`, kv-core sorted set holder → expiry ms; holders expire after 6 min unless renewed). */
    storageSemaphore: (memberId: number) => k('st', 'sem', memberId),
    /** One walk per member (`st:walk:<id>`, kv-core lease, 10 min, renewed per page). */
    storageWalkLease: (memberId: number) => k('st', 'walk', memberId),
    /** One delete chain per member (`st:del:<id>`, kv-core lease, 3 min, renewed per batch). */
    storageDeleteLease: (memberId: number) => k('st', 'del', memberId),
    /** A delete chain is waiting for one of the member's permits (`st:delwait:<id>`, kv-core flag, 60 s): walks yield theirs. */
    storageDeleteWaiting: (memberId: number) => k('st', 'delwait', memberId),
    /** A member's repair set (`st:dirty:<id>`, kv-core set of `<photoId>.<ver>`, capped, no TTL). */
    storageRepair: (memberId: number) => k('st', 'dirty', memberId),
    /** The repair set reached its cap: a full sync walk is owed (`st:dirtyover:<id>`, kv-core flag, until the next sync walk starts). */
    storageRepairOverflow: (memberId: number) => k('st', 'dirtyover', memberId),
    /** Orphan candidates of a member (`st:orph:<id>`, kv-core hash photoId → epoch ms of the first sighting, 21 days). */
    storageOrphans: (memberId: number) => k('st', 'orph', memberId),
    /** The oldest open, non-held delete target per member (`st:alert`, kv-core hash memberId → ms, no TTL). */
    storageAlert: () => k('st', 'alert'),
    /** Where the tick's next page of heads to unlink starts (`st:unlink`, kv-core `<userId>:<photoId>`, 7 days). */
    storageUnlinkCursor: () => k('st', 'unlink'),
    /** Recent storage changes for the dashboard (`st:recent`, kv-core list of JSON `{at, action, memberName}`, capped at 20, 7 days). */
    storageRecent: () => k('st', 'recent'),
    /** What the lanes saw of a member (`st:hl:<id>`, kv-core hash `okAt`, `okVersion`, `failAt`, `walkOffUntil`; 30 days): the tick folds it into storage_member_state. */
    storageHealth: (memberId: number) => k('st', 'hl', memberId),
    /** A member's last bucket-level verdict (`st:bv:<id>`, kv-core JSON `{at, verdict}`, 2 days): read again before a destructive step when older than a day. */
    storageVerdict: (memberId: number) => k('st', 'bv', memberId),

    // support

    // system
    /**
     * The last outcome of each scheduled or hand-started job (kv-core hash; field `<queue>/<job>`, value JSON
     * `{ atMs, ok, ms, attempt, attempts, willRetry, error, manual, summary }`: an error class and SQLSTATE only, numeric
     * summary only; one field per scheduled or runnable job, no TTL).
     */
    opsRuns: () => k('ops', 'runs'),
    /** The time of each such job's last success (kv-core hash; field `<queue>/<job>`, value epoch ms). */
    opsRunsOk: () => k('ops', 'runs', 'ok'),
  };
}

/** Like buckets kept per person: the current ISO-style week and the four before it. */
export const LIKE_BUCKET_WEEKS = 5;

/**
 * The like bucket week of a time: whole weeks since Monday 1969-12-29 UTC
 * (ISO weeks start on Monday), so consecutive weeks are consecutive numbers.
 */
export function likeWeek(time: Date | number): number {
  const ms = typeof time === 'number' ? time : time.getTime();
  return Math.floor((Math.floor(ms / 86_400_000) + 3) / 7);
}

/** The weeks whose buckets are live at `time`, oldest first (`w-4 … w`). */
export function likeWeeks(time: Date | number): number[] {
  const w = likeWeek(time);
  return Array.from({ length: LIKE_BUCKET_WEEKS }, (_, i) => w - (LIKE_BUCKET_WEEKS - 1) + i);
}
