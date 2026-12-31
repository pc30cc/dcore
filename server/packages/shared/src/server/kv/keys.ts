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
    /** The codes sent to a number that are still good, by HMAC. */
    otpCodes: (phoneHash: string) => k('otp', 'n', phoneHash),
    otpPhoneLimit: (phoneHash: string) => k('otp', 'rl', 'p', phoneHash),
    otpIpLimit: (ip: string) => k('otp', 'rl', 'ip', ip),
    otpPrefixLimit: (prefix: string, hour: string) => k('otp', 'rl', 'cc', prefix, hour),
    otpChallenge: (challengeId: string) => k('otp', 'ch', challengeId),
    otpResendWait: (phoneHash: string) => k('otp', 'rl', 'w', phoneHash),
    /** The SMS service the number's last code went through, while that code is good. */
    otpSentVia: (phoneHash: string) => k('otp', 'via', phoneHash),
    otpVerifyIpLimit: (ip: string) => k('otp', 'rl', 'v', ip),
    otpInstallLimit: (installId: string) => k('otp', 'rl', 'i', installId),
    otpReviewWrong: (phoneHash: string) => k('otp', 'rl', 'rv', phoneHash),
    signInIpLimit: (route: string, ip: string) => k('si', 'rl', route, ip),
    /** A signed-in account's changes of its sign-in methods (fixed window, kv-core), by route and raw user id. */
    signInMethodLimit: (route: string, uid: string | bigint) => k('si', 'rl', 'acct', route, uid),
    googleNonce: (nonceId: string) => k('gn', nonceId),
    /** An admin's sign-in between the password and the TOTP code (kv-core, 5 min, single use), by the token's SHA-256. */
    adminMfa: (tokenHash: string) => k('adm', 'mfa', tokenHash),
    /** The passkey challenge of that sign-in (kv-core, 5 min, single use; a newer one replaces it), by the same hash. */
    adminPasskeySignIn: (tokenHash: string) => k('adm', 'pks', tokenHash),
    /** The challenge of a passkey being added (kv-core, 5 min, single use; a newer one replaces it), by admin session. */
    adminPasskeyAdd: (sessionId: string) => k('adm', 'pka', sessionId),
    /** When an admin session last gave the password or a passkey (kv-core, 10 min): the writes that ask for it again read it. */
    adminFresh: (sessionId: string) => k('adm', 'fresh', sessionId),
    /** The passkey challenge of giving it again (kv-core, 5 min, single use; a newer one replaces it), by admin session. */
    adminPasskeyConfirm: (sessionId: string) => k('adm', 'pkc', sessionId),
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
    /** The bought plan that ended in the last days: {@link EndedPlan} (kv-core). */
    planEnded: (uid: string | bigint) => k('ended', uid),
    // Boosts (kv-core): what runs (`<end ms>` for a boost, `<end ms>:s` for a spotlight) and the start lock; the
    // per-cell zsets are `boosted` and `spotlighted`
    boostActive: (uid: string | bigint) => k('boost', uid),
    /** When a boost or a spotlight last started in an r3 cell or beside it (epoch ms, while it runs): decks built before it are refilled. */
    boostNews: (cellR3: string) => k('bstnew', cellR3),
    boostLock: (uid: string | bigint) => k('boost', 'lock', uid),
    /** The week's data export (kv-core, set by the API: the export's id). */
    exportRequest: (uid: string | bigint) => k('exp', uid),
    /** The export once its archive is stored (kv-core, set by the worker: its id and when its link runs out). */
    exportReady: (uid: string | bigint) => k('exp', 'r', uid),
    /**
     * An admin's export of the person, one per set of contents (`contents`: `m<0|1>s<0|1>[r0]`, see
     * `adminExportContentsKey`; kv-core, set by the API: the request, who asked, what goes in, earlier ones still kept).
     */
    adminExportRequest: (uid: string | bigint, contents: string) => k('exp', 'a', uid, contents),
    /** That export's record (kv-core, set by the worker: stored with its removal time, or given up). */
    adminExportRecord: (uid: string | bigint, contents: string) => k('exp', 'a', 'r', uid, contents),
    /** Set (kv-core, NX, a day) once the worker gave an admin's export up and gave the admin's count back: a give-up run twice gives it back once. */
    adminExportRefunded: (exportId: string | bigint) => k('exp', 'a', 'g', exportId),

    // Config
    configVersion: () => k('cfg', 'v'),
    catalogueVersion: () => k('cfg', 'catv'),
    configChannel: () => k('cfg', 'changed'),
    /** The floor of the shared channel's `config` announcements (kv-core, PX, holds the claim's token): one per floor per deployment. */
    configBroadcastLock: () => k('cfg', 'bc'),
    /** The last `cfg:v` announced on the shared channel (kv-core, no TTL): only ever raised, so replicas announce a version once. */
    configBroadcastVersion: () => k('cfg', 'bv'),
    /** What the phones read in the newest `cfg:v` an API process loaded, and the version that last changed it (kv-core hash, no TTL). */
    configPublic: () => k('cfg', 'pub'),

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
    /** The spotlighted people of an r5 cell (kv-core, zset uid → end ms, trimmed by the start that adds one). */
    spotlighted: (cellR5: string | bigint) => k('spt', cellR5),
    /** Bloom filter of the people `uid` swiped in 15-day period `period`; tier 0, 1 (`:x`), 2 (`:y`). */
    seen: (uid: string | bigint, period: number, tier: 0 | 1 | 2) =>
      tier === 0 ? k('seen', uid, period) : k('seen', uid, period, tier === 1 ? 'x' : 'y'),
    seenCount: (uid: string | bigint, period: number) => k('seen', uid, period, 'n'),
    /** How many swipes each person received on UTC day `day` (`YYYYMMDD`), one hash per bucket of the id's keyed hash (uid → count, two days). */
    showCounts: (day: string, bucket: number) => k('shw', day, bucket),
    /** An Explore tab's prepared list (kv-cache, at most a day): `{ b: built ms, e: [[id, ver, km|null, flags], …] }`. */
    exploreList: (uid: string | bigint, tab: string) => k('xpl', uid, tab),
    /** Lists of `uid` built up to this time (ms) no longer fit: other preferences, another place, someone blocked, their number hidden by someone (kv-cache). */
    exploreOutdated: (uid: string | bigint) => k('xplo', uid),
    /** When a person last used the app, to the minute (kv-cache, 1 h; at most one write per 5 minutes per process): Explore's online tab. */
    recentlyActive: (uid: string | bigint) => k('act', uid),

    // Likes received (kv-core): weekly buckets of pending likers ({@link likeWeek}), the cap marker, the rebuilt flag
    likesIn: (uid: string | bigint, week: number) => k('lkin', uid, week),
    likesInFull: (uid: string | bigint, week: number) => k('lkin', uid, week, 'full'),
    /** The likers of a person who are counted and named to them only once the likers' photos are approved. */
    likesHeld: (uid: string | bigint) => k('lkheld', uid),
    /** What a person sent while nobody was shown them: `l:<target>` a like, `r:<request>` a letter; told once their photos are approved. */
    heldNews: (uid: string | bigint) => k('held', uid),
    likesReady: () => k('lk', 'ready'),
    /** The super likers among a bucket's likers (small: super likes are rationed). */
    likesInSuper: (uid: string | bigint, week: number) => k('lkin', uid, week, 's'),
    /**
     * Second Look: pending likers `uid` passed (a sorted set, member the liker, score the pass in ms), newest
     * kept; a like of one of them is a match, a second pass forgets them.
     */
    likesPassed: (uid: string | bigint) => k('lk2', uid),
    /** Who opened the profile of `uid` (a sorted set, score the last view in ms): profile views. */
    profileViews: (uid: string | bigint) => k('pv', uid),
    /** People `uid` passed quickly (a sorted set, score the pass in ms; seven days, the newest 100). */
    quickPasses: (uid: string | bigint) => k('qp', uid),
    /** Likers of `uid` with priority likes (a sorted set, score the like in ms): first in the likes list and the deck. */
    likesPriority: (uid: string | bigint) => k('lkp', uid),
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

    // Automatic detectors (kv-core)
    /** A person's swipes in an hour (`sp:sw:<uid>:<hour>`, hours since the epoch; hash `n` swipes, `l` likes and super likes; 2 h). */
    spamSwipes: (uid: string | bigint, hour: number) => k('sp', 'sw', uid, hour),
    /** The conversations one text went to (`sp:cp:<uid>:<hash>`, the keyed hash of the normalised text; HyperLogLog of match ids; 24 h). */
    spamCopied: (uid: string | bigint, hash: string) => k('sp', 'cp', uid, hash),
    /** The new conversations (match ids) and request targets (user ids) a person sent a link or a contact to (`sp:el:<uid>`, HyperLogLog; 24 h). */
    spamEarlyLinks: (uid: string | bigint) => k('sp', 'el', uid),
    /** A detector filed on a person (`sp:fired:<detector>:<uid>`, NX, 24 h): at most one report a day. */
    spamFired: (detector: string, uid: string | bigint) => k('sp', 'fired', detector, uid),
    /** A detector's report on a person was closed with no violation (`sp:quiet:<detector>:<uid>`, 14 days): it files none meanwhile. */
    spamQuiet: (detector: string, uid: string | bigint) => k('sp', 'quiet', detector, uid),
    /** Shadowbanned user ids (kv-core set, no TTL; once built it always holds the member `0`): kept by the moderation effects and the purge, rebuilt hourly by the quality job. */
    shadowbanned: () => k('sb', 'ids'),
    /** The quality job's rebuild of {@link shadowbanned} before its RENAME over it (kv-core set, briefly). */
    shadowbannedRebuild: () => k('sb', 'ids', 'new'),

    // Decision counters (kv-core): the like-rate and like-giving rate of discovery
    /** A person's decisions per like week (hash `<w>:r|l|m|g`: received, likes received, made, likes made; 35 days from the last write). */
    decisions: (uid: string | bigint) => k('pq', uid),
    /** Everyone's decisions per like week (the same fields, 35 days from the last write): the priors. */
    decisionsAll: () => k('pq', 'all'),
    /** People whose decision counters moved since the quality job last read them (set, no TTL). */
    decisionsDirty: () => k('pq', 'dirty'),
    /** The quality job's lease (kv-core, PX). */
    qualityLease: () => k('pq', 'lease'),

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
    /** Quiet-turn reminders that are due (kv-core zset, member `<m>:<uid>:t|m`, score the due time in ms). */
    nudgeDue: () => k('nudge', 'due'),
    /** The day's reminder of a person was sent (kv-core, NX, 24 h). */
    nudgeDay: (uid: string | bigint) => k('nudge', 'day', uid),
    /** A GIF an answer listed (`gifm:<id>`, kv-cache JSON `{ w, h, s, a }`: size, still and animation source URLs; 30 days): what a send and the media route read. */
    gifMeta: (id: string) => k('gifm', id),
    /** A GIF search answer (`gif:a:<hash>`, kv-cache JSON page; the hash is keyed, never the query text). */
    gifAnswer: (hash: string) => k('gif', 'a', hash),
    /** The GIF provider calls of a UTC day (`gif:calls:<YYYY-MM-DD>`, kv-core counter, 3 days). */
    gifCalls: (day: string) => k('gif', 'calls', day),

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
    /** The API's response-time histogram of a surface (`app`, `admin`) and UTC minute (minutes since the epoch): a hash, kv-core, 2 hours. */
    apiLatency: (surface: string, minute: number) => k('apilat', surface, minute),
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
    /** Moves after every save of a help article (kv-core version counter): `GET /v1/help`'s ETag and its cache key. */
    helpVersion: () => k('help', 'v'),
    /** A built `GET /v1/help` document (`help:<v>:<store>:<locale>`, kv-cache JSON, 7 days). */
    helpDocument: (version: number, store: string, locale: string) => k('help', version, store, locale),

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
    /** Why a due campaign waits (kv-core hash, id → busy | daily_limit | memory), or that a brake stopped one (paused: until somebody lets it go on). */
    campaignHold: () => k('cmp', 'hold'),
    /** When somebody let a campaign go on that a brake had stopped (kv-core hash, id → ms, until it ends). */
    campaignResumed: () => k('cmp', 'resumed'),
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
    /** Who did `event` (shown, tapped, dismissed) of an announcement: public ids (kv-core HyperLogLog, until 30 days after its end). */
    announcementEvents: (id: string | number, event: string) => k('an', id, event),
    /** A deck preview's state and result (JSON, kv-cache, 10 min), read by the admin who asked only. */
    deckPreview: (previewId: string) => k('deckpv', previewId),
    /** Social map snapshot (kv-cache, rebuilt every 5 min): resolution-3 cell (hex) → people on the map in it. */
    socialMapIndex: () => k('socmap', 'idx'),
    /** Social map snapshot of one resolution-3 cell (kv-cache hash): resolution-7 cell (hex) → people on the map; with `res` 5, its resolution-5 cells. */
    socialMapCells: (r3: string, res: 5 | 7 = 7) => (res === 7 ? k('socmap', r3) : k('socmap', r3, 'r5')),
    /** When the social map snapshot was built and what it counted (JSON `{ at, members, onMap }`, kv-cache). */
    socialMapMeta: () => k('socmap', 'meta'),
    /** A person's social list (`soc:<uid>:<cell|near>.<purpose>`, kv-cache, 10 min): `{ b: built ms, e: [[id, ver, km|null, purposes, flags, line|null], …] }`. */
    socialList: (uid: string | bigint, key: string) => k('soc', uid, key),
    /** Social lists of `uid` (people and plans) built up to this time (ms) no longer fit: their number was hidden by someone, or is another one now (kv-cache, 15 min). */
    socialOutdated: (uid: string | bigint) => k('soco', uid),
    /**
     * The resolution-5 cell (hex) a person's social map opens at, or `-`; then, after a `|`, the resolution-7 cells of the
     * people on the map who have hidden the person's number, with commas between: one less there (kv-cache, 10 min).
     */
    socialHome: (uid: string | bigint) => k('socme', uid),
    /** People whose social line changed or was cleared lately (kv-core zset uid → ms, kept 15 min): lists built before drop it. */
    socialLineChanged: () => k('soc', 'lc'),
    /** Set for an hour after a wave push to a person (kv-core): at most one an hour. */
    socialWavePush: (uid: string | bigint) => k('socw', uid),
    /**
     * A social counter of a UTC day (`socd:<name>:<yyyymmdd>`, kv-core, 100 days): waves, chats, members, plans posted,
     * requests to join sent, requests accepted.
     */
    socialDay: (name: 'waves' | 'chats' | 'members' | 'plans' | 'plan_requests' | 'plan_accepted', day: string) => k('socd', name, day),
    /**
     * A plan's live state (kv-core hash, until an hour after its end): `s` its status code, `g` the guests going,
     * `r:<uid>` a person's request status code. Written by every change; a list built before reads it over its own copy.
     */
    socialPlan: (planId: string | bigint) => k('splan', planId),
    /** Set for an hour after a push to a plan's host about requests to join (kv-core): at most one an hour per plan. */
    socialPlanPush: (planId: string | bigint) => k('splanw', planId),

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
    /** A member's last attempt at a database backup copy (`st:bk:<id>`, kv-core hash `at`, `ok` 1|0, `code`; 30 days). */
    storageBackupAttempt: (memberId: number) => k('st', 'bk', memberId),
    /**
     * A member's database backup copy names whose upload may still be in progress (`st:bkp:<id>`, kv-core set of
     * object names; 30 days, renewed on each add): added before an S3 copy's upload starts, taken out once the copy is
     * proven whole or its exact name lists no upload in progress.
     */
    storageBackupPending: (memberId: number) => k('st', 'bkp', memberId),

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
    /**
     * The newest kv-backup run (kv-core hash, no TTL, replaced whole by each run of deploy/valkey/kv-backup.sh, which
     * builds the name itself): `outcome` (kvBackupOutcomes), `at` (when it ended, epoch ms), `size` (the encrypted
     * file in bytes, once one was written). Never a URL, key or file name.
     */
    opsKvBackup: () => k('ops', 'kvbackup'),
    /** Which process runs the alert checks (kv-core, `SET NX EX 70`, renewed by its holder each minute; value: a random holder id). */
    alertLease: () => k('alert', 'lease'),
    /** A kind's last firing message, start or repeat (kv-core, 6 hours: the next repeat waits for it to go; value: epoch ms). */
    alertSent: (kind: string) => k('alert', 'sent', kind),
    /** A kind muted from the panel (kv-core, 1, 6 or 24 hours; value: the end, epoch ms). */
    alertMute: (kind: string) => k('alert', 'mute', kind),
    /**
     * The checker's state (kv-core hash, no TTL, a fixed handful of fields): `<kind>` JSON `{ since, sentAt, told,
     * clearDue, fine }`, `beat` (the last worker beat seen, epoch ms), `lag:<stream>` JSON `{ checks, waiting }`
     * (checks in a row above the line, the newest count read) and `backup:empty` (when no backup run was first
     * seen, epoch ms). Written after a check only while `alert:lease` names the writer.
     */
    alertState: () => k('alert', 'state'),
    /**
     * Each channel's last outcome (kv-core hash, no TTL; fields `<channel>:okAt`, `<channel>:failAt` (epoch ms) and
     * `<channel>:code`, each written as it is, for `telegram` and `webhook`; never a URL or token).
     */
    alertChannels: () => k('alert', 'channel'),
    /**
     * A write-behind stream's consumer record (`ops:wb:<stream>`, kv-core hash, no TTL; written by the stream's
     * consumers, read by the alert checker): `deliveries` (the highest delivery count of an entry still pending, as
     * last seen; 0 with none pending), `shortfall:<YYYYMMDD>` (rows missing from a batch's insert, counted per UTC
     * day with `utcDay()`, HINCRBY; older days' fields may be deleted) and `flushedAt` (the last flush, epoch ms).
     * Counts and times only: never an entry, a body or an id.
     */
    opsWriteBehind: (stream: string) => k('ops', 'wb', stream),
    /**
     * Play acknowledgements and consumes that ended without one (`ops:iap:ack`, kv-core hash, no TTL; HINCRBY by the
     * iap worker): `<YYYYMMDD>:gave_up` and `<YYYYMMDD>:refused` per UTC day (`utcDay()`); fields older than 30
     * days are deleted by the writer. Counts only.
     */
    opsIapAck: () => k('ops', 'iap', 'ack'),
    /**
     * The numbers that got no sign-in code since the last one that was sent (kv-core zset, 24 h; member: the number's
     * keyed hash, never the number; score: when it failed last, ms). Deleted by the next code that goes out.
     */
    opsCodesFailed: () => k('ops', 'codes', 'failed'),
    /**
     * A write-behind writer's partition repair after a row found no partition (`wb:pmaint:<parent>`, kv-core,
     * `SET NX PX 60000`; value: the worker id): at most one repair a minute per parent (`partitions_maintain(parent)`,
     * then `partition_ensure_for()` for the periods of the rows that found none).
     */
    writeBehindPartitionRepair: (parent: string) => k('wb', 'pmaint', parent),
    /**
     * Where the media sweep before a messages partition's drop stands (`ret:media`, kv-core hash, no TTL): field
     * `<partition name>`, JSON `{ after, done, held, dropped? }` (the last message id walked, null before the first
     * chunk; whether the walk reached the partition's end; the matches whose files a legal hold kept; `true` once the
     * partition is dropped, while its held files are still to delete). A partition's field is deleted once the
     * partition is dropped and its held files are gone. Ids only: never a key of a stored object.
     */
    retentionMedia: () => k('ret', 'media'),
    /**
     * The files a legal hold kept when the media sweep walked a messages partition (`ret:media:held:<partition>`,
     * kv-core set, no TTL; member `<matchId>:<mediaId>`, ids only). Deleted through the store once the partition is
     * dropped (a drop means no hold kept it then), then the set goes; a store failure keeps the set for the next run.
     * A match whose hold is released before the drop has its files deleted then, and its members removed.
     */
    retentionMediaHeld: (partition: string) => k('ret', 'media', 'held', partition),
    /** The SCAN MATCH pattern of every {@link retentionMediaHeld} set (`ret:media:held:*`); never a key itself. */
    retentionMediaHeldPattern: () => `${k('ret', 'media', 'held')}:*`,
    /**
     * The deep pass of the daily unsend sweep (`ret:unsend:deep`, kv-core hash, no TTL): field `doneAt`, when the
     * last pass back to the messages' retention completed (epoch ms; a pass starts when it is missing or older than
     * 30 days), and `after`, the last unsend id a pass in progress read (it carries on from there the next run;
     * deleted when the pass completes). Ids and times only.
     */
    retentionUnsendDeep: () => k('ret', 'unsend', 'deep'),
    /**
     * The conversations whose rows an unmatch purge deletes, kept until their files are gone (`ret:purge:media`,
     * kv-core sorted set, no TTL; member: the match id, score: when it was added, epoch ms). Added before the purge,
     * removed once `m/<matchId>/` is deleted; the daily timer sweep settles the members older than a day (deletes
     * the files of a purged conversation no hold names, then removes the member).
     */
    retentionPurgeMedia: () => k('ret', 'purge', 'media'),
    /** The crash reports of one address and phone in 24 hours (`crash:src:<hash>`, kv-core, a fixed window; a keyed hash of both, so no key name holds an address). */
    crashSource: (hash: string) => k('crash', 'src', hash),
    /** The crash reports of one address in an hour, whatever phones they name (`crash:addr:<hash>`, kv-core, a fixed window; a keyed hash of the address). */
    crashAddress: (hash: string) => k('crash', 'addr', hash),
    /** The new faults one address added in an hour (`crash:add:<hash>`, kv-core, a fixed window; the same hash). */
    crashAdded: (hash: string) => k('crash', 'add', hash),
    /** Every crash report taken in an hour (`crash:all`, kv-core, a fixed window). */
    crashAll: () => k('crash', 'all'),
    /** The reports of new faults in ten minutes (`crash:new:<slot>`, kv-core hash faultId → reports, 2 hours; slot: ten-minute periods since 1970). */
    crashNew: (slot: number) => k('crash', 'new', slot),
    /** The pushes that wait for one phone that asks for them itself (`news:<device id>`, kv-core hash, until the last of them is of no use, three days at most; `server/news`). */
    news: (did: string | bigint) => k('news', did),
    /**
     * The phone asks for that list (`news:ask:<device id>`, kv-core hash): made when it registers or asks, kept two weeks
     * after each; without it nothing is put by.
     */
    newsAsk: (did: string | bigint) => k('news', 'ask', did),
    /** A message its sender took back (`news:unsent:<message id>`, kv-core, three days): a push about it is not sent, or not handed out. */
    newsUnsent: (messageId: string | bigint) => k('news', 'unsent', messageId),
    /** The phones per way as the panel shows them (`news:ways`, kv-cache, ten minutes). */
    newsWays: () => k('news', 'ways'),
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
