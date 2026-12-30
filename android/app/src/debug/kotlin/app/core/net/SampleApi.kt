package app.core.net

import app.core.i18n.AppLanguage
import app.core.model.PeerPresence
import app.core.model.RequestText
import app.core.model.SignedInDevices
import app.core.model.SignedInDevice
import app.core.common.Clock
import app.core.media.BlobTransport
import app.core.places.Places
import app.core.store.ExternalSignIn
import app.core.store.ExternalSignInResult
import app.core.store.SmsCodeReceiver
import app.core.model.ChatMediaLink
import app.core.model.ChatMediaTicket
import app.core.model.ChatMediaUploadRequest
import app.core.model.ConsentKind
import app.core.model.ConsentRecord
import app.core.model.ConsentVersions
import app.core.model.ExploreKind
import app.core.model.ExplorePage
import app.core.model.ExploreTab
import app.core.model.ExploreTabs
import app.core.model.GifConfig
import app.core.model.GifLimits
import app.core.model.GifPage
import app.core.model.Intention
import app.core.model.OnboardingCodes
import app.core.BuildConfig
import app.core.model.AccountLocation
import app.core.model.AccountStatus
import app.core.model.Announcement
import app.core.model.WalletItem
import app.core.model.ReferralCodes
import app.core.model.ReferralConfig
import app.core.model.SocialLimits
import app.core.model.SocialMap
import app.core.model.SocialPeoplePage
import app.core.model.SocialProfile
import app.core.model.SocialProfileBody
import app.core.model.SocialWaveChat
import app.core.model.SocialWaveResult
import app.core.model.ReferralInfo
import app.core.model.ReferralMonth
import app.core.model.ReferralReward
import app.core.model.ReferralRewards
import app.core.model.AppEvent
import app.core.model.Appeal
import app.core.model.AppealStatus
import app.core.model.AuthResult
import app.core.model.AuthUser
import app.core.model.BazaarPurchaseRequest
import app.core.model.BlockList
import app.core.model.BlockedUser
import app.core.model.BoostKind
import app.core.model.BoostStarted
import app.core.model.Call
import app.core.model.CallAcceptance
import app.core.model.CallKind
import app.core.model.CallLine
import app.core.model.CallOutcome
import app.core.model.CallRole
import app.core.model.CallState
import app.core.model.CallSwitches
import app.core.model.CallToken
import app.core.model.CallsAllowed
import app.core.model.City
import app.core.model.Config
import app.core.model.OwnVideo
import app.core.model.ProfileVideoTicket
import app.core.model.ProfileVideoUpload
import app.core.model.Conversation
import app.core.model.ConversationPatch
import app.core.model.ConversationPeer
import app.core.model.ConversationSource
import app.core.model.ConversationState
import app.core.model.ConversationsPage
import app.core.model.CrashReport
import app.core.model.DeckPage
import app.core.model.DeckSuggestion
import app.core.model.DeletionPreflight
import app.core.model.DeletionScheduled
import app.core.model.DeviceInfo
import app.core.model.DeviceUpdate
import app.core.model.DiscoveryPreferences
import app.core.model.DistanceUnit
import app.core.model.EntitlementSource
import app.core.model.Entitlements
import app.core.model.AccountEvent
import app.core.model.ExportReady
import app.core.model.ExportStarted
import app.core.model.ExportState
import app.core.model.ExportStatus
import app.core.model.Features
import app.core.model.Gender
import app.core.model.HelpTopicKind
import app.core.model.HelpTopic
import app.core.model.HelpDocument
import app.core.model.HiddenContact
import app.core.model.HelpArticle
import app.core.model.GoogleNonce
import app.core.model.QuickPassItem
import app.core.model.QuickPassesPage
import app.core.model.SignInMethods
import app.core.model.SignInPhone
import app.core.model.IcePolicy
import app.core.model.Id
import app.core.model.LegalVersions
import app.core.model.LikeItem
import app.core.model.LikeKind
import app.core.model.LikedItem
import app.core.model.LikesPage
import app.core.model.LocationResult
import app.core.model.LocationSource
import app.core.model.LocationUpdate
import app.core.model.Me
import app.core.model.Message
import app.core.model.MessageKind
import app.core.model.MessageMedia
import app.core.model.MessageOpenedEvent
import app.core.model.MessageRequest
import app.core.model.MessageRequestsPage
import app.core.model.MessagesPage
import app.core.model.ModerationAction
import app.core.model.ModerationHistory
import app.core.model.ModerationKind
import app.core.model.NotificationPrefs
import app.core.model.NotificationPrefsPatch
import app.core.model.OtpChallenge
import app.core.model.OtpChannel
import app.core.model.OtpStartRequest
import app.core.model.Opener
import app.core.model.OwnOpener
import app.core.model.OwnPhoto
import app.core.model.OwnPrompt
import app.core.model.OwnProfile
import app.core.model.PeerSummary
import app.core.model.PendingDeletion
import app.core.model.PhoneStartRequest
import app.core.model.PhotoMime
import app.core.model.PhotoProcessing
import app.core.model.PhotoStatus
import app.core.model.PhotoUploadTicket
import app.core.model.PlanKey
import app.core.model.PlayPurchaseRequest
import app.core.model.PreferencesPatch
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.ProfileCard
import app.core.model.ProfileLinks
import kotlinx.serialization.json.JsonNull
import app.core.model.ProfileFieldValue
import app.core.model.ProfilePatch
import app.core.model.ProfileEvent
import app.core.model.PromptModeration
import app.core.model.ProfileReview
import app.core.model.PushData
import app.core.model.ReviewState
import app.core.model.Maintenance
import app.core.model.MinVersion
import app.core.model.PublicDeletionChallenge
import app.core.model.PublicUid
import app.core.model.PurchaseKind
import app.core.model.PurchaseRecord
import app.core.model.PurchaseResult
import app.core.model.Quota
import app.core.model.Quotas
import app.core.model.ReadCursors
import app.core.model.RealtimeToken
import app.core.model.ReceiptsRequest
import app.core.model.ReportRequest
import app.core.model.ReportState
import app.core.model.RequestBox
import app.core.model.RequestStatus
import app.core.model.RestorePurchase
import app.core.model.RestoreResult
import app.core.model.RestoredPurchase
import app.core.model.SendMessageRequest
import app.core.model.SentMessage
import app.core.model.SentRequest
import app.core.model.Settings
import app.core.model.SettingsPatch
import app.core.model.StoreName
import app.core.model.StoreProducts
import app.core.model.StoreSubscriptionNotice
import app.core.model.SupportEvent
import app.core.model.SupportMessage
import app.core.model.SupportMessageBody
import app.core.model.SupportMessages
import app.core.model.SupportTicket
import app.core.model.SupportTickets
import app.core.model.Swipe
import app.core.model.SwipeAction
import app.core.model.SwipeOutcome
import app.core.model.SwipeResult
import app.core.model.SwipesResult
import app.core.model.TextState
import app.core.model.TicketAuthor
import app.core.model.TicketStatus
import app.core.model.Travel
import app.core.model.TravelUpdate
import app.core.model.UploadTarget
import app.core.model.VoicePromptTicket
import app.core.model.VoicePromptUpload
import app.core.model.Verification
import app.core.model.VerificationConfig
import app.core.model.VerificationTicket
import app.core.model.ViewItem
import app.core.model.ViewsPage
import app.core.model.Wallet
import app.core.model.ConversationChange
import app.core.model.ConversationEndEvent
import app.core.model.ConversationEvent
import app.core.model.RealtimeTypes
import app.core.model.ReceiptEvent
import app.core.model.TypingEvent
import app.core.model.MyPlans
import app.core.model.MyReport
import app.core.model.MyReports
import app.core.model.NewPlanBody
import app.core.model.NewsPage
import app.core.model.NewsToken
import app.core.model.Photo
import app.core.model.PlanLimits
import app.core.model.PlanRequest
import app.core.model.PlanRequestResult
import app.core.model.PlanRequestStatus
import app.core.model.PlanRequests
import app.core.model.PlanStatus
import app.core.model.SocialCard
import app.core.model.SocialPlan
import app.core.model.SocialPlansPage
import app.core.realtime.RealtimeSocket
import app.core.realtime.RealtimeTransport
import app.core.realtime.SampleChannel
import app.core.realtime.SamplePeer
import app.core.realtime.SampleRealtime
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.Period
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit

/**
 * A backend that answers from memory, with the server's rules.
 *
 * It exists so every screen can be laid out, reviewed and screenshotted
 * without a server or an account, and so UI and repository tests run with no
 * network and no credentials. It follows the API's contract where a screen
 * can tell: the same error codes and extension members, quotas, the
 * free-plan blur of likes, idempotent sends by client id, ETag-like
 * "unchanged" answers, call states that move with [clock], photos that are
 * "processed" a few seconds after their upload (it also takes the upload's
 * bytes itself, as [BlobTransport], so a ticket that was never uploaded is
 * refused with `upload_missing`), sign-up that finishes only when what it
 * needs is there.
 *
 * Every call is recorded in [requestLog] by route label, so a test can count
 * what a flow asked for.
 *
 * It lives in `src/debug`: a release build cannot contain it (see [Backend]).
 */
class SampleApi(
    private val store: String = "bazaar",
    private val clock: Clock = Clock.System,
    signedIn: Boolean = true,
    /** How long after placing a call the other side answers; null: they never do (the ring times out). */
    private val answerAfterMs: Long? = 4_000,
    /** New profiles wait for a review before they are shown (the panel's waitlist). */
    private val waitlist: Boolean = false,
    /** Hears the account's settings in every answer that carries them, as from the server. */
    private val settingsTap: SettingsTap = SettingsTap.None,
    /** The request's language (`fa`, `en`, `tr`), as the real client sends it: city names follow it. */
    private val language: () -> String = { java.util.Locale.getDefault().language },
) : ServerApi, BlobTransport, ExternalSignIn, SmsCodeReceiver, RealtimeTransport, SamplePeer {

    private val lock = Mutex()
    private val _events = MutableSharedFlow<ApiEvent>(extraBufferCapacity = 8, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    override val events: Flow<ApiEvent> = _events.asSharedFlow()

    private val _requestLog = mutableListOf<String>()

    /** Route labels of every call so far, oldest first (the same labels [HttpServerApi] uses). */
    val requestLog: List<String> get() = synchronized(_requestLog) { _requestLog.toList() }

    private var idCounter = 0L
    private fun nextId(): Id = (ID_BASE + ++idCounter).toString()

    // MARK: - State

    private var session: AuthUser? = if (signedIn) AuthUser(SampleData.ME, AccountStatus.Active, 0) else null
    private var tokenCounter = 0
    private var profile: OwnProfile = SampleData.ownProfile()
    private var preferences: DiscoveryPreferences = SampleData.preferences
    private var notifications = NotificationPrefs()
    private var location = AccountLocation(city = SampleData.city(112931), country = "IR", source = LocationSource.Gps)
    private var lastTravelAt: Long? = null
    private var lastLocationAt: Long? = null

    /** When a city was last picked by hand after sign-up: like the server's `rl:locm`, once a week. */
    private var lastManualCityAt: Long? = null
    private var deletion: PendingDeletion? = null
    private var meVersion = 1L
    private val served = mutableMapOf<String, Long>()

    private class Challenge(val phone: String, val expiresAt: Long, var attemptsLeft: Int)
    private val challenges = mutableMapOf<String, Challenge>()
    private val lastOtpAt = mutableMapOf<String, Long>()
    private val knownPhones = mutableSetOf(SampleData.KNOWN_PHONE)

    private val swiped = mutableSetOf<PublicUid>()

    /** Likers passed, kept for Second Look (as the server's `lk2`), with when: a like back matches, a second pass forgets. */
    private val passedLikers = linkedMapOf<PublicUid, Instant>()

    /** People passed quickly in the deck (Second Look's quick passes), newest last. */
    private val quickPassed = linkedMapOf<PublicUid, Instant>()
    private val blocked = mutableMapOf<PublicUid, Instant>()
    private val deckQueue = ArrayDeque<PublicUid>()

    private class Thread(var conversation: Conversation, val messages: MutableList<Message>)
    private val threads = linkedMapOf<Id, Thread>()
    private var conversationsVersion = 1L
    private val sentByClientId = mutableMapOf<String, Message>()

    private val requests = mutableListOf<Pair<RequestBox, MessageRequest>>()
    private val requestByClientId = mutableMapOf<String, SentRequest>()

    private val calls = mutableMapOf<Id, Call>()

    /** The account's realtime channel, and the in-memory Centrifugo a debug app on this backend connects to. */
    val channel = SampleChannel(clock)
    private val realtime by lazy { SampleRealtime(channel, this) { session?.let { "user:#${it.id}" } } }

    private var entitlements = freeEntitlements()
    private var entitlementsVersion = 1L
    private val purchases = mutableMapOf<String, PurchaseResult>()

    private val moderation = mutableListOf<ModerationAction>()

    /** The reports this account filed, with whom they were about (never shown: the list names nobody). */
    private data class FiledReport(val target: PublicUid, val report: MyReport)
    private val filedReports = mutableListOf<FiledReport>()
    private val appeals = mutableMapOf<Id, Appeal>()

    private class PendingUpload(val position: Int, val startedAt: Long, var uploaded: Boolean = false)
    private val uploads = mutableMapOf<Id, PendingUpload>()

    /** A recording's or photo's upload ticket, as the server's `cmd:<mediaId>`; [body] once the PUT came. A photo has no [durationMs]. */
    private class ChatUpload(val conversationId: Id, val sender: PublicUid, val mime: String, val bytes: Long, val durationMs: Long, var body: ByteArray? = null) {
        val photo: Boolean get() = mime.startsWith("image/")
    }
    private val chatUploads = mutableMapOf<Id, ChatUpload>()

    /** Voice answers' uploads, by ticket id (the conversation id is unused: the account's own). */
    private val promptUploads = mutableMapOf<Id, ChatUpload>()

    /** Recordings and photos sent here, by media id (the seeded recordings are made up as a tone when asked for). */
    private val recordings = mutableMapOf<Id, ByteArray>()
    private val processingSince = mutableMapOf<Id, Long>()
    private var uploadCount = 0

    /** Profile video uploads by video id, as the server's ticket: the size and length asked for, and whether the PUT came. */
    private class VideoUpload(val bytes: Long, val durationMs: Long, var uploaded: Boolean = false)
    private val videoUploads = mutableMapOf<Id, VideoUpload>()

    /** When the profile video entered its current state (processing, then review); null once decided. */
    private var videoSince: Long? = null
    private var videoCount = 0
    private val toReject = mutableSetOf<Id>()

    /** Accepted consents: kind to version. A new account starts with none. */
    private val consents = mutableMapOf(
        ConsentKind.Terms to 1, ConsentKind.Privacy to 1, ConsentKind.Guidelines to 1,
    )

    /** When each accepted consent was given (none for the seeded ones: they read as now). */
    private val consentAcceptedAt = mutableMapOf<ConsentKind, Instant>()

    /** Withdrawn consents: as the server, the row stays and carries its withdrawal time. */
    private val withdrawnConsents = mutableMapOf<ConsentKind, ConsentRecord>()
    private var reviewSince: Long? = null

    /** The new profile's review while the account waits for one (`pending_review`). */
    private var review = ProfileReview(ReviewState.Waiting)

    /** Countries where sign-up is closed (the panel's `signup.countries`). */
    private val closedCountries = mutableSetOf<String>()

    /** The face check, hidden numbers, opening questions, news and crash reports (`SampleParts.kt`): what a test or a picture sets. */
    internal val faceCheck = SampleFaceCheck(clock, ::nextId)
    internal val hiddenFrom = SampleHiddenContacts(clock, ::nextId)
    internal val openers = SampleOpeners(clock)
    internal val newsBox = SampleNews(clock, ::nextId)
    internal val crashes = SampleCrashes()

    private class Ticket(var ticket: SupportTicket, val messages: MutableList<SupportMessage>)
    private val tickets = linkedMapOf<Id, Ticket>()
    private val ticketByClientId = mutableMapOf<String, Id>()
    private val supportMessageByClientId = mutableMapOf<Pair<Id, String>, SupportMessage>()
    private class SampleExport(val id: Id, val requestedAt: Long, var announced: Boolean = false)
    private var export: SampleExport? = null
    private var eventsReceived = 0

    /** The device registration last sent, for tests. */
    var device: DeviceUpdate? = null
        private set

    init {
        seed()
    }

    // MARK: - Helpers

    private fun now(): Instant = clock.now()
    private fun nowMs(): Long = clock.nowMillis()

    private fun fail(status: Int, code: String, vararg members: Pair<String, Any?>): Nothing {
        val problem = Problem.of(status, code, *members)
        // As the funnel does: the account's state is news for the whole app.
        if (status == 403 && code in ProblemCodes.ACCOUNT_STATE) _events.tryEmit(ApiEvent.AccountState(problem))
        throw ApiError.Http(status, problem)
    }

    private suspend fun <T> route(name: String, block: suspend () -> T): T {
        synchronized(_requestLog) { _requestLog += name }
        return lock.withLock {
            clientPolicy(name)
            block()
        }
    }

    /**
     * As the server's client plugin: maintenance (503) and the store's
     * minimum version (426) refuse every app route but the config, the
     * session's refresh and sign-out, and deletion; the funnel's events
     * follow, as from [HttpServerApi].
     */
    private fun clientPolicy(name: String) {
        if (name == "config" || name.startsWith("sample.") || name.startsWith("public.") || name.startsWith("me.deletion") || name == "auth.logout") return
        maintenanceMessage?.let { message ->
            _events.tryEmit(ApiEvent.Maintenance(message))
            throw ApiError.Http(503, Problem.of(503, ProblemCodes.MAINTENANCE, "message" to message))
        }
        if (BuildConfig.VERSION_CODE < requiredVersion) {
            _events.tryEmit(ApiEvent.UpgradeRequired(requiredVersion))
            throw ApiError.Http(426, Problem.of(426, ProblemCodes.UPGRADE_REQUIRED, "minVersionCode" to requiredVersion))
        }
    }

    private fun user(): AuthUser = session ?: throw ApiError.Unauthorized(null)

    /** The account may use full-scope routes: not banned, suspended or deleting. */
    private fun full(): AuthUser {
        val me = user()
        when (me.status) {
            AccountStatus.Suspended -> fail(403, ProblemCodes.ACCOUNT_SUSPENDED, "reasonText" to activeReason(), "appealable" to true)
            AccountStatus.Banned -> fail(403, ProblemCodes.ACCOUNT_BANNED, "reasonText" to activeReason(), "appealable" to true)
            AccountStatus.Deleted -> fail(403, ProblemCodes.ACCOUNT_DELETED, "restorableUntil" to deletion?.purgeAt)
            else -> Unit
        }
        return me
    }

    /** Deck and social routes: an active account (a snoozed one only where [snoozedOk]). */
    private fun active(snoozedOk: Boolean = false): AuthUser {
        val me = full()
        when (me.status) {
            AccountStatus.Onboarding, AccountStatus.PendingReview -> fail(403, ProblemCodes.ONBOARDING_INCOMPLETE)
            AccountStatus.Snoozed -> if (!snoozedOk) fail(403, ProblemCodes.SNOOZED)
            else -> Unit
        }
        return me
    }

    private fun activeReason(): String = moderation.lastOrNull { standing(it) }?.reasonText.orEmpty()

    /** A suspension or ban in force now: not lifted, not ended. */
    private fun standing(action: ModerationAction): Boolean =
        action.kind != ModerationKind.Warning && action.revokedAt == null && (action.endsAt == null || action.endsAt > now())

    private fun bumpMe() {
        meVersion++
    }

    private fun bumpConversations() {
        conversationsVersion++
    }

    private fun bumpEntitlements() {
        entitlementsVersion++
    }

    /** An "unchanged" answer when the caller already saw [version] for [key], like a 304. */
    private fun <T> fetched(key: String, version: Long, value: T): Fetched<T> {
        val changed = served[key] != version
        served[key] = version
        return Fetched(value, changed)
    }

    private fun summary(card: ProfileCard) = PeerSummary(card.id, card.name, card.photos.firstOrNull(), card.verified)

    /** A request's sender as the inbox shows them: what their card shows of age and distance, and a super like. */
    private fun sender(card: ProfileCard, superliked: Boolean = false) =
        summary(card).copy(age = card.age, distance = card.distance, superliked = superliked)

    private fun visible(id: PublicUid): ProfileCard? = if (id in blocked) null else SampleData.person(id)

    private fun nextMidnight(): Instant = now().atOffset(ZoneOffset.UTC).toLocalDate().plusDays(1).atStartOfDay().toInstant(ZoneOffset.UTC)

    private fun freeEntitlements() = Entitlements(
        plan = PlanKey.FREE,
        quotas = Quotas(
            likes = Quota(limit = 50, used = 3, resetsAt = null),
            superlikes = Quota(limit = 1, used = 0, resetsAt = null),
            dm = Quota(limit = 1, used = 0, resetsAt = null),
            boosts = Quota(limit = 0, used = 0, resetsAt = null),
        ),
        wallet = Wallet(superlike = 2),
    )

    private fun premiumFeatures() = Features(
        seeLikes = true, rewind = true, readReceipts = true, incognito = true, travelMode = true,
        advancedFilters = true, profileViews = true, secondLook = true, priorityLikes = true,
    )

    private fun plusFeatures() = Features(seeLikes = true, rewind = true, advancedFilters = true, travelMode = true)

    /** A sample plan's switches as the entitlements carry them. */
    private fun features(f: app.core.model.PlanFlags) = Features(
        seeLikes = f.seeLikes, rewind = f.rewind, readReceipts = f.readReceipts, incognito = f.incognito, travelMode = f.travelMode,
        advancedFilters = f.advancedFilters, profileViews = f.profileViews, secondLook = f.secondLook, priorityLikes = f.priorityLikes,
    )

    private fun quotaAt(q: Quota?): Quota? = q?.copy(resetsAt = q.resetsAt ?: nextMidnight())

    private fun currentEntitlements(): Entitlements = entitlements.copy(
        // As the server: both absent when nothing runs.
        boostEndsAt = entitlements.boostEndsAt?.takeIf { it.isAfter(now()) },
        boostKind = entitlements.boostKind?.takeIf { entitlements.boostEndsAt?.isAfter(now()) == true },
        quotas = Quotas(
            likes = quotaAt(entitlements.quotas.likes),
            superlikes = quotaAt(entitlements.quotas.superlikes),
            dm = quotaAt(entitlements.quotas.dm),
            boosts = quotaAt(entitlements.quotas.boosts),
        ),
    )

    // MARK: - Seed

    private fun seed() {
        val t0 = now()
        fun at(minutesAgo: Long) = t0.minus(minutesAgo, ChronoUnit.MINUTES)

        val negar = SampleData.person("bnegar2kq7xm4")!!
        val elif = SampleData.person("celif5ztr3wa2")!!
        val olivia = SampleData.person("dolivia6nb4ks")!!
        val long = SampleData.person("emaximil7a2pq")!!

        fun open(card: ProfileCard, source: ConversationSource, createdMinutesAgo: Long, online: Boolean = false, muted: Boolean = false, calls: Boolean = false): Thread {
            val id = nextId()
            val conversation = Conversation(
                id = id,
                peer = ConversationPeer(card.id, card.name, card.photos.firstOrNull(), card.verified, online = online, activeRecently = card.activeRecently),
                state = ConversationState.Active,
                source = source,
                createdAt = at(createdMinutesAgo),
                callsAllowed = CallsAllowed(me = calls, peer = calls),
                muted = muted,
            )
            return Thread(conversation, mutableListOf()).also { threads[id] = it }
        }

        fun Thread.say(from: PublicUid, minutesAgo: Long, body: String, kind: MessageKind = MessageKind.Text, call: CallLine? = null) {
            messages += Message(nextId(), conversation.id, from, kind = kind, body = body.takeIf { kind != MessageKind.Call }, call = call, at = at(minutesAgo))
        }

        open(negar, ConversationSource.Like, 60 * 26, online = true, calls = true).apply {
            say(SampleData.ME, 60 * 25, "سلام! عکس دماوندت خیلی قشنگ بود 🏔️")
            say(negar.id, 60 * 25 - 4, "سلام، ممنون! پارسال تابستون رفتم")
            say(SampleData.ME, 60 * 24, "منم دلم می‌خواد امسال برم. تنها رفتی؟")
            say(negar.id, 60 * 2, "نه با یه گروه کوهنوردی. تو اهل کوهی؟")
            say(negar.id, 58, "راستی اون کافه‌ای که گفتی کجاست؟")
        }
        open(elif, ConversationSource.ItemLike, 60 * 50, calls = true).apply {
            say(elif.id, 60 * 49, "Moda sahilindeki fotoğraf çok güzel!", kind = MessageKind.LikeNote)
            say(SampleData.ME, 60 * 48, "Teşekkürler! Sen de İstanbul'da mısın?")
            say(
                elif.id, 60 * 30, "",
                kind = MessageKind.Call,
                call = CallLine(nextId(), CallKind.Audio, CallOutcome.Completed, at(60 * 30), durationSeconds = 754, caller = elif.id),
            )
            say(elif.id, 60 * 29, "Konuşmak güzeldi 😊")
        }
        open(olivia, ConversationSource.SuperLike, 35)
        open(long, ConversationSource.Like, 60 * 24 * 6, muted = true).apply {
            say(long.id, 60 * 24 * 6 - 10, "Hello! ".repeat(30).trim())
            say(SampleData.ME, 60 * 24 * 5, "That is a lot of hellos.")
        }
        threads.values.forEach { thread ->
            val last = thread.messages.lastOrNull()
            val unread = thread.messages.count { it.senderId != SampleData.ME && it.at > at(60 * 3) }
            thread.conversation = thread.conversation.copy(
                lastMessage = last,
                unread = unread,
                myReadId = thread.messages.lastOrNull { it.senderId == SampleData.ME }?.id,
                peerDeliveredId = thread.messages.lastOrNull { it.senderId == SampleData.ME }?.id,
            )
        }
        swiped += threads.values.map { it.conversation.peer.id }

        val zeynep = SampleData.person("gzeynep4hq2wv")!!
        requests += RequestBox.Inbox to MessageRequest(nextId(), sender(zeynep), "Merhaba! Profilindeki harita koleksiyonu çok ilginç.", RequestStatus.Pending, at(90))

        val reason = if (language() == "fa") "چند نفر از لحن پیام‌هات ناراحت شدن. لطفاً محترمانه حرف بزن." else "Please keep messages respectful."
        moderation += ModerationAction(nextId(), ModerationKind.Warning, reason, startsAt = t0.minus(Duration.ofDays(40)))

        seedSupport(::at)
        refillDeck()
    }

    /** A request the team answered (its answer not seen yet) and an older one closed, in the request's language. */
    private fun seedSupport(at: (Long) -> Instant) {
        fun text(fa: String, en: String, tr: String) = when (language()) { "fa" -> fa; "tr" -> tr; else -> en }
        val closedId = nextId()
        tickets[closedId] = Ticket(
            SupportTicket(
                closedId, "bug", null, TicketStatus.Closed,
                createdAt = at(60 * 24 * 20), updatedAt = at(60 * 24 * 19), closedAt = at(60 * 24 * 12),
            ),
            mutableListOf(
                SupportMessage(nextId(), TicketAuthor.User, text("عکس‌هام بارگذاری نمی‌شن.", "My photos don’t upload.", "Fotoğraflarım yüklenmiyor."), at(60 * 24 * 20)),
                SupportMessage(
                    nextId(), TicketAuthor.Staff,
                    text("درستش کردیم؛ اپ رو به‌روز کن و دوباره امتحان کن.", "We fixed it; update the app and try again.", "Düzelttik; uygulamayı güncelleyip tekrar dene."),
                    at(60 * 24 * 19),
                ),
            ),
        )
        val ticketId = nextId()
        tickets[ticketId] = Ticket(
            SupportTicket(
                ticketId, "billing", text("اشتراکم نشون داده نمی‌شه", "Subscription not showing", "Abonelik görünmüyor"), TicketStatus.Answered,
                createdAt = at(60 * 72), updatedAt = at(60 * 70), unread = 1,
            ),
            mutableListOf(
                SupportMessage(
                    nextId(), TicketAuthor.User,
                    text("پرداخت کردم ولی اپ هنوز طرح رایگان رو نشون می‌ده.", "I paid but the plan still shows free.", "Ödeme yaptım ama uygulama hâlâ ücretsiz planı gösteriyor."),
                    at(60 * 72),
                ),
                SupportMessage(
                    nextId(), TicketAuthor.Staff,
                    text("ممنون که خبر دادی. درست شد؛ لطفاً اپ رو یه بار ببند و باز کن.", "Thanks, it is fixed now. Please reopen the app.", "Teşekkürler, düzeldi. Lütfen uygulamayı yeniden aç."),
                    at(60 * 70),
                ),
            ),
        )
    }

    private fun refillDeck() {
        deckQueue.clear()
        SampleData.people
            .filter { it.id !in swiped && it.id !in blocked }
            .filter { preferences.interestedIn.isEmpty() || it.gender in preferences.interestedIn || it.gender == Gender.Unknown }
            .filter { (it.age ?: 0) in preferences.ageMin..preferences.ageMax }
            // Like the server: the distance limit (unless the whole country) and verified only.
            .filter { preferences.wholeCountry || (it.distance?.km ?: 0) <= preferences.maxDistanceKm }
            .filter { !preferences.verifiedOnly || it.verified }
            // The sample people have no activity days: any "active recently" choice keeps those active lately.
            .filter { preferences.activeWithinDays == 0 || it.activeRecently }
            .sortedByDescending { it.likesYou }
            .forEach { deckQueue += it.id }
    }

    // MARK: - Session

    override suspend fun hasSession(): Boolean = lock.withLock { session != null }

    override suspend fun sessionUser(): AuthUser? = lock.withLock { session }

    override suspend fun discardSession() = lock.withLock { session = null }

    /**
     * Makes the other side ring this account: an incoming call, for laying
     * out the ring and the call screen. Returns the call, as a push would name it.
     */
    suspend fun ringFrom(conversationId: Id, kind: CallKind = CallKind.Video): Call = route("sample.ring") {
        val thread = threads[conversationId] ?: fail(404, ProblemCodes.NOT_FOUND)
        val call = Call(
            id = nextId(), conversationId = thread.conversation.id, peerId = thread.conversation.peer.id, kind = kind, role = CallRole.Callee,
            state = CallState.Ringing, placedAt = now(), ringExpiresAt = now().plusSeconds(RING_SECONDS),
        )
        calls[call.id] = call
        // Over the socket, as the server rings an app in front.
        publishCall(call)
        call
    }

    // MARK: - The design's boards

    private class BoardLike(val id: PublicUid, val kind: LikeKind, val note: String? = null)

    /** The likes [stageSocialBoards] put in place of the people who like this account, in order. */
    private var boardLikes: List<BoardLike>? = null

    /** The conversations a tour opens on the staged boards. */
    class SocialBoards(val talking: Id, val names: Map<PublicUid, Id>)

    /**
     * Puts the account where the design's social boards (m08–m13) show it:
     * twelve likes (two super likes, three with a note), four new matches,
     * five conversations (one typing-ready thread with a like note, a call
     * line, a voice message and a read message; a sent question; a voice
     * message; a video call; a like note) and two requests, all of
     * [SampleData.boardPeople]. With [premium], the plan that opens every
     * like and sends read receipts. Replaces the seeded chats and requests.
     */
    suspend fun stageSocialBoards(premium: Boolean): SocialBoards = route("sample.stage") {
        val t0 = now()
        fun at(minutesAgo: Long) = t0.minus(minutesAgo, ChronoUnit.MINUTES)
        fun who(id: PublicUid) = SampleData.person(id)!!
        val day = 60L * 24

        boardLikes = listOf(
            BoardLike("byasaman2kq7a", LikeKind.Like),
            BoardLike("creyhan3kq7ab", LikeKind.Superlike),
            BoardLike("dparya4kq7abc", LikeKind.Like, "منم عاشق ماسوله‌ام! اون مسیر جنگلیش رو رفتی؟"),
            BoardLike("enegar5kq7abd", LikeKind.Like),
            BoardLike("fsara6kq7abef", LikeKind.Like),
            BoardLike("gelnaz7kq7abf", LikeKind.Superlike),
            BoardLike("hhasti2kq7abg", LikeKind.Like, "عکس دربندت عالیه"),
            BoardLike("ikiana3kq7abh", LikeKind.Like),
            BoardLike("mtaran7kq7abl", LikeKind.Like),
            BoardLike("lshida6kq7abk", LikeKind.Like),
            BoardLike("knazan5kq7abj", LikeKind.Like, "منم کتاب‌فروشی‌های انقلاب رو دوست دارم"),
            BoardLike("jmahsa4kq7abi", LikeKind.Like),
        )

        threads.clear()
        requests.clear()
        val names = mutableMapOf<PublicUid, Id>()
        fun open(id: PublicUid, createdMinutesAgo: Long, online: Boolean = false, unread: Int = 0, read: Boolean = false, say: MutableList<Message>.(Id) -> Unit = {}) {
            val card = who(id)
            val conversationId = nextId()
            val messages = mutableListOf<Message>().apply { say(conversationId) }
            val mine = messages.lastOrNull { it.senderId == SampleData.ME }?.id
            val conversation = Conversation(
                id = conversationId,
                peer = ConversationPeer(card.id, card.name, card.photos.firstOrNull(), card.verified, online = online, activeRecently = card.activeRecently),
                state = ConversationState.Active,
                source = ConversationSource.Like,
                createdAt = at(createdMinutesAgo),
                callsAllowed = CallsAllowed(me = true, peer = true),
                lastMessage = messages.lastOrNull(),
                unread = unread,
                myReadId = messages.lastOrNull()?.id,
                peerDeliveredId = mine,
                peerReadId = mine.takeIf { read },
            )
            threads[conversationId] = Thread(conversation, messages)
            names[id] = conversationId
        }
        fun MutableList<Message>.line(conversationId: Id, from: PublicUid, minutesAgo: Long, body: String?, kind: MessageKind = MessageKind.Text, media: MessageMedia? = null, call: CallLine? = null) {
            this += Message(nextId(), conversationId, from, kind = kind, body = body, media = media, call = call, at = at(minutesAgo))
        }
        fun voice(seconds: Long) = MessageMedia(id = nextId(), mime = "audio/mp4", durationMs = seconds * 1000)

        // The thread m10 draws; the first row of m09.
        val mahsa = "jmahsa4kq7abi"
        open(mahsa, 3 * day + 30, online = true, unread = 2, read = true) { c ->
            line(c, SampleData.ME, 3 * day + 20, "درکه یا دارآباد؟", MessageKind.LikeNote)
            line(c, mahsa, 3 * day + 12, "دارآباد! مسیرش قشنگ‌تره. تو چی؟")
            line(c, SampleData.ME, 3 * day + 8, "معمولاً جمعه‌ها با دوستام می‌رم.")
            line(c, mahsa, 3 * day + 5, "منم! شاید یه روز اون بالا همو دیدیم.")
            line(c, mahsa, 3 * day - 60, null, MessageKind.Call, call = CallLine(nextId(), CallKind.Audio, CallOutcome.Completed, at(3 * day - 60), durationSeconds = 720, caller = mahsa))
            line(c, mahsa, 25, null, MessageKind.Voice, media = voice(18))
            line(c, SampleData.ME, 18, "صدات خیلی آرومه. پس جمعه ساعت ۷ دارآباد؟")
        }
        open("knazan5kq7abj", 2 * day) { c ->
            line(c, "knazan5kq7abj", 140, "آره، آخر هفته خوبه")
            line(c, SampleData.ME, 120, "پس پنج‌شنبه دربند؟")
        }
        open("dparya4kq7abc", 2 * day) { c -> line(c, "dparya4kq7abc", 200, null, MessageKind.Voice, media = voice(18)) }
        open("lshida6kq7abk", 4 * day) { c ->
            line(c, "lshida6kq7abk", day + 120, null, MessageKind.Call, call = CallLine(nextId(), CallKind.Video, CallOutcome.Completed, at(day + 120), durationSeconds = 240, caller = "lshida6kq7abk"))
        }
        open("ikiana3kq7abh", 3 * day) { c -> line(c, "ikiana3kq7abh", 2 * day, "منم!", MessageKind.LikeNote) }
        // New matches: no message yet, the first two today.
        open("mtaran7kq7abl", 120, online = true)
        open("hhasti2kq7abg", 300)
        open("creyhan3kq7ab", 2 * day)
        open("fsara6kq7abef", 3 * day)
        open("byasaman2kq7a", 4 * day)
        swiped += names.keys
        bumpConversations()

        requests += RequestBox.Inbox to MessageRequest(
            nextId(), sender(who("gelnaz7kq7abf"), superliked = true).copy(lastSeenAt = at(25)),
            "سلام! دیدم تو هم ماسوله رفتی. اون مسیر جنگلی پشت روستا رو هم رفتی؟", RequestStatus.Pending, at(120),
            texts = listOf(RequestText(nextId(), "عکس مه صبحش خیلی قشنگ بود", at = at(118))),
        )
        requests += RequestBox.Inbox to MessageRequest(nextId(), sender(who("enegar5kq7abd")), "جواب «بهترین سفر»ت خیلی خوب بود. منم دفترچه‌ی طراحی دارم!", RequestStatus.Pending, at(day + 60))

        if (premium) {
            entitlements = entitlements.copy(plan = "premium", planExpiresAt = t0.plus(Duration.ofDays(30)), features = premiumFeatures())
            bumpEntitlements()
        }
        SocialBoards(names.getValue(mahsa), names.toMap())
    }

    /**
     * The design's own profile, for the account screens' tours: Arash, 25, in
     * Tehran, an industrial designer; four photos (the last still in review),
     * two answered questions, height and education; 70 % complete, not
     * verified, one super like. With [subscription], a plan of this store that
     * keeps renewing (the restricted and delete screens name it).
     */
    suspend fun stageOwnProfile(subscription: Boolean = false) = route("sample.stage") {
        val fa = language() == "fa"
        fun t(persian: String, english: String) = if (fa) persian else english
        fun photo(id: String, position: Int, status: PhotoStatus = PhotoStatus.Approved) =
            OwnPhoto(id, position, status, w = 1080, h = 1350, blurhash = "", url = "https://media.example.com/p/$id/1/640.webp")
        profile = profile.copy(
            name = t("آرش", "Arash"),
            age = 25,
            gender = Gender.Man,
            verified = false,
            job = t("طراح صنعتی", "Industrial designer"),
            about = t("طراحی، کوه و کتاب‌فروشی‌های قدیمی.", "Design, mountains and old bookshops."),
            city = SampleData.city(TEHRAN, language()),
            photos = listOf(photo("8101", 0), photo("8102", 1), photo("8103", 2), photo("8104", 3, PhotoStatus.Review)),
            prompts = listOf(
                OwnPrompt(1, position = 0, answer = t("یه هفته کوه‌پیمایی دور ماسوله، با یه کوله", "A week hiking around Masuleh with one backpack"), status = TextState.Approved),
                OwnPrompt(2, position = 1, answer = t("صبح زود دوچرخه، عصر کتاب‌فروشی", "An early bike ride, an evening in a bookshop"), status = TextState.Approved),
            ),
            fields = listOf(ProfileFieldValue(1, number = 178), ProfileFieldValue(5, option = 54)),
            completeness = 70,
        )
        location = location.copy(city = SampleData.city(TEHRAN, language()))
        entitlements = entitlements.copy(wallet = entitlements.wallet.copy(superlike = 1))
        if (subscription) {
            entitlements = entitlements.copy(
                plan = "premium",
                planExpiresAt = now().plus(Duration.ofDays(30)),
                autoRenew = true,
                source = if (store == "play") EntitlementSource.Play else EntitlementSource.Bazaar,
                manageUrl = "https://example.com/account/subscriptions",
                features = premiumFeatures(),
            )
        }
        bumpEntitlements()
        bumpMe()
    }

    /**
     * A view-once photo from the peer of the newest live conversation, as
     * realtime brings one (a card until it is opened). Returns its conversation.
     */
    suspend fun stageViewOnce(): Id? = route("sample.stage") {
        val thread = threads.values.filter { it.conversation.state == ConversationState.Active }.maxByOrNull { it.conversation.createdAt } ?: return@route null
        val conversation = thread.conversation
        val message = Message(
            id = nextId(), conversationId = conversation.id, senderId = conversation.peer.id,
            kind = MessageKind.Image, media = MessageMedia(id = nextId(), mime = "image/webp", viewOnce = true), at = now(),
        )
        thread.messages += message
        thread.conversation = conversation.copy(lastMessage = message, unread = conversation.unread + 1)
        bumpConversations()
        channel.publish(RealtimeTypes.MESSAGE, message.id, Message.serializer(), message)
        conversation.id
    }

    /** The view-once photos this account opened, by media id. */
    val viewOnceOpens: Set<Id> get() = viewOnceOpenedAt.keys.toSet()

    /** What the wallet holds, for the packs sheet's balance («۱ تا داری»). */
    suspend fun stageWallet(superlikes: Int, boosts: Int = 0) = route("sample.stage") {
        entitlements = entitlements.copy(wallet = entitlements.wallet.copy(superlike = superlikes, boost = boosts))
        bumpEntitlements()
    }

    /** The account with the rewind of a paid plan, and nothing else of it. */
    suspend fun stageRewind() = route("sample.stage") {
        entitlements = entitlements.copy(features = entitlements.features.copy(rewind = true))
        bumpEntitlements()
    }

    /** A spoken answer to [promptId] at [position] (no text): it holds its place among the written ones. */
    suspend fun stageVoiceAnswer(promptId: Int, position: Int) = route("sample.stage") {
        profile = profile.copy(
            prompts = profile.prompts.filterNot { it.position == position } +
                OwnPrompt(promptId, position = position, audioMs = 4_000, audioUrl = "https://media.example.com/a/$promptId.m4a", status = TextState.Approved),
            v = profile.v + 1,
        )
        bumpMe()
    }

    /** Puts the account into [status] (a suspension or ban comes with a reason), for the restricted screens. */
    suspend fun setAccountStatus(status: AccountStatus, reason: String = "Repeated reports of harassment.") = route("sample.status") {
        val me = user()
        session = me.copy(status = status)
        if (status == AccountStatus.PendingReview) review = ProfileReview(ReviewState.Waiting)
        if (status == AccountStatus.Suspended || status == AccountStatus.Banned) {
            moderation += ModerationAction(
                nextId(),
                if (status == AccountStatus.Banned) ModerationKind.Ban else ModerationKind.Suspension,
                reason,
                startsAt = now(),
                endsAt = if (status == AccountStatus.Suspended) now().plus(Duration.ofDays(7)) else null,
            )
        }
        bumpMe()
    }

    /**
     * The team lifts [actionId]: it stays in the history with `revokedAt`,
     * an open appeal of it is overturned, and the account is active again
     * once no suspension or ban stands. With [accountCatchesUp] false the
     * account keeps its restricted status (as when the server's account
     * update after the lift did not go through) until [setAccountStatus]
     * moves it.
     */
    suspend fun liftModeration(actionId: Id, accountCatchesUp: Boolean = true) = route("sample.lift") {
        val me = user()
        val index = moderation.indexOfFirst { it.id == actionId }
        if (index < 0) fail(404, ProblemCodes.NOT_FOUND)
        if (moderation[index].revokedAt == null) moderation[index] = moderation[index].copy(revokedAt = now())
        appeals[actionId]?.takeIf { it.status == AppealStatus.Open }?.let { appeals[actionId] = it.copy(status = AppealStatus.Overturned) }
        if (accountCatchesUp && me.status.isRestricted && moderation.none(::standing)) session = me.copy(status = AccountStatus.Active)
        bumpMe()
    }

    // MARK: - Config

    private var configVersion = 1L

    /** Maintenance from the panel: its message while it is on, null while it is off. */
    private var maintenanceMessage: String? = null

    /** The store's minimum version code (`minVersion.required`). */
    private var requiredVersion = 1

    private fun configNow(locale: String): Config = SampleData.config(store, locale, configVersion).let { config ->
        config.copy(
            minVersion = MinVersion(required = requiredVersion, recommended = maxOf(requiredVersion, config.minVersion.recommended)),
            maintenance = Maintenance(enabled = maintenanceMessage != null, message = maintenanceMessage),
            announcements = announcements,
            referral = ReferralConfig(enabled = invitesOpen),
            social = SampleSocial.config(locale),
            gif = GifConfig(enabled = true, attribution = SampleGifs.ATTRIBUTION),
            legal = config.legal.copy(versions = legalVersions),
            calls = callSwitches ?: config.calls,
            verification = VerificationConfig(enabled = faceCheckOn),
            hiddenContacts = config.hiddenContacts.copy(enabled = hidingOn),
        )
    }

    /** The panel's switch of the face check. */
    private var faceCheckOn = true

    /** The panel switches the face check on or off: its routes answer by it. */
    suspend fun setFaceCheck(on: Boolean) = route("sample.facecheck") {
        faceCheckOn = on
        configVersion++
    }

    /** The panel's switch of the invitation. */
    @Volatile private var invitesOpen = true

    /** The panel opens invites or closes them: while they are closed every code is unknown, and none can be given. */
    suspend fun setInvites(open: Boolean) = route("sample.invites") {
        invitesOpen = open
        configVersion++
    }

    /** The panel's switch of the list of numbers somebody is hidden from. */
    private var hidingOn = true

    /** The panel switches that list on or off: its routes answer by it. */
    suspend fun setHiding(on: Boolean) = route("sample.hiding") {
        hidingOn = on
        configVersion++
    }

    /** The panel's published announcements, as the configuration carries them (none until a test sets some). */
    @Volatile private var announcements: List<Announcement> = emptyList()

    /** Publishes [items] as they are (the sample sends them to every language), as a panel save bumps the version. */
    suspend fun setAnnouncements(items: List<Announcement>) = route("sample.announcements") {
        announcements = items
        configVersion++
    }

    override suspend fun config(locale: String): Fetched<Config> = route("config") {
        fetched("config:$locale", configVersion, configNow(locale))
    }

    override suspend fun cachedConfig(locale: String): Config? = lock.withLock {
        if (served.containsKey("config:$locale")) configNow(locale) else null
    }

    /** The help document's version; [publishHelp] moves it. */
    private var helpVersion = 1L

    /** Questions the panel added since ([publishHelp]), shown after the seeded ones of their topic. */
    private val extraHelp = mutableListOf<Pair<HelpTopicKind, HelpArticle>>()

    override suspend fun help(locale: String): Fetched<HelpDocument> = route("help") {
        fetched("help:$locale", helpVersion, helpNow(locale))
    }

    override suspend fun cachedHelp(locale: String): HelpDocument? = lock.withLock {
        if (served.containsKey("help:$locale")) helpNow(locale) else null
    }

    private fun helpNow(locale: String): HelpDocument {
        val seeded = SampleData.help(locale)
        val topics = (seeded.map { it.topic } + extraHelp.map { it.first }).distinct().sortedBy { it.ordinal }
        return HelpDocument(
            v = helpVersion,
            topics = topics.map { topic ->
                HelpTopic(topic, seeded.filter { it.topic == topic }.flatMap { it.articles } + extraHelp.filter { it.first == topic }.map { it.second })
            },
        )
    }

    /** The panel publishes a question: the document's version moves, so the next read is a change. */
    suspend fun publishHelp(topic: HelpTopicKind, question: String, answer: String) = route("sample.help") {
        extraHelp += topic to HelpArticle(1000 + extraHelp.size, question, answer)
        helpVersion++
    }

    /** The legal texts' versions the configuration asks for; [raiseLegalVersion] moves one. */
    private var legalVersions = LegalVersions()

    private fun legalVersion(kind: ConsentKind): Int = when (kind) {
        ConsentKind.Terms -> legalVersions.terms
        ConsentKind.Privacy -> legalVersions.privacy
        ConsentKind.Guidelines -> legalVersions.guidelines
        else -> 1
    }

    /** The panel publishes a new version of [kind]: everyone who accepted an older one is asked again. */
    suspend fun raiseLegalVersion(kind: ConsentKind) = route("sample.legal") {
        legalVersions = when (kind) {
            ConsentKind.Terms -> legalVersions.copy(terms = legalVersions.terms + 1)
            ConsentKind.Privacy -> legalVersions.copy(privacy = legalVersions.privacy + 1)
            ConsentKind.Guidelines -> legalVersions.copy(guidelines = legalVersions.guidelines + 1)
            else -> legalVersions
        }
        configVersion++
        bumpMe()
    }

    /** Maintenance on with [message] (the server always has one, in the request's language), or off with null. */
    suspend fun setMaintenance(message: String?) = route("sample.maintenance") {
        maintenanceMessage = message
        configVersion++
    }

    /** The store's minimum version code, as the panel sets it. */
    suspend fun setRequiredVersion(code: Int) = route("sample.minversion") {
        requiredVersion = code
        configVersion++
    }

    // MARK: - Auth

    private fun validPhone(phone: String) {
        if (!PHONE.matches(phone)) fail(400, ProblemCodes.PHONE_INVALID)
        if (!phone.startsWith("+98") && !phone.startsWith("+90") && !phone.startsWith("+44")) fail(403, ProblemCodes.PHONE_NOT_ALLOWED)
    }

    private fun challenge(phone: String, channel: OtpChannel?): OtpChallenge {
        validPhone(phone)
        val last = lastOtpAt[phone]
        if (last != null && nowMs() - last < otpResendAfterMs) {
            fail(429, ProblemCodes.RATE_LIMITED, "retryAfterSeconds" to (otpResendAfterMs - (nowMs() - last) + 999) / 1000)
        }
        lastOtpAt[phone] = nowMs()
        val id = "ch_" + nextId()
        challenges[id] = Challenge(phone, nowMs() + OTP_TTL_MS, OTP_ATTEMPTS)
        return OtpChallenge(id, SampleData.CODE.length, (OTP_TTL_MS / 1000).toInt(), (otpResendAfterMs / 1000).toInt(), channel ?: OtpChannel.Sms)
    }

    /** Checks [code] against [challengeId]; returns the phone it was for. */
    private fun check(challengeId: String, code: String): String {
        val challenge = challenges[challengeId] ?: fail(410, ProblemCodes.OTP_EXPIRED)
        if (nowMs() > challenge.expiresAt) {
            challenges.remove(challengeId)
            fail(410, ProblemCodes.OTP_EXPIRED)
        }
        if (code != SampleData.CODE) {
            challenge.attemptsLeft--
            if (challenge.attemptsLeft <= 0) {
                challenges.remove(challengeId)
                fail(429, ProblemCodes.OTP_LOCKED)
            }
            fail(400, ProblemCodes.OTP_INVALID, "attemptsLeft" to challenge.attemptsLeft)
        }
        challenges.remove(challengeId)
        return challenge.phone
    }

    private fun issue(user: AuthUser, isNew: Boolean): AuthResult {
        tokenCounter++
        session = user
        return AuthResult(
            accessToken = "sample.access.$tokenCounter",
            accessExpiresAt = now().plusSeconds(15 * 60),
            refreshToken = "rt1.sample.$tokenCounter",
            refreshExpiresAt = now().plus(Duration.ofDays(90)),
            user = user,
            isNew = isNew,
        )
    }

    override suspend fun startOtp(request: OtpStartRequest): OtpChallenge = route("auth.otp.start") {
        challenge(request.phone, request.channel)
    }

    override suspend fun verifyOtp(challengeId: String, code: String, device: DeviceInfo): AuthResult = route("auth.otp.verify") {
        val phone = check(challengeId, code)
        val isNew = knownPhones.add(phone)
        accountPhone = phone
        if (isNew) {
            startNewAccount()
            googleLinked = false
            issue(AuthUser(NEW_ACCOUNT, AccountStatus.Onboarding, 0), isNew = true)
        } else {
            issue(AuthUser(SampleData.ME, AccountStatus.Active, 0), isNew = false)
        }
    }

    /** A fresh account: nothing set, nothing accepted, nowhere yet. */
    private fun startNewAccount() {
        profile = OwnProfile(id = NEW_ACCOUNT)
        preferences = DiscoveryPreferences()
        notifications = NotificationPrefs()
        location = AccountLocation()
        lastLocationAt = null
        lastManualCityAt = null
        lastTravelAt = null
        consents.clear()
        consentAcceptedAt.clear()
        withdrawnConsents.clear()
        uploads.clear()
        processingSince.clear()
        toReject.clear()
        uploadCount = 0
        reviewSince = null
        bumpMe()
    }

    // MARK: - The phone's side of sign-in, for the sample

    private var googleSignUps = 0

    /** The signed-in account's ways in (`GET /v1/me/sign-in`). */
    private var accountPhone: String? = null
    private var googleLinked = false

    override val available: Boolean get() = store == "play"

    /** The sample's Google account picker: every pick signs up a new account. */
    override suspend fun signIn(activity: android.app.Activity, nonce: String, silentFirst: Boolean): ExternalSignInResult {
        kotlinx.coroutines.delay(SHEET_MS)
        return ExternalSignInResult.Token("$NEW_GOOGLE_TOKEN.${++googleSignUps}.$nonce")
    }

    override suspend fun signOut() = Unit

    override fun appHash(context: android.content.Context): String = "SampleHash1"

    /** The text message "arrives" a few seconds after a code was sent, as the retriever would read it. */
    override fun codes(context: android.content.Context, length: Int): Flow<String> = kotlinx.coroutines.flow.flow {
        kotlinx.coroutines.delay(smsArrivesAfterMs)
        val sent = lock.withLock { lastOtpAt.values.maxOrNull() }
        if (sent != null && nowMs() - sent < OTP_TTL_MS) emit(SampleData.CODE.take(length))
    }

    override suspend fun googleNonce(): GoogleNonce = route("auth.google.nonce") {
        if (store != "play") fail(403, ProblemCodes.STORE_NOT_SUPPORTED)
        GoogleNonce("gn_" + nextId(), "n" + nextId(), 300)
    }

    override suspend fun signInWithGoogle(idToken: String, nonceId: String, device: DeviceInfo): AuthResult = route("auth.google") {
        if (store != "play") fail(403, ProblemCodes.STORE_NOT_SUPPORTED)
        if (idToken.isBlank()) fail(400, ProblemCodes.GOOGLE_TOKEN_INVALID)
        googleLinked = true
        if (idToken.startsWith(NEW_GOOGLE_TOKEN)) {
            startNewAccount()
            accountPhone = null
            issue(AuthUser(NEW_ACCOUNT, AccountStatus.Onboarding, 0), isNew = true)
        } else {
            issue(AuthUser(SampleData.ME, AccountStatus.Active, 0), isNew = false)
        }
    }

    override suspend fun logout(allSessions: Boolean) = route("auth.logout") {
        user()
        session = null
    }

    override suspend fun startPhoneChange(request: PhoneStartRequest): OtpChallenge = route("me.phone.start") {
        user()
        challenge(request.phone, request.channel)
    }

    override suspend fun verifyPhoneChange(challengeId: String, code: String) = route("me.phone.verify") {
        user()
        // As the server: the code is used up first, then a number held by another account is refused.
        val phone = check(challengeId, code)
        if (phone == SampleData.TAKEN_PHONE) fail(409, ProblemCodes.CONFLICT, "detail" to "This number belongs to another account.")
        knownPhones += phone
        accountPhone = phone
        Unit
    }

    override suspend fun signInMethods(): SignInMethods = route("me.sign_in") {
        user()
        SignInMethods(accountPhone?.let { SignInPhone(it.takeLast(2)) }, googleLinked)
    }

    private var otherDevices = listOf(
        SignedInDevice("130920253617455202", "samsung SM-A546E", Instant.now().minusSeconds(40L * 86_400), Instant.now().minusSeconds(3L * 86_400)),
        SignedInDevice("130920253617455201", null, Instant.now().minusSeconds(90L * 86_400), Instant.now().minusSeconds(30L * 86_400)),
    )

    override suspend fun signedInDevices(): SignedInDevices = route("me.sessions") {
        user()
        val here = SignedInDevice("131020253617455201", "Google Pixel 9", Instant.now().minusSeconds(86_400), Instant.now(), current = true)
        SignedInDevices(listOf(here) + otherDevices)
    }

    override suspend fun signOutDevice(id: Id) = route("me.sessions.end") {
        user()
        if (otherDevices.none { it.id == id }) fail(404, ProblemCodes.NOT_FOUND)
        otherDevices = otherDevices.filterNot { it.id == id }
        Unit
    }

    override suspend fun linkGoogle(idToken: String, nonceId: String) = route("me.google.link") {
        user()
        if (store != "play") fail(403, ProblemCodes.STORE_NOT_SUPPORTED)
        if (idToken.isBlank()) fail(400, ProblemCodes.GOOGLE_TOKEN_INVALID)
        if (googleLinked) fail(409, ProblemCodes.CONFLICT, "reason" to "google_already_linked")
        googleLinked = true
        Unit
    }

    override suspend fun unlinkGoogle() = route("me.google.unlink") {
        user()
        if (googleLinked && accountPhone == null) fail(409, ProblemCodes.CONFLICT, "reason" to "last_sign_in_method")
        googleLinked = false
        Unit
    }

    // MARK: - Me

    /** The worker's part: photos processed a few seconds after upload, verification decided later. */
    private fun advanceBackground() {
        val due = processingSince.filterValues { nowMs() - it >= PROCESSING_MS }.keys
        if (due.isNotEmpty()) {
            // A photo at a position the tour holds stays in review (and is decided once it lets go).
            val held = SampleData.photosHeldInReview
            val waiting = profile.photos.filter { it.id in due && it.position in held && it.id !in toReject }.map { it.id }.toSet()
            val decided = due - waiting
            val before = profile.photos
            profile = profile.copy(
                photos = profile.photos.map {
                    when {
                        it.id in waiting -> if (it.status == PhotoStatus.Review) it else it.copy(status = PhotoStatus.Review, url = "https://media.example.com/p/${it.id}/1/640.webp")
                        it.id !in decided -> it
                        it.id in toReject -> it.copy(status = PhotoStatus.Rejected, rejectReason = REJECT_REASON)
                        else -> it.copy(status = PhotoStatus.Approved, url = "https://media.example.com/p/${it.id}/1/640.webp")
                    }
                },
            )
            decided.forEach { processingSince.remove(it) }
            if (profile.photos != before) bumpMe()
        }
        advanceVideo()
        val waiting = reviewSince
        val current = session
        if (waiting != null && current?.status == AccountStatus.PendingReview && review.state == ReviewState.Waiting && nowMs() - waiting >= REVIEW_MS) {
            session = current.copy(status = AccountStatus.Active)
            reviewSince = null
            bumpMe()
        }
        val said = faceCheck.decide({ SampleData.verificationRefusal(it, language()) }) {
            entitlements = entitlements.copy(wallet = entitlements.wallet.copy(superlike = entitlements.wallet.superlike + 1))
            bumpEntitlements()
        }
        if (said) {
            profile = profile.copy(verified = true)
            bumpMe()
        }
    }

    /** The profile video: processed a few seconds after it completed, then reviewed (every third one refused). */
    private fun advanceVideo() {
        val video = profile.video ?: return
        val since = videoSince ?: return
        if (nowMs() - since < PROCESSING_MS) return
        val made = "https://media.example.com/v/${video.id}"
        profile = profile.copy(
            video = when (video.status) {
                PhotoStatus.Processing -> {
                    videoSince = nowMs()
                    video.copy(
                        status = PhotoStatus.Review,
                        w = VIDEO_W,
                        h = VIDEO_H,
                        blurhash = VIDEO_BLURHASH,
                        posterUrl = "$made/poster.webp",
                        url = "$made/720.mp4",
                    )
                }
                PhotoStatus.Review -> {
                    videoSince = null
                    if (videoCount % REJECT_VIDEO_EVERY == 0) video.copy(status = PhotoStatus.Rejected, rejectReason = VIDEO_REJECT_REASON) else video.copy(status = PhotoStatus.Approved)
                }
                else -> {
                    videoSince = null
                    video
                }
            },
        )
        bumpMe()
    }

    private fun meNow(): Me {
        val me = user()
        if (me.status == AccountStatus.Deleted) {
            return Me(id = me.id, status = me.status, store = StoreName.fromWire(store), deletion = deletion)
        }
        return Me(
            id = me.id,
            status = me.status,
            onboardingStep = me.onboardingStep,
            store = StoreName.fromWire(store),
            billingRef = "br" + me.id.take(11),
            profile = profile,
            preferences = preferences,
            location = location.copy(city = location.city?.let { SampleData.city(it.id, language()) }),
            notifications = notifications,
            flags = mapOf("voice_prompts" to true, "message_requests" to true),
            moderation = moderation.filter(::standing),
            deletion = deletion,
            consentsDue = LEGAL.filter { (consents[it] ?: 0) < legalVersion(it) },
            review = review.takeIf { me.status == AccountStatus.PendingReview },
            distanceUnit = distanceUnit,
        )
    }

    override suspend fun me(): Fetched<Me> {
        val begun = settingsTap.begin()
        return route("me") {
            advanceBackground()
            val me = meNow()
            fetched("me:${me.id}", meVersion, me)
        }.also { fetched ->
            fetched.value.profile?.let { settingsTap.received(begun, it.settings) }
            settingsTap.distanceUnit(fetched.value.distanceUnit)
        }
    }

    override suspend fun cachedMe(): Me? = lock.withLock {
        val me = session ?: return@withLock null
        if (served.containsKey("me:${me.id}")) meNow() else null
    }

    override suspend fun setBasics(birthDate: LocalDate, gender: Gender, consents: ConsentVersions): OwnProfile = route("me.basics") {
        val me = full()
        if (profile.birthDate != null) fail(409, ProblemCodes.ALREADY_SET)
        if (consents.terms < 1 || consents.privacy < 1) fail(403, ProblemCodes.CONSENT_REQUIRED, "kinds" to "terms,privacy")
        if (gender == Gender.Unknown) fail(422, ProblemCodes.FIELD_INVALID)
        val age = Period.between(birthDate, now().atOffset(ZoneOffset.UTC).toLocalDate()).years
        if (age < 18) {
            session = null
            fail(422, ProblemCodes.UNDER_AGE)
        }
        profile = profile.copy(birthDate = birthDate, gender = gender, age = age)
        this.consents[ConsentKind.Terms] = consents.terms
        this.consents[ConsentKind.Privacy] = consents.privacy
        consents.guidelines?.let { this.consents[ConsentKind.Guidelines] = it }
        session = me.copy(onboardingStep = maxOf(me.onboardingStep, 1))
        bumpMe()
        profile
    }

    override suspend fun consents(): List<ConsentRecord> = route("me.consents") {
        user()
        consentRecords()
    }

    /** Every consent row, as the server lists them: the ones in effect and the withdrawn ones (with `withdrawnAt`). */
    private fun consentRecords(): List<ConsentRecord> =
        consents.map { (kind, version) -> ConsentRecord(kind, version, acceptedAt = consentAcceptedAt[kind] ?: now()) } +
            withdrawnConsents.values.filter { it.kind !in consents }

    override suspend fun setConsent(kind: ConsentKind, version: Int, accepted: Boolean): List<ConsentRecord> = route("me.consents.set") {
        user()
        if (kind == ConsentKind.Unknown || version < 1) fail(422, ProblemCodes.FIELD_INVALID)
        if (accepted) {
            if (consents[kind] != version) consentAcceptedAt[kind] = now()
            consents[kind] = version
            withdrawnConsents.remove(kind)
        } else {
            // As the server: only a consent in effect is withdrawn, and its row stays with the time.
            consents.remove(kind)?.let { was ->
                withdrawnConsents[kind] = ConsentRecord(kind, was, acceptedAt = consentAcceptedAt.remove(kind) ?: now(), withdrawnAt = now())
            }
        }
        // As the server: the marketing consent turns the offers notifications on or off in the same write.
        if (kind == ConsentKind.MarketingPush) notifications = notifications.copy(offers = accepted)
        // As the server: withdrawing the sensitive-fields consent deletes those answers.
        if (kind == ConsentKind.SensitiveFields && !accepted) {
            val sensitive = configNow(language()).catalog.fields.filter { it.sensitive }.map { it.id }.toSet()
            if (profile.fields.any { it.fieldId in sensitive }) {
                profile = profile.copy(v = profile.v + 1, fields = profile.fields.filterNot { it.fieldId in sensitive })
            }
        }
        bumpMe()
        consentRecords()
    }

    /**
     * `onboardingStep = DONE`: like the server, sign-up finishes only when
     * everything required is there; then the account is shown (or waits for
     * a review).
     */
    private fun finishOnboarding(me: AuthUser): AuthUser {
        val missing = buildList {
            if (profile.name.isBlank()) add("displayName")
            if (profile.birthDate == null || profile.gender == Gender.Unknown) add("basics")
            if (preferences.interestedIn.isEmpty()) add("interestedIn")
            if (profile.intention == null || profile.intention == Intention.Unknown) add("intention")
            if (profile.photos.count { it.status != PhotoStatus.Rejected } < LIMITS_PHOTOS_MIN) add("photos")
            if (location.city == null) add("location")
            if ((consents[ConsentKind.Guidelines] ?: 0) < 1) add("guidelines")
        }
        if (missing.isNotEmpty()) fail(422, ProblemCodes.FIELD_INVALID, "missing" to missing.joinToString(","))
        // The country is checked again at the finish: sign-up may have closed there since the location step.
        if (location.country in closedCountries) fail(403, ProblemCodes.COUNTRY_NOT_SUPPORTED)
        val next = if (waitlist) AccountStatus.PendingReview else AccountStatus.Active
        if (waitlist) {
            reviewSince = nowMs()
            review = ProfileReview(ReviewState.Waiting)
        }
        return me.copy(status = next, onboardingStep = OnboardingCodes.DONE)
    }

    override suspend fun updateProfile(patch: ProfilePatch): OwnProfile = route("me.profile") {
        val me = full()
        val about = patch.about
        if (about != null && about.length > LIMITS_ABOUT) fail(422, ProblemCodes.FIELD_INVALID)
        listOfNotNull(patch.displayName, patch.about, patch.jobTitle).plus(patch.prompts.orEmpty().mapNotNull { it.answer })
            .firstOrNull { refused(it) }?.let { fail(422, ProblemCodes.TEXT_REFUSED) }
        var next = profile.copy(
            name = patch.displayName ?: profile.name,
            about = patch.about ?: profile.about,
            job = patch.jobTitle ?: profile.job,
            intention = patch.intention ?: profile.intention,
            settings = patch.modeRomance?.let { profile.settings.copy(modeRomance = it) } ?: profile.settings,
        )
        val catalog = configNow(language()).catalog.fields.associateBy { it.id }
        patch.fields?.forEachIndexed { index, edit ->
            val rest = next.fields.filterNot { it.fieldId == edit.fieldId }
            val cleared = edit.option == null && edit.options == null && edit.number == null && edit.text == null
            // As the server: a sensitive field takes an answer only with the sensitive-fields consent.
            if (!cleared && catalog[edit.fieldId]?.sensitive == true && ConsentKind.SensitiveFields !in consents) {
                fail(422, ProblemCodes.FIELD_INVALID, "pointer" to "/fields/$index")
            }
            // As the server: a place is kept by its code and answered with its name.
            val place = if (catalog[edit.fieldId]?.kind == "place") edit.text?.let { code -> places()?.of(code)?.name ?: fail(422, ProblemCodes.FIELD_INVALID, "pointer" to "/fields/$index") } else null
            next = next.copy(fields = if (cleared) rest else rest + ProfileFieldValue(edit.fieldId, edit.option, edit.options, edit.number, edit.text, place))
        }
        patch.prompts?.forEach { edit ->
            val rest = next.prompts.filterNot { it.position == edit.position }
            val audio = edit.audio
            next = next.copy(
                prompts = when {
                    audio != null -> rest.filterNot { it.audioUrl == recordingUrl(audio.mediaId) } + spokenAnswer(edit.promptId, edit.position, audio.mediaId)
                    edit.answer == null -> rest
                    else -> rest + OwnPrompt(edit.promptId, edit.position, edit.answer, status = TextState.Checking)
                },
            )
        }
        patch.links?.let { links ->
            val on = SampleData.config("bazaar", "en", 1).profileLinks
            if (links["instagram"].let { it != null && it !is JsonNull } && !on.instagram) fail(422, ProblemCodes.FIELD_INVALID, "pointer" to "/links/instagram")
            if (links["spotify"].let { it != null && it !is JsonNull } && !on.spotify) fail(422, ProblemCodes.FIELD_INVALID, "pointer" to "/links/spotify")
            next = next.copy(
                links = try {
                    SampleLinks.apply(next.links, links)
                } catch (e: SampleLinks.Invalid) {
                    fail(422, ProblemCodes.FIELD_INVALID, "pointer" to "/links/${e.key}")
                },
            )
        }
        val textChanged = patch.about != null || patch.jobTitle != null || patch.displayName != null || patch.prompts != null
        // A name chosen ends the team's rename; changed texts go back to review without the old reason.
        if (patch.displayName != null) next = next.copy(nameRejectReason = null)
        profile = if (textChanged) next.copy(textState = TextState.Checking, textRejectReason = null, v = next.v + 1) else next.copy(v = next.v + 1)
        patch.onboardingStep?.let { step ->
            session = if (step >= OnboardingCodes.DONE && me.status == AccountStatus.Onboarding) finishOnboarding(me) else me.copy(onboardingStep = step)
        }
        bumpMe()
        profile
    }

    override suspend fun updatePreferences(patch: PreferencesPatch): DiscoveryPreferences = route("me.preferences") {
        full()
        // As the server: only a paid filter needs the plan's advanced filters.
        val paid = SampleData.config(store, "en", configVersion).catalog.fields.filter { it.premium }.map { it.key }.toSet()
        if (patch.filters.orEmpty().keys.any { it in paid } && !currentEntitlements().features.advancedFilters) {
            fail(403, ProblemCodes.ENTITLEMENT_REQUIRED, "feature" to "advanced_filters")
        }
        val ageMin = patch.ageMin ?: preferences.ageMin
        val ageMax = patch.ageMax ?: preferences.ageMax
        if (ageMin < 18 || ageMax < ageMin) fail(422, ProblemCodes.FIELD_INVALID)
        if (patch.activeWithinDays != null && patch.activeWithinDays !in ACTIVE_WITHIN) fail(400, ProblemCodes.VALIDATION_FAILED)
        preferences = preferences.copy(
            interestedIn = patch.interestedIn ?: preferences.interestedIn,
            ageMin = ageMin,
            ageMax = ageMax,
            maxDistanceKm = patch.maxDistanceKm ?: preferences.maxDistanceKm,
            wholeCountry = patch.wholeCountry ?: preferences.wholeCountry,
            verifiedOnly = patch.verifiedOnly ?: preferences.verifiedOnly,
            intents = patch.intents ?: preferences.intents,
            filters = patch.filters ?: preferences.filters,
            activeWithinDays = patch.activeWithinDays ?: preferences.activeWithinDays,
        )
        refillDeck()
        bumpMe()
        preferences
    }

    override suspend fun updateSettings(patch: SettingsPatch): Settings {
        val begun = settingsTap.begin()
        return updateSettingsNow(patch).also { settingsTap.received(begun, it) }
    }

    private suspend fun updateSettingsNow(patch: SettingsPatch): Settings = route("me.settings") {
        val me = full()
        if (patch.incognito == true && !currentEntitlements().features.incognito) {
            fail(403, ProblemCodes.ENTITLEMENT_REQUIRED, "feature" to "incognito")
        }
        // As the server: `default` or a template it knows.
        if (patch.template != null && patch.template !in TEMPLATE_CHOICES) fail(400, ProblemCodes.VALIDATION_FAILED)
        val s = profile.settings
        val next = Settings(
            incognito = patch.incognito ?: s.incognito,
            hideAge = patch.hideAge ?: s.hideAge,
            hideDistance = patch.hideDistance ?: s.hideDistance,
            showOnline = patch.showOnline ?: s.showOnline,
            showBirthday = patch.showBirthday ?: s.showBirthday,
            acceptCalls = patch.acceptCalls ?: s.acceptCalls,
            modeRomance = patch.modeRomance ?: s.modeRomance,
            snoozed = patch.snoozed ?: s.snoozed,
            template = patch.template ?: s.template,
        )
        profile = profile.copy(settings = next)
        if (patch.snoozed != null && me.status in setOf(AccountStatus.Active, AccountStatus.Snoozed)) {
            session = me.copy(status = if (next.snoozed) AccountStatus.Snoozed else AccountStatus.Active)
        }
        bumpMe()
        next
    }

    override suspend fun updateNotifications(patch: NotificationPrefsPatch): NotificationPrefs = route("me.notifications") {
        full()
        notifications = NotificationPrefs(
            messages = patch.messages ?: notifications.messages,
            matches = patch.matches ?: notifications.matches,
            likes = patch.likes ?: notifications.likes,
            calls = patch.calls ?: notifications.calls,
            offers = notifications.offers,
            previews = patch.previews ?: notifications.previews,
        )
        bumpMe()
        notifications
    }

    override suspend fun updateLocation(update: LocationUpdate): LocationResult = route("me.location") {
        full()
        val signedUp = session?.status != AccountStatus.Onboarding
        val manual = lastManualCityAt
        if (update.source == LocationSource.City && signedUp && manual != null && nowMs() - manual < MANUAL_CITY_EVERY_MS) {
            fail(429, ProblemCodes.RATE_LIMITED, "retryAfterSeconds" to (MANUAL_CITY_EVERY_MS - (nowMs() - manual) + 999) / 1000)
        }
        val last = lastLocationAt
        if (last != null && nowMs() - last < LOCATION_EVERY_MS) {
            fail(429, ProblemCodes.RATE_LIMITED, "retryAfterSeconds" to (LOCATION_EVERY_MS - (nowMs() - last) + 999) / 1000)
        }
        val lat = update.lat
        val lng = update.lng
        if (update.cityId == null && (lat == null || lng == null)) fail(422, ProblemCodes.FIELD_INVALID)
        // Like the server: the position picks a city and is forgotten.
        val city = update.cityId?.let { id -> cityOf(id) ?: fail(422, ProblemCodes.FIELD_INVALID) }
            ?: SampleData.cityCentres.minByOrNull { (_, c) -> sq(c.first - lat!!) + sq(c.second - lng!!) }?.key?.let { SampleData.city(it, language()) }
        // An account still signing up cannot place itself where sign-up is closed; a finished one is never held back.
        if (session?.status == AccountStatus.Onboarding && city?.country in closedCountries) fail(403, ProblemCodes.COUNTRY_NOT_SUPPORTED)
        lastLocationAt = nowMs()
        if (update.source == LocationSource.City && signedUp) lastManualCityAt = nowMs()
        location = location.copy(city = city, country = city?.country, source = update.source)
        bumpMe()
        LocationResult(city, city?.country)
    }

    private fun sq(x: Double) = x * x

    /** A sample city, or one of Iran's from the app's own list once a page has read it. */
    private fun cityOf(id: Int): City? = SampleData.cities(language()).firstOrNull { it.id == id } ?: places()?.town(id)?.city

    private fun places(): Places? = AppLanguage.entries.firstOrNull { it.tag == language() }?.let(Places::ready)

    override suspend fun startTravel(update: TravelUpdate): AccountLocation = route("me.travel") {
        full()
        if (location.city == null && location.country == null) fail(403, ProblemCodes.LOCATION_REQUIRED)
        if (!currentEntitlements().features.travelMode) fail(403, ProblemCodes.ENTITLEMENT_REQUIRED, "feature" to "travel_mode")
        val days = update.days ?: TravelUpdate.DEFAULT_DAYS
        if (days !in 1..TravelUpdate.MAX_DAYS) fail(400, ProblemCodes.VALIDATION_FAILED)
        val city = cityOf(update.cityId) ?: fail(422, ProblemCodes.FIELD_INVALID)
        val last = lastTravelAt
        if (last != null && nowMs() - last < LOCATION_EVERY_MS) {
            fail(429, ProblemCodes.RATE_LIMITED, "retryAfterSeconds" to (LOCATION_EVERY_MS - (nowMs() - last) + 999) / 1000)
        }
        lastTravelAt = nowMs()
        location = location.copy(travel = Travel(City(city.id, city.name), Instant.ofEpochMilli(nowMs() + days * DAY_MS)))
        bumpMe()
        location
    }

    override suspend fun endTravel(): AccountLocation = route("me.travel.end") {
        full()
        if (location.travel != null) {
            location = location.copy(travel = null)
            bumpMe()
        }
        location
    }

    override suspend fun cities(query: String, country: String?): List<City> = route("cities") {
        user()
        val q = query.trim()
        SampleData.findCities(q, country, language())
    }

    override suspend fun startPhotoUpload(position: Int, mime: PhotoMime, bytes: Long): PhotoUploadTicket = route("me.photos.start") {
        full()
        // An upload nobody completed holds its position for an hour, like the server's up:<photoId>.
        uploads.entries.removeAll { nowMs() - it.value.startedAt >= UPLOAD_TTL_MS }
        if (position !in 0 until LIMITS_PHOTOS) fail(422, ProblemCodes.FIELD_INVALID)
        if (profile.photos.size + uploads.size >= LIMITS_PHOTOS) fail(422, ProblemCodes.PHOTO_LIMIT)
        if (profile.photos.any { it.position == position } || uploads.values.any { it.position == position }) fail(409, ProblemCodes.POSITION_TAKEN)
        if (mime == PhotoMime.Unknown) fail(415, ProblemCodes.UNSUPPORTED_MEDIA_TYPE)
        if (bytes > MAX_PHOTO_BYTES || bytes <= 0) fail(413, ProblemCodes.PAYLOAD_TOO_LARGE)
        val id = nextId()
        uploads[id] = PendingUpload(position, nowMs())
        PhotoUploadTicket(
            id,
            UploadTarget(
                url = "https://uploads.example.com/u/$id?X-Amz-Signature=sample",
                method = "PUT",
                headers = mapOf("Content-Type" to mime.wire),
                expiresAt = now().plusSeconds(3600),
            ),
        )
    }

    /**
     * The presigned PUT, answered here instead of by storage: the bytes must
     * be a picture the size the ticket was asked for, sent before the ticket
     * expires.
     */
    override suspend fun put(target: UploadTarget, body: ByteArray, contentType: String, onProgress: (Float) -> Unit) {
        synchronized(_requestLog) { _requestLog += "sample.upload" }
        if (target.url.contains("/pvu/")) {
            // A profile video: the size and type its ticket was asked for, before it expires, in a few steps.
            val id = target.url.substringAfterLast('/').substringBefore('?')
            for (step in 1..UPLOAD_STEPS) {
                kotlinx.coroutines.delay(UPLOAD_STEP_MS)
                onProgress(step.toFloat() / UPLOAD_STEPS)
            }
            lock.withLock {
                val upload = videoUploads[id] ?: throw ApiError.Http(403, Problem(status = 403, code = null))
                if (target.expiresAt != null && now() > target.expiresAt) throw ApiError.Http(403, Problem(status = 403, code = null))
                if (body.size.toLong() != upload.bytes || contentType != ProfileVideoUpload.MIME) throw ApiError.Http(403, Problem(status = 403, code = null))
                upload.uploaded = true
            }
            return
        }
        if (target.url.contains(SampleFaceCheck.PATH)) {
            for (step in 1..UPLOAD_STEPS) {
                kotlinx.coroutines.delay(UPLOAD_STEP_MS)
                onProgress(step.toFloat() / UPLOAD_STEPS)
            }
            lock.withLock {
                if (target.expiresAt != null && now() > target.expiresAt) refuseUpload()
                faceCheck.put(target.url.substringAfter(SampleFaceCheck.PATH).substringBefore('?'), body.size, contentType)
            }
            return
        }
        if (target.url.contains("/m/") || target.url.contains("/vu/")) {
            // A recording or a chat photo: the size and type its ticket was asked for, before it expires.
            val id = target.url.substringAfterLast('/').substringBefore('?')
            lock.withLock {
                val upload = chatUploads[id] ?: promptUploads[id] ?: throw ApiError.Http(403, Problem(status = 403, code = null))
                if (target.expiresAt != null && now() > target.expiresAt) throw ApiError.Http(403, Problem(status = 403, code = null))
                if (body.size.toLong() != upload.bytes || contentType != upload.mime) throw ApiError.Http(403, Problem(status = 403, code = null))
                upload.body = body
            }
            onProgress(1f)
            return
        }
        val id = target.url.substringAfter("/u/", "").substringBefore('?')
        // A slow uplink, in a few steps, so the progress ring has something to show.
        for (step in 1..UPLOAD_STEPS) {
            kotlinx.coroutines.delay(UPLOAD_STEP_MS)
            onProgress(step.toFloat() / UPLOAD_STEPS)
        }
        lock.withLock {
            val upload = uploads[id] ?: throw ApiError.Http(403, Problem(status = 403, code = null))
            if (target.expiresAt != null && now() > target.expiresAt) throw ApiError.Http(403, Problem(status = 403, code = null))
            if (body.isEmpty() || !contentType.startsWith("image/")) throw ApiError.Http(400, Problem(status = 400, code = null))
            upload.uploaded = true
        }
    }

    /** A recording's presigned GET: what was sent here, or a tone as long as a seeded message says. */
    override suspend fun get(url: String, maxBytes: Long): ByteArray {
        synchronized(_requestLog) { _requestLog += "sample.download" }
        // A seeded card's voice answer: a tone as long as the card says (or a few seconds).
        if (url.startsWith(ANSWERS)) return tone(seededAnswerMs(url.substringBefore('?')) ?: SEEDED_ANSWER_MS)
        if (!url.startsWith(RECORDINGS)) throw ApiError.Http(403, Problem(status = 403, code = null))
        val id = url.removePrefix(RECORDINGS).substringBefore('?')
        val bytes = lock.withLock {
            recordings[id] ?: threads.values.asSequence().flatMap { it.messages.asSequence() }.firstOrNull { it.media?.id == id }?.media?.durationMs?.let(::tone)
        } ?: throw ApiError.Http(404, Problem(status = 404, code = null))
        if (bytes.size > maxBytes) throw ApiError.Http(413, Problem(status = 413, code = null))
        return bytes
    }

    override suspend fun completePhotoUpload(photoId: Id): PhotoProcessing = route("me.photos.complete") {
        full()
        profile.photos.firstOrNull { it.id == photoId }?.let { return@route PhotoProcessing(it.id, it.position, it.status) }
        val upload = uploads[photoId] ?: fail(404, ProblemCodes.NOT_FOUND)
        if (!upload.uploaded) fail(422, ProblemCodes.UPLOAD_MISSING)
        uploads.remove(photoId)
        profile = profile.copy(photos = profile.photos + OwnPhoto(photoId, upload.position, PhotoStatus.Processing))
        processingSince[photoId] = nowMs()
        // Every fourth photo is "refused by moderation", so the refused state can be seen.
        if (++uploadCount % REJECT_EVERY == 0) toReject += photoId
        bumpMe()
        PhotoProcessing(photoId, upload.position, PhotoStatus.Processing)
    }

    override suspend fun startProfileVideo(request: ProfileVideoUpload): ProfileVideoTicket = route("me.video.start") {
        val me = full()
        val on = configNow(language()).profileVideo
        if (!on.enabled) fail(403, ProblemCodes.PROFILE_VIDEO_OFF)
        if (request.mime != ProfileVideoUpload.MIME) fail(415, ProblemCodes.UNSUPPORTED_MEDIA_TYPE)
        if (request.bytes !in 1..ProfileVideoUpload.MAX_BYTES) fail(413, ProblemCodes.PAYLOAD_TOO_LARGE)
        if (request.durationMs !in 1..on.maxMs + VIDEO_GRACE_MS) fail(422, ProblemCodes.FIELD_INVALID)
        val id = nextId()
        videoUploads[id] = VideoUpload(request.bytes, request.durationMs)
        ProfileVideoTicket(
            id,
            UploadTarget(
                url = "https://uploads.example.com/pvu/${me.id}/$id?X-Amz-Signature=sample",
                method = "PUT",
                headers = mapOf("Content-Type" to request.mime, "Content-Length" to request.bytes.toString()),
                expiresAt = now().plusSeconds(900),
            ),
        )
    }

    override suspend fun completeProfileVideo(videoId: Id): OwnVideo = route("me.video.complete") {
        full()
        profile.video?.takeIf { it.id == videoId }?.let { return@route it }
        val upload = videoUploads[videoId] ?: fail(404, ProblemCodes.NOT_FOUND)
        if (!upload.uploaded) fail(422, ProblemCodes.UPLOAD_MISSING)
        videoUploads.remove(videoId)
        val video = OwnVideo(videoId, PhotoStatus.Processing, durationMs = upload.durationMs)
        profile = profile.copy(video = video)
        videoSince = nowMs()
        videoCount++
        bumpMe()
        video
    }

    override suspend fun deleteProfileVideo() = route("me.video.delete") {
        full()
        if (profile.video != null) {
            profile = profile.copy(video = null)
            videoSince = null
            bumpMe()
        }
    }

    override suspend fun reorderPhotos(photoIds: List<Id>): OwnProfile = route("me.photos.order") {
        full()
        if (photoIds.toSet() != profile.photos.map { it.id }.toSet() || photoIds.size != profile.photos.size) {
            fail(422, ProblemCodes.FIELD_INVALID)
        }
        val byId = profile.photos.associateBy { it.id }
        val main = mainPhoto()
        profile = profile.copy(photos = photoIds.mapIndexed { index, id -> byId.getValue(id).copy(position = index) })
        mainPhotoWas(main)
        bumpMe()
        profile
    }

    private fun mainPhoto(): Id? = profile.photos.minByOrNull { it.position }?.id

    /** As the server: another main photo takes the badge away, and gives up a clip that waits. */
    private fun mainPhotoWas(before: Id?) {
        if (mainPhoto() == before) return
        faceCheck.mainPhotoChanged()
        profile = profile.copy(verified = false)
    }

    override suspend fun deletePhoto(photoId: Id) = route("me.photos.delete") {
        full()
        if (profile.photos.none { it.id == photoId }) fail(404, ProblemCodes.NOT_FOUND)
        // During sign-up photos come and go freely; a shown profile keeps the minimum.
        if (user().status != AccountStatus.Onboarding && profile.photos.size <= LIMITS_PHOTOS_MIN) fail(422, ProblemCodes.PHOTO_MIN)
        val main = mainPhoto()
        profile = profile.copy(photos = profile.photos.filterNot { it.id == photoId })
        mainPhotoWas(main)
        processingSince.remove(photoId)
        toReject.remove(photoId)
        bumpMe()
    }

    override suspend fun profile(id: PublicUid): ProfileCard = route("profiles.get") {
        active(snoozedOk = true)
        val card = visible(id) ?: fail(404, ProblemCodes.NOT_FOUND)
        // As the server: links only while the two share an active conversation.
        val talking = threads.values.any { it.conversation.peer.id == id && it.conversation.state == ConversationState.Active }
        if (talking) card.copy(links = peerLinks(id)) else card
    }

    /** A peer's links in the sample: a handle from their id and one playlist. */
    private fun peerLinks(id: PublicUid) = ProfileLinks(
        instagram = "user_" + id.lowercase().filter { it.isLetterOrDigit() }.takeLast(8),
        spotify = "playlist:37i9dQZF1DXcBWIGoYBM5M",
    )

    // MARK: - The face check

    /** A feature the configuration has off answers like a path that does not exist, or with its own code. */
    private fun offered(on: Config.() -> Boolean, status: Int, code: String) {
        full()
        if (!configNow(language()).on()) fail(status, code)
    }

    override suspend fun verification(): Verification = route("me.verification") {
        offered({ verification.enabled }, 404, ProblemCodes.NOT_FOUND)
        advanceBackground()
        faceCheck.state()
    }

    override suspend fun startVerification(): VerificationTicket = route("me.verification.start") {
        offered({ verification.enabled }, 404, ProblemCodes.NOT_FOUND)
        advanceBackground()
        faceCheck.start(mainPhotoApproved = profile.photos.minByOrNull { it.position }?.status == PhotoStatus.Approved)
    }

    override suspend fun verificationUpload(checkId: Id, bytes: Long): UploadTarget = route("me.verification.upload") {
        offered({ verification.enabled }, 404, ProblemCodes.NOT_FOUND)
        faceCheck.link(checkId, bytes)
    }

    override suspend fun submitVerification(checkId: Id): Verification = route("me.verification.submit") {
        offered({ verification.enabled }, 404, ProblemCodes.NOT_FOUND)
        faceCheck.submit(checkId)
    }

    // MARK: - Hidden from people I know

    override suspend fun hiddenContacts(): List<HiddenContact> = route("me.hidden") {
        offered({ hiddenContacts.enabled }, 403, ProblemCodes.HIDDEN_CONTACTS_OFF)
        hiddenFrom.list()
    }

    override suspend fun hideContact(phone: String): HiddenContact = route("me.hidden.add") {
        offered({ hiddenContacts.enabled }, 403, ProblemCodes.HIDDEN_CONTACTS_OFF)
        hiddenFrom.add(phone, own = accountPhone, config = configNow(language()).hiddenContacts)
    }

    override suspend fun unhideContact(id: Id) = route("me.hidden.remove") {
        offered({ hiddenContacts.enabled }, 403, ProblemCodes.HIDDEN_CONTACTS_OFF)
        hiddenFrom.remove(id)
    }

    override suspend fun unhideAllContacts() = route("me.hidden.clear") {
        offered({ hiddenContacts.enabled }, 403, ProblemCodes.HIDDEN_CONTACTS_OFF)
        hiddenFrom.clear()
    }

    // MARK: - The opening question

    override suspend fun ownOpener(): OwnOpener? = route("me.opener") {
        offered({ opener.enabled }, 403, ProblemCodes.OPENER_OFF)
        openers.own()
    }

    override suspend fun setOpener(text: String): OwnOpener? = route("me.opener.set") {
        offered({ opener.enabled }, 403, ProblemCodes.OPENER_OFF)
        openers.put(text, REFUSED, SampleData.textRefused(language()))
    }

    override suspend fun deleteOpener() = route("me.opener.delete") {
        full()
        openers.delete()
    }

    override suspend fun openerOf(id: PublicUid): Opener? = route("profiles.opener") {
        offered({ opener.enabled }, 403, ProblemCodes.OPENER_OFF)
        if (visible(id) == null) fail(404, ProblemCodes.NOT_FOUND)
        openers.of(id)
    }

    // MARK: - Devices

    override suspend fun updateDevice(update: DeviceUpdate) = route("devices.current") {
        user()
        device = update
    }

    override suspend fun news(after: Id?): NewsPage = route("devices.news") {
        user()
        newsBox.page(after, configNow(language()).news)
    }

    override suspend fun newsToken(): NewsToken = route("devices.news.token") {
        newsBox.token(full().id, configNow(language()).news)
    }

    // MARK: - Deck and swipes

    /** What the deck answers while set: no network, a server failure, or nothing yet (screenshots of those states). */
    enum class DeckOutage { Offline, Failed, Slow }

    @Volatile var deckOutage: DeckOutage? = null

    override suspend fun deck(limit: Int): DeckPage {
        // Outside the route, which answers one request at a time.
        while (deckOutage == DeckOutage.Slow) delay(50)
        return deckNow(limit)
    }

    private suspend fun deckNow(limit: Int): DeckPage = route("deck") {
        active()
        when (deckOutage) {
            DeckOutage.Offline -> throw ApiError.Network(java.io.IOException("sample: no network"))
            DeckOutage.Failed -> fail(500, ProblemCodes.INTERNAL)
            DeckOutage.Slow, null -> Unit
        }
        val ids = deckQueue.filter { it !in blocked && it !in swiped }
        // City names in the request's language, as the server writes them.
        val cards = ids.take(limit.coerceIn(1, 50)).mapNotNull(SampleData::person)
            .map { card -> card.copy(city = card.city?.let { SampleData.city(it.id, language()) }) }
        val remaining = (ids.size - cards.size).coerceAtLeast(0)
        val exhausted = ids.size <= cards.size
        DeckPage(
            cards = cards,
            remaining = remaining,
            exhausted = exhausted,
            suggestions = when {
                !exhausted -> emptyList()
                preferences.activeWithinDays != 0 -> listOf(DeckSuggestion.WidenActive, DeckSuggestion.WidenDistance, DeckSuggestion.WidenAge, DeckSuggestion.Boost)
                else -> listOf(DeckSuggestion.WidenDistance, DeckSuggestion.WidenAge, DeckSuggestion.Boost)
            },
        )
    }

    override suspend fun swipe(swipes: List<Swipe>): SwipesResult = route("swipes") {
        active()
        if (swipes.size !in 1..HttpServerApi.MAX_SWIPES) fail(422, ProblemCodes.FIELD_INVALID)
        swipes.firstOrNull { (it.comment?.length ?: 0) > LIMITS_COMMENT }?.let { fail(422, ProblemCodes.FIELD_INVALID) }
        swipes.firstOrNull { it.comment != null && refused(it.comment) }?.let { fail(422, ProblemCodes.TEXT_REFUSED) }
        val results = swipes.map { swipe -> SwipeResult(swipe.target, outcome(swipe)).withConversation(swipe) }
        SwipesResult(results, currentEntitlements().quotas)
    }

    private fun outcome(swipe: Swipe): SwipeOutcome {
        val card = visible(swipe.target) ?: return SwipeOutcome.Skipped
        if (passedLikers.remove(card.id) != null) {
            // From Second Look: a like back is a match, a pass is final.
            if (swipe.action == SwipeAction.Pass) return SwipeOutcome.Passed
            if (swipe.action == SwipeAction.Unknown) return SwipeOutcome.Skipped
            return SwipeOutcome.Matched
        }
        // From the quick passes: a pass is final, a like goes as anywhere.
        val fromQuick = quickPassed.remove(card.id) != null
        if (fromQuick && swipe.action == SwipeAction.Pass) return SwipeOutcome.Passed
        if (!fromQuick && swipe.target in swiped) return SwipeOutcome.Duplicate
        val q = entitlements.quotas
        when (swipe.action) {
            SwipeAction.Pass -> {
                swiped += card.id
                deckQueue.remove(card.id)
                if (card.likesYou) passedLikers[card.id] = now() else if (swipe.quick == true) quickPassed[card.id] = now()
                return SwipeOutcome.Passed
            }
            SwipeAction.Like -> {
                val likes = q.likes
                if (likes != null && !likes.unlimited && likes.left == 0) return SwipeOutcome.Quota
                entitlements = entitlements.copy(quotas = q.copy(likes = likes?.copy(used = likes.used + 1)))
            }
            SwipeAction.Superlike -> {
                val superlikes = q.superlikes
                when {
                    superlikes != null && (superlikes.unlimited || superlikes.left > 0) ->
                        entitlements = entitlements.copy(quotas = q.copy(superlikes = superlikes.copy(used = superlikes.used + 1)))
                    entitlements.wallet.superlike > 0 ->
                        entitlements = entitlements.copy(wallet = entitlements.wallet.copy(superlike = entitlements.wallet.superlike - 1))
                    else -> return SwipeOutcome.Quota
                }
            }
            SwipeAction.Unknown -> return SwipeOutcome.Skipped
        }
        bumpEntitlements()
        swiped += card.id
        deckQueue.remove(card.id)
        return if (card.likesYou) SwipeOutcome.Matched else SwipeOutcome.Liked
    }

    private fun SwipeResult.withConversation(swipe: Swipe): SwipeResult {
        if (result != SwipeOutcome.Matched) return this
        val card = SampleData.person(target) ?: return this
        val id = nextId()
        val source = when {
            swipe.action == SwipeAction.Superlike -> ConversationSource.SuperLike
            swipe.item != null -> ConversationSource.ItemLike
            else -> ConversationSource.Like
        }
        val thread = Thread(
            Conversation(
                id = id,
                peer = ConversationPeer(card.id, card.name, card.photos.firstOrNull(), card.verified, activeRecently = card.activeRecently),
                state = ConversationState.Active,
                source = source,
                createdAt = now(),
            ),
            mutableListOf(),
        )
        swipe.comment?.takeIf { it.isNotBlank() }?.let { comment ->
            thread.messages += Message(nextId(), id, user().id, kind = MessageKind.LikeNote, body = comment, at = now())
        }
        thread.conversation = thread.conversation.copy(lastMessage = thread.messages.lastOrNull())
        threads[id] = thread
        bumpConversations()
        channel.publish(RealtimeTypes.CONVERSATION, id, ConversationEvent.serializer(), ConversationEvent(thread.conversation, ConversationChange.Matched))
        return copy(conversation = thread.conversation)
    }

    // MARK: - Likes

    override suspend fun likes(cursor: String?, limit: Int): LikesPage = route("likes") {
        active()
        val seeLikes = currentEntitlements().features.seeLikes
        boardLikes?.let { board -> return@route boardLikesPage(board, seeLikes, cursor, limit) }
        val likers = SampleData.people.filter { it.likesYou && it.id !in swiped && it.id !in blocked }
        val start = cursor?.removePrefix("c")?.toIntOrNull() ?: 0
        val page = likers.drop(start).take(limit.coerceIn(1, 50))
        val items = page.mapIndexed { index, card ->
            val superlike = (start + index) == 0
            val shown = seeLikes || superlike
            LikeItem(
                liker = if (shown) card else null,
                blurhash = card.photos.firstOrNull()?.blurhash,
                kind = if (superlike) LikeKind.Superlike else LikeKind.Like,
                item = if (superlike) card.photos.firstOrNull()?.let { LikedItem(app.core.model.ItemKind.Photo, it.id) } else null,
                comment = if (shown && superlike) sampleNote() else null,
            )
        }
        val next = (start + page.size).takeIf { it < likers.size }?.let { "c$it" }
        LikesPage(total = likers.size, items = items, nextCursor = next)
    }

    override suspend fun secondLook(cursor: String?, limit: Int): LikesPage = route("likes.second-look") {
        active()
        val open = currentEntitlements().features.secondLook
        val passed = passedLikers.entries.filter { it.key !in blocked }.sortedByDescending { it.value }.mapNotNull { SampleData.person(it.key) }
        val start = cursor?.removePrefix("c")?.toIntOrNull() ?: 0
        val page = passed.drop(start).take(limit.coerceIn(1, 50))
        val items = page.map { card -> LikeItem(liker = if (open) card.copy(likesYou = true) else null, blurhash = card.photos.firstOrNull()?.blurhash, kind = LikeKind.Like) }
        val next = (start + page.size).takeIf { it < passed.size }?.let { "c$it" }
        LikesPage(total = passed.size, items = items, nextCursor = next)
    }

    override suspend fun quickPasses(cursor: String?, limit: Int): QuickPassesPage = route("likes.second-look.quick") {
        active()
        val open = currentEntitlements().features.secondLook
        val passed = quickPassed.entries.filter { it.key !in blocked }.sortedByDescending { it.value }
        val start = cursor?.removePrefix("c")?.toIntOrNull() ?: 0
        val page = passed.drop(start).take(limit.coerceIn(1, 50))
        val items = page.mapNotNull { (id, at) ->
            SampleData.person(id)?.let { card ->
                QuickPassItem(card = card.takeIf { open }, blurhash = card.photos.firstOrNull()?.blurhash.takeUnless { open }, at = at)
            }
        }
        val next = (start + page.size).takeIf { it < passed.size }?.let { "c$it" }
        QuickPassesPage(total = passed.size, items = items, nextCursor = next)
    }

    override suspend fun views(cursor: String?, limit: Int): ViewsPage = route("views") {
        active()
        val open = currentEntitlements().features.profileViews
        // A few people of the sample looked at the profile in the last hours.
        val viewers = SampleData.people.filter { !it.likesYou && it.id !in blocked }.take(SAMPLE_VIEWERS)
        val start = cursor?.removePrefix("c")?.toIntOrNull() ?: 0
        val page = viewers.drop(start).take(limit.coerceIn(1, 50))
        val items = page.mapIndexed { i, card ->
            ViewItem(viewer = card.takeIf { open }, blurhash = card.photos.firstOrNull()?.blurhash.takeUnless { open }, at = now().minusSeconds(3_600L * (start + i + 1)))
        }
        val next = (start + page.size).takeIf { it < viewers.size }?.let { "c$it" }
        ViewsPage(total = viewers.size, items = items, nextCursor = next)
    }

    override suspend fun exploreTabs(): ExploreTabs = route("explore.tabs") {
        active()
        val views = currentEntitlements().features.profileViews
        fun label(en: String, fa: String, tr: String) = when (language()) {
            "fa" -> fa
            "tr" -> tr
            else -> en
        }
        ExploreTabs(
            listOf(
                ExploreTab("top", ExploreKind.Top, label("Top picks", "برترین‌ها", "En iyiler")),
                ExploreTab("online", ExploreKind.Online, label("Online now", "آنلاین حالا", "Şimdi çevrimiçi")),
                ExploreTab("nearby", ExploreKind.Nearby, label("Nearby", "نزدیک", "Yakındakiler")),
                ExploreTab("new", ExploreKind.New, label("New here", "تازه‌واردها", "Yeni gelenler")),
                ExploreTab("visitors", ExploreKind.Visitors, label("Visitors", "بازدیدکنندگان", "Ziyaretçiler"), locked = !views, feature = "profile_views"),
                ExploreTab("marriage", ExploreKind.Goal, label("Marriage", "ازدواج", "Evlilik")),
                ExploreTab("birthday", ExploreKind.Birthday, label("Birthdays today", "تولدشونه!", "Bugün doğanlar")),
                // This week's collection ends at next Monday's midnight.
                ExploreTab(
                    "this_week",
                    ExploreKind.Collection,
                    label("Travellers", "اهل سفر", "Gezginler"),
                    until = java.time.LocalDate.now().with(java.time.temporal.TemporalAdjusters.next(java.time.DayOfWeek.MONDAY))
                        .atStartOfDay(java.time.ZoneId.systemDefault()).toInstant(),
                ),
            ),
        )
    }

    override suspend fun explore(tab: String, cursor: String?, limit: Int): ExplorePage = route("explore.page") {
        active()
        // Each tab its own slice of the sample, in its own order.
        val people = SampleData.people.filter { it.id !in blocked && it.id !in passedLikers }
        val listed = when (tab) {
            "top" -> people.sortedByDescending { it.photos.size }
            "online" -> people.filter { it.activeRecently }
            "nearby" -> people.filter { it.distance != null }.sortedBy { it.distance?.km ?: Int.MAX_VALUE }
            "new" -> people.reversed().take(6)
            "marriage" -> people.filter { it.intention == Intention.Marriage }
            "birthday" -> people.filter { it.birthday }
            "this_week" -> people.filterIndexed { index, _ -> index % 2 == 0 }
            else -> throw ApiError.Http(404, Problem.of(404, ProblemCodes.NOT_FOUND))
        }
        val start = cursor?.removePrefix("c")?.toIntOrNull() ?: 0
        val page = listed.drop(start).take(limit.coerceIn(1, 30))
        ExplorePage(cards = page, nextCursor = (start + page.size).takeIf { it < listed.size }?.let { "c$it" })
    }

    /** The sample super like's note, in the reader's language as a person there would write it. */
    private fun sampleNote(): String = when (language()) {
        "fa" -> "مجموعه‌ی نقشه‌هات عالیه!"
        "tr" -> "Harita koleksiyonun harika!"
        else -> "Your map collection is great!"
    }

    /**
     * A photo's blurhash as a tour wants it drawn (the one its own picture
     * gives), or null for the sample's; set by screen tours only.
     */
    @Volatile var blurhashOf: (photoId: Id) -> String? = { null }

    /** The staged likes: the first (a like) is the day's free look; super likes and notes stay hidden without `see_likes`. */
    private fun boardLikesPage(board: List<BoardLike>, seeLikes: Boolean, cursor: String?, limit: Int): LikesPage {
        val start = cursor?.removePrefix("c")?.toIntOrNull() ?: 0
        val page = board.drop(start).take(limit.coerceIn(1, 50))
        val items = page.mapIndexed { index, like ->
            val card = SampleData.person(like.id)!!
            val shown = seeLikes || (start + index == 0 && like.kind == LikeKind.Like)
            LikeItem(
                liker = if (shown) card else null,
                blurhash = card.photos.firstOrNull()?.let { photo -> blurhashOf(photo.id) ?: photo.blurhash },
                kind = like.kind,
                comment = if (shown) like.note else null,
            )
        }
        val next = (start + page.size).takeIf { it < board.size }?.let { "c$it" }
        return LikesPage(total = board.size, items = items, nextCursor = next)
    }

    // MARK: - Conversations and messages

    private fun liveThread(conversationId: Id): Thread {
        val thread = threads[conversationId] ?: fail(404, ProblemCodes.NOT_FOUND)
        if (thread.conversation.peer.id in blocked) fail(404, ProblemCodes.NOT_FOUND)
        return thread
    }

    override suspend fun conversations(cursor: String?, limit: Int): Fetched<ConversationsPage> = route("conversations") {
        active(snoozedOk = true)
        val sorted = threads.values
            .filter { it.conversation.peer.id !in blocked }
            .map { it.conversation }
            .sortedByDescending { it.lastMessage?.at ?: it.createdAt }
        val start = cursor?.removePrefix("c")?.toIntOrNull() ?: 0
        val page = sorted.drop(start).take(limit.coerceIn(1, 100))
        val next = (start + page.size).takeIf { it < sorted.size }?.let { "c$it" }
        val value = ConversationsPage(page, next)
        if (cursor == null) fetched("conversations:$limit", conversationsVersion, value) else Fetched(value, changed = true)
    }

    private fun page(thread: Thread, items: List<Message>, hasMore: Boolean) = MessagesPage(
        items = items,
        hasMore = hasMore,
        // Everything here is durable at once: the cursor is the newest id returned.
        syncCursor = items.lastOrNull()?.id ?: thread.messages.lastOrNull()?.id,
        readCursors = ReadCursors(me = thread.conversation.myReadId, peer = thread.conversation.peerReadId),
        peerDeliveredId = thread.conversation.peerDeliveredId,
        writeLagMs = 0,
    )

    /** History of an ended conversation answers 410, whatever ended it; every other route of it 404. */
    private fun readableThread(conversationId: Id): Thread {
        val thread = liveThread(conversationId)
        if (thread.conversation.state == ConversationState.Ended) fail(410, ProblemCodes.CONVERSATION_ENDED)
        return thread
    }

    override suspend fun messagesBefore(conversationId: Id, before: Id?, limit: Int): MessagesPage = route("conversations.messages") {
        active(snoozedOk = true)
        val thread = readableThread(conversationId)
        val older = thread.messages.filter { before == null || it.id.toLong() < before.toLong() }
        val items = older.takeLast(limit.coerceIn(1, 100))
        page(thread, items, hasMore = older.size > items.size)
    }

    override suspend fun messagesAfter(conversationId: Id, after: Id, limit: Int): MessagesPage = route("conversations.messages") {
        active(snoozedOk = true)
        val thread = readableThread(conversationId)
        val newer = thread.messages.filter { it.id.toLong() > after.toLong() }
        val items = newer.take(limit.coerceIn(1, 200))
        page(thread, items, hasMore = newer.size > items.size)
    }

    override suspend fun sendMessage(conversationId: Id, request: SendMessageRequest): SentMessage = route("conversations.send") {
        val me = active(snoozedOk = true)
        sentByClientId[request.clientId]?.let { earlier ->
            // A client id names one message for good: reused for another conversation it is refused.
            if (earlier.conversationId != conversationId) fail(409, ProblemCodes.CONFLICT)
            return@route SentMessage(earlier, replayed = true)
        }
        val thread = liveThread(conversationId)
        // Sending into an ended conversation is a 404, like every action on it (only history says 410).
        if (thread.conversation.state == ConversationState.Ended) fail(404, ProblemCodes.NOT_FOUND)
        val body = request.body
        var media: MessageMedia? = null
        if (request.viewOnce == true && request.kind != MessageKind.Image) fail(400, ProblemCodes.VALIDATION_FAILED)
        when (request.kind) {
            MessageKind.Text -> if (body.isNullOrBlank()) fail(422, ProblemCodes.FIELD_INVALID)
            MessageKind.Gif -> {
                // Only an id an answer listed, as the server takes it; the bubble draws its animated file.
                val gif = SampleGifs.byId(body.orEmpty()) ?: fail(422, SampleGifs.GIF_UNKNOWN)
                media = MessageMedia(url = gif.anim, mime = "image/webp", w = gif.w, h = gif.h)
            }
            MessageKind.Voice, MessageKind.Image -> {
                // Held to its upload, as the server holds it: this sender, this conversation, this kind, uploaded, not sent.
                val mediaId = request.mediaId ?: fail(400, ProblemCodes.VALIDATION_FAILED)
                val upload = chatUploads[mediaId]
                if (upload == null || upload.sender != me.id || upload.conversationId != conversationId) fail(422, ProblemCodes.UPLOAD_MISSING)
                if (upload.photo != (request.kind == MessageKind.Image)) fail(422, ProblemCodes.FIELD_INVALID)
                val file = upload.body ?: fail(422, ProblemCodes.UPLOAD_MISSING)
                chatUploads.remove(mediaId)
                recordings[mediaId] = file
                media = if (upload.photo) {
                    val (w, h) = pictureSize(file) ?: fail(415, ProblemCodes.VALIDATION_FAILED)
                    // A view-once photo carries no size or blurhash: they would show it.
                    if (request.viewOnce == true) MessageMedia(id = mediaId, mime = upload.mime, viewOnce = true) else MessageMedia(id = mediaId, mime = upload.mime, w = w, h = h)
                } else {
                    MessageMedia(id = mediaId, mime = upload.mime, durationMs = upload.durationMs)
                }
            }
            MessageKind.Reaction, MessageKind.Unsend -> {
                val target = thread.messages.firstOrNull { it.id == request.refId } ?: fail(404, ProblemCodes.NOT_FOUND)
                if (request.kind == MessageKind.Unsend && target.senderId != me.id) fail(404, ProblemCodes.NOT_FOUND)
            }
            else -> fail(422, ProblemCodes.FIELD_INVALID)
        }
        if ((body?.length ?: 0) > LIMITS_MESSAGE) fail(422, ProblemCodes.FIELD_INVALID)
        if (body != null && refused(body)) fail(422, ProblemCodes.MESSAGE_REFUSED)
        if (body != null && CAUTION.any { body.contains(it, ignoreCase = true) } && request.confirm != CONFIRM_TOKEN) {
            fail(409, ProblemCodes.CONFIRM_REQUIRED, "confirmToken" to CONFIRM_TOKEN, "category" to "money")
        }
        val message = Message(
            id = nextId(), conversationId = conversationId, senderId = me.id, clientId = request.clientId,
            kind = request.kind, body = body, refId = request.refId, media = media, at = now(),
        )
        thread.messages += message
        sentByClientId[request.clientId] = message
        thread.conversation = thread.conversation.copy(lastMessage = message, myReadId = message.id)
        bumpConversations()
        channel.publish(RealtimeTypes.MESSAGE, message.id, Message.serializer(), message)
        if (message.kind == MessageKind.Text || message.kind == MessageKind.Gif) channel.mine(message)
        SentMessage(message, replayed = false)
    }

    /** When each view-once photo was first opened here (by this account): a repeat within the minute gets that minute's link. */
    private val viewOnceOpenedAt = java.util.concurrent.ConcurrentHashMap<Id, Instant>()

    private fun markViewOnce(thread: Thread, messageId: Id, opened: Boolean) {
        val index = thread.messages.indexOfFirst { it.id == messageId }.takeIf { it >= 0 } ?: return
        val message = thread.messages[index]
        val media = message.media ?: return
        thread.messages[index] = message.copy(media = if (opened) media.copy(opened = true) else media.copy(expired = true))
        if (opened) channel.publish(RealtimeTypes.MESSAGE_OPENED, nextId(), MessageOpenedEvent.serializer(), MessageOpenedEvent(thread.conversation.id, messageId))
    }

    override suspend fun openViewOnce(conversationId: Id, mediaId: Id): ChatMediaLink = route("conversations.media.open") {
        val me = active(snoozedOk = true)
        val thread = liveThread(conversationId)
        if (thread.conversation.state == ConversationState.Ended) fail(404, ProblemCodes.NOT_FOUND)
        // Only the recipient opens one; to the sender it is not there.
        val message = thread.messages.firstOrNull { it.media?.id == mediaId && it.media.viewOnce && it.senderId != me.id } ?: fail(404, ProblemCodes.NOT_FOUND)
        if (message.media?.expired == true) fail(410, ProblemCodes.VIEW_ONCE_EXPIRED)
        val now = now()
        val first = viewOnceOpenedAt[mediaId]
        if (first != null && now.isAfter(first.plusSeconds(VIEW_ONCE_LINK_SECONDS))) fail(410, ProblemCodes.VIEW_ONCE_OPENED)
        if (first == null && message.media?.opened == true) fail(410, ProblemCodes.VIEW_ONCE_OPENED)
        val at = first ?: now.also {
            viewOnceOpenedAt[mediaId] = it
            markViewOnce(thread, message.id, opened = true)
        }
        ChatMediaLink("$RECORDINGS$mediaId?X-Amz-Signature=sample", at.plusSeconds(VIEW_ONCE_LINK_SECONDS))
    }

    override suspend fun startChatMedia(conversationId: Id, request: ChatMediaUploadRequest): ChatMediaTicket = route("conversations.media.start") {
        val me = active(snoozedOk = true)
        val thread = liveThread(conversationId)
        if (thread.conversation.state == ConversationState.Ended) fail(404, ProblemCodes.NOT_FOUND)
        val durationMs = when (request.kind) {
            ChatMediaUploadRequest.VOICE -> {
                val ms = request.durationMs ?: fail(400, ProblemCodes.VALIDATION_FAILED)
                if (request.mime !in VOICE_MIMES || request.bytes !in VOICE_MIN_BYTES..VOICE_MAX_BYTES || ms !in VOICE_MIN_MS..VOICE_MAX_MS) fail(400, ProblemCodes.VALIDATION_FAILED)
                ms
            }
            ChatMediaUploadRequest.IMAGE -> {
                if (request.mime !in PHOTO_MIMES || request.bytes !in PHOTO_MIN_BYTES..PHOTO_MAX_BYTES || request.durationMs != null) fail(400, ProblemCodes.VALIDATION_FAILED)
                0L
            }
            else -> fail(400, ProblemCodes.VALIDATION_FAILED)
        }
        val id = nextId()
        chatUploads[id] = ChatUpload(conversationId, me.id, request.mime, request.bytes, durationMs)
        ChatMediaTicket(
            id,
            UploadTarget(
                url = "https://uploads.example.com/m/$conversationId/$id?X-Amz-Signature=sample",
                method = "PUT",
                headers = mapOf("Content-Type" to request.mime, "Content-Length" to request.bytes.toString()),
                expiresAt = now().plusSeconds(900),
            ),
        )
    }

    override suspend fun startVoicePrompt(request: VoicePromptUpload): VoicePromptTicket = route("me.prompts.voice") {
        val me = full()
        if (request.mime !in VOICE_MIMES) fail(400, ProblemCodes.VALIDATION_FAILED)
        if (request.bytes !in VOICE_MIN_BYTES..PROMPT_MAX_BYTES || request.durationMs !in PROMPT_MIN_MS..PROMPT_MAX_MS) fail(400, ProblemCodes.VALIDATION_FAILED)
        val id = nextId()
        promptUploads[id] = ChatUpload("", me.id, request.mime, request.bytes, request.durationMs)
        VoicePromptTicket(
            id,
            UploadTarget(
                url = "https://uploads.example.com/vu/${me.id}/$id?X-Amz-Signature=sample",
                method = "PUT",
                headers = mapOf("Content-Type" to request.mime, "Content-Length" to request.bytes.toString()),
                expiresAt = now().plusSeconds(900),
            ),
        )
    }

    /**
     * A voice answer as the server keeps it: one the profile already holds
     * keeps its state where it moves; a new upload (this account's, sent)
     * waits for a moderator.
     */
    private fun spokenAnswer(promptId: Int, position: Int, mediaId: Id): OwnPrompt {
        val url = recordingUrl(mediaId)
        profile.prompts.firstOrNull { it.audioUrl == url }?.let { held -> return held.copy(promptId = promptId, position = position) }
        val upload = promptUploads[mediaId]
        if (upload == null || upload.sender != user().id) fail(422, ProblemCodes.UPLOAD_MISSING)
        val file = upload.body ?: fail(422, ProblemCodes.UPLOAD_MISSING)
        promptUploads.remove(mediaId)
        recordings[mediaId] = file
        return OwnPrompt(promptId, position = position, audioMs = upload.durationMs.toInt(), audioUrl = url, status = TextState.Checking)
    }

    private fun recordingUrl(mediaId: Id): String = "$RECORDINGS$mediaId?X-Amz-Signature=sample"

    /** How long a seeded card's voice answer at [url] is. */
    private fun seededAnswerMs(url: String): Long? =
        (SampleData.people + SampleData.boardPeople).asSequence().flatMap { it.prompts.asSequence() }.firstOrNull { it.audioUrl?.substringBefore('?') == url }?.audioMs?.toLong()

    override suspend fun chatMediaLink(conversationId: Id, mediaId: Id): ChatMediaLink = route("conversations.media.link") {
        active(snoozedOk = true)
        val thread = liveThread(conversationId)
        if (thread.conversation.state == ConversationState.Ended) fail(404, ProblemCodes.NOT_FOUND)
        // A view-once photo is read only through its open call.
        if (thread.messages.none { it.media?.id == mediaId && !it.media.viewOnce }) fail(404, ProblemCodes.NOT_FOUND)
        ChatMediaLink("$RECORDINGS$mediaId?X-Amz-Signature=sample", now().plusSeconds(600))
    }

    override suspend fun sendReceipts(conversationId: Id, receipts: ReceiptsRequest) = route("conversations.receipts") {
        active(snoozedOk = true)
        val thread = liveThread(conversationId)
        val readUpTo = receipts.readUpTo
        if (readUpTo != null) {
            val current = thread.conversation.myReadId?.toLong() ?: 0
            if (readUpTo.toLong() > current) {
                val unread = thread.messages.count { it.senderId != SampleData.ME && it.id.toLong() > readUpTo.toLong() }
                thread.conversation = thread.conversation.copy(myReadId = readUpTo, unread = unread)
                bumpConversations()
                channel.publish(RealtimeTypes.RECEIPT, nextId(), ReceiptEvent.serializer(), ReceiptEvent(conversationId, SampleData.ME, readUpTo = readUpTo))
            }
        }
    }

    override suspend fun sendTyping(conversationId: Id) = route("conversations.typing") {
        active(snoozedOk = true)
        liveThread(conversationId)
        Unit
    }

    override suspend fun conversationPresence(conversationId: Id): PeerPresence = route("conversations.presence") {
        val peer = liveThread(conversationId).conversation.peer
        if (peer.online) PeerPresence(online = true) else PeerPresence(lastSeenAt = now().minusSeconds(35 * 60))
    }

    override suspend fun updateConversation(conversationId: Id, patch: ConversationPatch): Conversation = route("conversations.update") {
        active(snoozedOk = true)
        val thread = liveThread(conversationId)
        val c = thread.conversation
        thread.conversation = c.copy(
            callsAllowed = patch.allowCalls?.let { c.callsAllowed.copy(me = it) } ?: c.callsAllowed,
            muted = patch.muted ?: c.muted,
        )
        bumpConversations()
        channel.publish(RealtimeTypes.CONVERSATION, nextId(), ConversationEvent.serializer(), ConversationEvent(thread.conversation, ConversationChange.Updated))
        thread.conversation
    }

    override suspend fun unmatch(conversationId: Id) = route("conversations.unmatch") {
        active(snoozedOk = true)
        liveThread(conversationId)
        threads.remove(conversationId)
        bumpConversations()
        channel.publish(RealtimeTypes.CONVERSATION_END, nextId(), ConversationEndEvent.serializer(), ConversationEndEvent(conversationId))
    }

    // MARK: - Message requests

    override suspend fun sendMessageRequest(to: PublicUid, body: String, clientId: String): SentRequest = route("requests.send") {
        active(snoozedOk = true)
        requestByClientId[clientId]?.let { earlier ->
            if (earlier.to.id != to) fail(409, ProblemCodes.CONFLICT)
            return@route earlier
        }
        val card = visible(to) ?: fail(404, ProblemCodes.NOT_FOUND)
        if (threads.values.any { it.conversation.peer.id == to }) fail(409, ProblemCodes.ALREADY_MATCHED)
        if (requests.any { (box, r) -> box == RequestBox.Sent && r.peer.id == to && r.status == RequestStatus.Pending }) {
            fail(409, ProblemCodes.ALREADY_REQUESTED)
        }
        if (refused(body)) fail(422, ProblemCodes.TEXT_REFUSED)
        spendDm()
        val sent = SentRequest(nextId(), summary(card), body, RequestStatus.Pending, now())
        requests += RequestBox.Sent to MessageRequest(sent.id, sent.to, body, RequestStatus.Pending, sent.at)
        requestByClientId[clientId] = sent
        sent
    }

    override suspend fun addRequestText(requestId: Id, body: String, clientId: String): SentRequest = route("requests.add") {
        active(snoozedOk = true)
        requestByClientId[clientId]?.let { return@route it }
        val index = requests.indexOfFirst { (b, r) -> b == RequestBox.Sent && r.id == requestId && r.status == RequestStatus.Pending }
        if (index < 0) fail(404, ProblemCodes.NOT_FOUND)
        if (refused(body)) fail(422, ProblemCodes.TEXT_REFUSED)
        spendDm()
        val request = requests[index].second.let { it.copy(texts = it.texts + RequestText(nextId(), body, at = now())) }
        requests[index] = RequestBox.Sent to request
        SentRequest(request.id, request.peer, request.body, request.status, request.at, request.texts).also { requestByClientId[clientId] = it }
    }

    /** One first message from today's free ones, else from the wallet. */
    private fun spendDm() {
        val dm = entitlements.quotas.dm
        when {
            dm != null && (dm.unlimited || dm.left > 0) -> entitlements = entitlements.copy(quotas = entitlements.quotas.copy(dm = dm.copy(used = dm.used + 1)))
            entitlements.wallet.dm > 0 -> entitlements = entitlements.copy(wallet = entitlements.wallet.copy(dm = entitlements.wallet.dm - 1))
            else -> fail(429, ProblemCodes.QUOTA_EXCEEDED, "feature" to "dm", "resetsAt" to nextMidnight(), "canBuy" to true)
        }
        bumpEntitlements()
    }

    override suspend fun messageRequests(box: RequestBox, cursor: String?): MessageRequestsPage = route("requests") {
        active(snoozedOk = true)
        MessageRequestsPage(
            items = requests.filter { (b, r) -> b == box && r.peer.id !in blocked && r.status in listed(b) }.map { (b, r) -> shownTo(b, r) },
            nextCursor = null,
        )
    }

    /** The inbox lists what waits for an answer; the sender's box also what went unanswered. */
    private fun listed(box: RequestBox): Set<RequestStatus> =
        if (box == RequestBox.Inbox) setOf(RequestStatus.Pending) else setOf(RequestStatus.Pending, RequestStatus.Declined, RequestStatus.Expired)

    /** A decline is never shown to its sender: it reads as pending. */
    private fun shownTo(box: RequestBox, request: MessageRequest): MessageRequest =
        if (box == RequestBox.Sent && request.status == RequestStatus.Declined) request.copy(status = RequestStatus.Pending) else request

    override suspend fun acceptMessageRequest(requestId: Id): Conversation = route("requests.accept") {
        active(snoozedOk = true)
        val index = requests.indexOfFirst { (b, r) -> b == RequestBox.Inbox && r.id == requestId && r.status == RequestStatus.Pending }
        if (index < 0) fail(404, ProblemCodes.NOT_FOUND)
        val request = requests[index].second
        requests[index] = RequestBox.Inbox to request.copy(status = RequestStatus.Accepted)
        val id = nextId()
        val lines = request.lines.map { Message(nextId(), id, request.peer.id, kind = MessageKind.Text, body = it.body, at = it.at) }
        val conversation = Conversation(
            id = id,
            peer = ConversationPeer(request.peer.id, request.peer.name, request.peer.photo, request.peer.verified),
            state = ConversationState.Active,
            source = ConversationSource.Request,
            createdAt = now(),
            lastMessage = lines.last(),
            unread = lines.size,
        )
        threads[id] = Thread(conversation, lines.toMutableList())
        swiped += request.peer.id
        bumpConversations()
        channel.publish(RealtimeTypes.CONVERSATION, nextId(), ConversationEvent.serializer(), ConversationEvent(conversation, ConversationChange.Accepted))
        conversation
    }

    override suspend fun declineMessageRequest(requestId: Id) = route("requests.decline") {
        active(snoozedOk = true)
        val index = requests.indexOfFirst { (b, r) -> b == RequestBox.Inbox && r.id == requestId }
        if (index < 0) fail(404, ProblemCodes.NOT_FOUND)
        requests[index] = RequestBox.Inbox to requests[index].second.copy(status = RequestStatus.Declined)
    }

    override suspend fun withdrawMessageRequest(requestId: Id) = route("requests.withdraw") {
        active(snoozedOk = true)
        val index = requests.indexOfFirst { (b, r) -> b == RequestBox.Sent && r.id == requestId }
        if (index < 0) fail(404, ProblemCodes.NOT_FOUND)
        requests[index] = RequestBox.Sent to requests[index].second.copy(status = RequestStatus.Withdrawn)
    }

    // MARK: - Calls

    /** Moves a call along the clock: the other side answers after [answerAfterMs], a ring lapses after 45 s. */
    private fun advance(call: Call): Call {
        if (call.state != CallState.Ringing) return call
        val elapsed = nowMs() - call.placedAt.toEpochMilli()
        val answerAfter = answerAfterMs
        val next = when {
            call.role == CallRole.Caller && answerAfter != null && elapsed >= answerAfter && elapsed < RING_SECONDS * 1000 ->
                call.copy(state = CallState.Active, rangAt = call.placedAt.plusMillis(500), answeredAt = call.placedAt.plusMillis(answerAfter))
            elapsed >= RING_SECONDS * 1000 -> {
                val missed = call.copy(state = CallState.Missed, outcome = CallOutcome.Missed, endedAt = call.ringExpiresAt, durationSeconds = 0, endReason = "ring_timeout")
                // The call's move first, then its line in the chat, as the server orders them.
                calls[call.id] = missed
                publishCall(missed)
                return finish(missed)
            }
            // The other person's phone rings: the caller sees it (they show they are online).
            call.role == CallRole.Caller && call.rangAt == null && elapsed >= SAMPLE_RANG_AFTER_MS ->
                call.copy(rangAt = call.placedAt.plusMillis(SAMPLE_RANG_AFTER_MS))
            else -> call
        }
        calls[call.id] = next
        if (next != call) publishCall(next)
        return next
    }

    /** The sample's own timers for a call it rings: the other phone rings, they answer, or the ring runs out. */
    private val callTimers = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** Every move of a call, on the account's channel, as the server publishes it. */
    private fun publishCall(call: Call) {
        channel.publish(RealtimeTypes.CALL, nextId(), Call.serializer(), call)
    }

    /**
     * Moves [callId] along at the moments it would move, so a phone that asks
     * nothing still hears every move. On the wall clock only: a test's own
     * clock moves its calls itself, through the routes.
     */
    private fun followCall(callId: Id) {
        if (clock !== Clock.System) return
        for (atMs in listOfNotNull(SAMPLE_RANG_AFTER_MS, answerAfterMs, RING_SECONDS * 1000 + 100)) {
            callTimers.launch {
                delay(atMs)
                lock.withLock { calls[callId]?.let(::advance) }
            }
        }
    }

    /** The call line in the chat, written once when a call ends. */
    private fun finish(call: Call): Call {
        val thread = threads[call.conversationId] ?: return call
        if (thread.messages.any { it.call?.callId == call.id }) return call
        val caller = if (call.role == CallRole.Caller) SampleData.ME else thread.conversation.peer.id
        val line = CallLine(call.id, call.kind, call.outcome ?: CallOutcome.Unknown, call.placedAt, call.durationSeconds ?: 0, caller)
        val message = Message(nextId(), call.conversationId, caller, kind = MessageKind.Call, call = line, at = call.endedAt ?: now())
        thread.messages += message
        thread.conversation = thread.conversation.copy(lastMessage = message)
        bumpConversations()
        channel.publish(RealtimeTypes.MESSAGE, message.id, Message.serializer(), message)
        return call
    }

    private fun liveCall(callId: Id): Call {
        val call = calls[callId]?.let(::advance) ?: fail(404, ProblemCodes.NOT_FOUND)
        return call
    }

    /** Calls are not part of the account's plan. */
    @Volatile var callsNeedPlan: Boolean = false

    /** What the panel has on of calls, once it changed it ([switchCalls]); the seeded switches until then. */
    @Volatile private var callSwitches: CallSwitches? = null

    /** The panel turns a kind of call on or off: the configuration's version moves, so the next read is a change. */
    suspend fun switchCalls(on: CallSwitches) = route("sample.calls") {
        callSwitches = on
        configVersion++
    }

    override suspend fun placeCall(conversationId: Id, kind: CallKind): Call = route("calls.place") {
        active(snoozedOk = true)
        if (callsNeedPlan) fail(403, ProblemCodes.CALLS_NOT_ALLOWED, "reason" to "plan")
        val thread = liveThread(conversationId)
        if (thread.conversation.state != ConversationState.Active) fail(404, ProblemCodes.NOT_FOUND)
        if (kind == CallKind.Unknown) fail(422, ProblemCodes.FIELD_INVALID)
        if (!thread.conversation.callsAllowed.both || !profile.settings.acceptCalls) fail(403, ProblemCodes.CALLS_NOT_ALLOWED, "reason" to "consent")
        calls.values.map(::advance)
        if (calls.values.any { it.state.isLive }) fail(409, ProblemCodes.CALLER_BUSY)
        val call = Call(
            id = nextId(), conversationId = conversationId, peerId = thread.conversation.peer.id, kind = kind, role = CallRole.Caller,
            state = CallState.Ringing, placedAt = now(), ringExpiresAt = now().plusSeconds(RING_SECONDS),
        )
        calls[call.id] = call
        publishCall(call)
        followCall(call.id)
        call
    }

    override suspend fun call(callId: Id): Call = route("calls.get") {
        user()
        liveCall(callId)
    }

    override suspend fun callRang(callId: Id) = route("calls.rang") {
        user()
        val call = liveCall(callId)
        if (call.role != CallRole.Callee || call.state != CallState.Ringing) fail(409, ProblemCodes.NOT_RINGING)
        calls[callId] = call.copy(rangAt = call.rangAt ?: now())
    }

    private fun token(call: Call) = CallToken(
        token = "sample.room.${call.id}",
        expiresAt = now().plusSeconds(600),
        wsUrl = "wss://rtc.example.com",
        turn = null,
        icePolicy = IcePolicy.All,
    )

    override suspend fun acceptCall(callId: Id): CallAcceptance = route("calls.accept") {
        user()
        val call = liveCall(callId)
        if (call.role != CallRole.Callee) fail(409, ProblemCodes.NOT_RINGING)
        if (call.state != CallState.Ringing) fail(409, if (call.answeredAt != null) ProblemCodes.ANSWERED_ELSEWHERE else ProblemCodes.NOT_RINGING)
        val next = call.copy(state = CallState.Connecting, answeredAt = now())
        calls[callId] = next
        publishCall(next)
        CallAcceptance(next, token(next))
    }

    private fun end(call: Call, outcome: CallOutcome, state: CallState, reason: String): Call {
        val answered = call.answeredAt
        val duration = if (answered != null) Duration.between(answered, now()).seconds.coerceAtLeast(0) else 0
        val next = call.copy(state = state, outcome = outcome, endedAt = now(), durationSeconds = duration, endReason = reason)
        calls[call.id] = next
        publishCall(next)
        return finish(next)
    }

    override suspend fun declineCall(callId: Id): Call = route("calls.decline") {
        user()
        val call = liveCall(callId)
        if (call.role != CallRole.Callee || call.state != CallState.Ringing) fail(409, ProblemCodes.NOT_RINGING)
        end(call, CallOutcome.Declined, CallState.Ended, "declined")
    }

    override suspend fun cancelCall(callId: Id): Call = route("calls.cancel") {
        user()
        val call = liveCall(callId)
        if (call.role != CallRole.Caller || call.state != CallState.Ringing) fail(409, ProblemCodes.NOT_RINGING)
        end(call, CallOutcome.Cancelled, CallState.Cancelled, "cancelled")
    }

    override suspend fun endCall(callId: Id): Call = route("calls.end") {
        user()
        val call = liveCall(callId)
        when {
            !call.state.isLive -> call
            call.state == CallState.Ringing && call.role == CallRole.Caller -> end(call, CallOutcome.Cancelled, CallState.Cancelled, "cancelled")
            call.state == CallState.Ringing -> end(call, CallOutcome.Declined, CallState.Ended, "declined")
            else -> end(call, CallOutcome.Completed, CallState.Ended, "hangup")
        }
    }

    override suspend fun callToken(callId: Id): CallToken = route("calls.token") {
        user()
        val call = liveCall(callId)
        if (call.state != CallState.Connecting && call.state != CallState.Active) fail(409, ProblemCodes.CALL_NOT_LIVE)
        token(call)
    }

    // MARK: - Safety

    override suspend fun report(request: ReportRequest): Id = route("reports") {
        user()
        if (SampleData.person(request.target) == null) fail(404, ProblemCodes.NOT_FOUND)
        if ((request.messageIds?.size ?: 0) > 20) fail(422, ProblemCodes.FIELD_INVALID)
        if (request.block) blockNow(request.target)
        // As the server: one open report per person reported; a second one about them is the same report.
        filedReports.firstOrNull { it.target == request.target && it.report.state == ReportState.Open }?.let { return@route it.report.id }
        val id = nextId()
        filedReports += FiledReport(request.target, MyReport(id, now(), request.context, request.reason, ReportState.Open))
        id
    }

    override suspend fun myReports(limit: Int): MyReports = route("me.reports") {
        user()
        if (limit !in 1..50) fail(422, ProblemCodes.FIELD_INVALID)
        MyReports(filedReports.map { it.report }.sortedByDescending { it.filedAt }.take(limit))
    }

    /**
     * The team decides [reportId] as the panel's close does: acted on
     * ([actioned]) or looked at with nothing to do. The reporter would hear
     * it by push (none here); the list shows it at once.
     */
    suspend fun decideReport(reportId: Id, actioned: Boolean) = route("sample.report") {
        val index = filedReports.indexOfFirst { it.report.id == reportId }
        if (index < 0) fail(404, ProblemCodes.NOT_FOUND)
        val filed = filedReports[index]
        if (filed.report.state != ReportState.Open) return@route
        filedReports[index] = filed.copy(report = filed.report.copy(state = if (actioned) ReportState.Actioned else ReportState.Reviewed, decidedAt = now()))
    }

    /** The reports this account filed, newest first, for tests and tours. */
    val filedReportIds: List<Id> get() = filedReports.sortedByDescending { it.report.filedAt }.map { it.report.id }

    private fun blockNow(target: PublicUid) {
        if (target in blocked) return
        blocked[target] = now()
        threads.values.filter { it.conversation.peer.id == target }.forEach {
            channel.publish(RealtimeTypes.CONVERSATION_END, nextId(), ConversationEndEvent.serializer(), ConversationEndEvent(it.conversation.id))
        }
        threads.entries.removeAll { it.value.conversation.peer.id == target }
        deckQueue.remove(target)
        bumpConversations()
    }

    override suspend fun block(target: PublicUid) = route("blocks.add") {
        user()
        if (SampleData.person(target) == null) fail(404, ProblemCodes.NOT_FOUND)
        blockNow(target)
    }

    override suspend fun blocks(): BlockList = route("blocks") {
        user()
        BlockList(blocked.mapNotNull { (id, at) -> SampleData.person(id)?.let { BlockedUser(summary(it), at) } })
    }

    override suspend fun unblock(target: PublicUid) = route("blocks.remove") {
        user()
        // The pair stays out of each other's deck: one match row per pair, for ever.
        blocked.remove(target)
        swiped += target
        Unit
    }

    override suspend fun moderation(): ModerationHistory = route("me.moderation") {
        user()
        val withAppeals = moderation.map { action -> appeals[action.id]?.let { action.copy(appeal = it) } ?: action }
        val live = withAppeals.filter(::standing)
        ModerationHistory(active = live, history = withAppeals - live.toSet())
    }

    override suspend fun appeal(actionId: Id, body: String): Appeal = route("appeals") {
        user()
        val action = moderation.firstOrNull { it.id == actionId } ?: fail(404, ProblemCodes.NOT_FOUND)
        // As the server: a lifted or ended action takes no appeal, and each action one appeal (a decided one ends it).
        if (action.revokedAt != null || (action.endsAt != null && action.endsAt <= now())) fail(422, ProblemCodes.NOT_APPEALABLE)
        val filed = appeals[actionId]
        if (filed?.status == AppealStatus.Open) fail(409, ProblemCodes.APPEAL_OPEN)
        if (filed != null) fail(422, ProblemCodes.NOT_APPEALABLE)
        if (body.isBlank()) fail(422, ProblemCodes.FIELD_INVALID)
        Appeal(nextId(), AppealStatus.Open).also { appeals[actionId] = it }
    }

    // MARK: - Store

    override suspend fun products(): StoreProducts = route("store.products") {
        val me = user()
        StoreProducts(StoreName.fromWire(store), "br" + me.id.take(11), SampleData.storePlans(language()), SampleData.subscriptions(store), SampleData.consumables)
    }

    /**
     * The sample store's verdict. Tokens the sample billing makes for its
     * scripted outcomes: `pending…` is held (202), `foreign…` belongs to
     * another account (409), `invalid…` is not confirmed by the store (422).
     * While [purchasesUnreachable], no purchase gets an answer (as with no network).
     */
    private fun grant(productId: String, purchaseToken: String, kind: PurchaseKind): PurchaseResult {
        purchases[purchaseToken]?.let { return it }
        if (purchaseToken.startsWith("pending")) return PurchaseResult(PurchaseRecord(state = PurchaseRecord.PENDING, productId = productId))
        if (purchasesUnreachable) throw ApiError.Network(java.io.IOException("sample: no answer"))
        if (purchaseToken.startsWith("foreign")) fail(409, ProblemCodes.PURCHASE_OTHER_ACCOUNT)
        if (purchaseToken.startsWith("invalid")) fail(422, ProblemCodes.PURCHASE_INVALID)
        // The sample store writes the base plan into its tokens (Play's own token does not carry it).
        val basePlan = purchaseToken.substringAfterLast(app.core.store.SampleBilling.BASE_PLAN_MARK, "").takeIf { it.isNotEmpty() }
        val subscription = SampleData.subscriptions(store).firstOrNull { it.productId == productId && (basePlan == null || it.basePlanId == basePlan) }
            ?: SampleData.subscriptions(store).firstOrNull { it.productId == productId || "${it.productId}:${it.basePlanId}" == productId }
        val consumable = SampleData.consumables.firstOrNull { it.productId == productId }
        val expires: Instant?
        when {
            kind == PurchaseKind.Subscription && subscription != null -> {
                expires = now().plus(
                    when (subscription.period) {
                        app.core.model.BillingPeriod.Week -> Duration.ofDays(7)
                        app.core.model.BillingPeriod.Month -> Duration.ofDays(30)
                        app.core.model.BillingPeriod.ThreeMonths -> Duration.ofDays(90)
                        app.core.model.BillingPeriod.SixMonths -> Duration.ofDays(180)
                        else -> Duration.ofDays(365)
                    },
                )
                val plan = SampleData.plan(subscription.plan)
                fun quota(n: Int?) = Quota(limit = n ?: 0)
                entitlements = entitlements.copy(
                    plan = subscription.plan,
                    planExpiresAt = expires,
                    autoRenew = true,
                    source = if (store == "play") EntitlementSource.Play else EntitlementSource.Bazaar,
                    // The server names the store's own page; the sample stays neutral.
                    manageUrl = "https://example.com/account/subscriptions",
                    productId = subscription.productId,
                    basePlanId = subscription.basePlanId,
                    features = plan?.flags?.let(::features) ?: plusFeatures(),
                    quotas = entitlements.quotas.copy(
                        likes = quota(plan?.quotas?.dailyLikes ?: -1),
                        superlikes = quota(plan?.quotas?.weeklySuperlikes),
                        boosts = quota(plan?.quotas?.monthlyBoosts),
                    ),
                )
            }
            kind == PurchaseKind.Consumable && consumable != null -> {
                expires = null
                val w = entitlements.wallet
                entitlements = entitlements.copy(
                    wallet = when (consumable.item) {
                        app.core.model.WalletItem.Superlike -> w.copy(superlike = w.superlike + consumable.quantity)
                        app.core.model.WalletItem.Boost -> w.copy(boost = w.boost + consumable.quantity)
                        app.core.model.WalletItem.Spotlight -> w.copy(spotlight = w.spotlight + consumable.quantity)
                        app.core.model.WalletItem.Dm -> w.copy(dm = w.dm + consumable.quantity)
                        app.core.model.WalletItem.Unknown -> w
                    },
                )
            }
            else -> fail(422, ProblemCodes.PURCHASE_INVALID)
        }
        bumpEntitlements()
        val state = if (kind == PurchaseKind.Subscription) "active" else "purchased"
        return PurchaseResult(PurchaseRecord(nextId(), state, productId, expires), currentEntitlements()).also { purchases[purchaseToken] = it }
    }

    /** How long the sample server takes to verify a purchase (screenshots of the "confirming" step). */
    @Volatile var purchaseDelayMs: Long = 0

    /** When the text message "arrives" by itself after a code was asked for (a test that types codes holds it back). */
    @Volatile var smsArrivesAfterMs: Long = SMS_ARRIVES_MS

    /** How long before a new code may be sent (screenshots of the code step once a new code is allowed). */
    @Volatile var otpResendAfterMs: Long = RESEND_AFTER_MS

    /** The unit `GET /v1/me` names, as the panel sets it per country (tests and tours switch it). */
    @Volatile var distanceUnit: DistanceUnit = DistanceUnit.Km

    /** No purchase gets an answer while set: the network lost between the store and the server. */
    @Volatile var purchasesUnreachable: Boolean = false

    override suspend fun verifyPlayPurchase(request: PlayPurchaseRequest): PurchaseResult = verifyDelay().let { route("store.play.purchase") {
        user()
        if (store != "play") fail(403, ProblemCodes.STORE_NOT_SUPPORTED)
        grant(request.productId, request.purchaseToken, request.kind)
    } }

    override suspend fun verifyBazaarPurchase(request: BazaarPurchaseRequest): PurchaseResult = verifyDelay().let { route("store.bazaar.purchase") {
        user()
        if (store != "bazaar") fail(403, ProblemCodes.STORE_NOT_SUPPORTED)
        if (request.signature.isBlank() || request.originalJson.isBlank()) fail(422, ProblemCodes.PURCHASE_INVALID)
        grant(request.productId, request.purchaseToken, request.kind)
    } }

    private suspend fun verifyDelay() {
        if (purchaseDelayMs > 0) kotlinx.coroutines.delay(purchaseDelayMs)
    }

    override suspend fun restorePurchases(purchases: List<RestorePurchase>): RestoreResult = route("store.restore") {
        user()
        if (purchases.size > HttpServerApi.MAX_RESTORE) fail(422, ProblemCodes.FIELD_INVALID)
        val results = purchases.map { p ->
            // As the server: `fresh` only when this call is the one that granted or credited the token.
            val known = this.purchases.containsKey(p.purchaseToken)
            val state = runCatching { grant(p.productId, p.purchaseToken, p.kind).purchase.state }.getOrElse { e ->
                when ((e as? ApiError)?.code) {
                    ProblemCodes.PURCHASE_OTHER_ACCOUNT -> "other_account"
                    null -> if (e is ApiError.Network) "unavailable" else "invalid"
                    else -> "invalid"
                }
            }
            RestoredPurchase(p.purchaseToken, state, fresh = !known && state in setOf("active", "purchased"))
        }
        RestoreResult(results, currentEntitlements())
    }

    override suspend fun entitlements(): Fetched<Entitlements> = route("me.entitlements") {
        val me = user()
        fetched("entitlements:${me.id}", entitlementsVersion, currentEntitlements())
    }

    override suspend fun boost(kind: BoostKind): BoostStarted = route("boosts") {
        active()
        // As the server: one at a time, and a request while one runs answers its end and spends nothing.
        entitlements.boostEndsAt?.takeIf { it.isAfter(now()) }?.let { return@route BoostStarted(it, entitlements.boostKind ?: BoostKind.Boost) }
        val boosts = entitlements.quotas.boosts
        when {
            kind == BoostKind.Unknown -> fail(422, ProblemCodes.FIELD_INVALID)
            kind == BoostKind.Boost && boosts != null && (boosts.unlimited || boosts.left > 0) ->
                entitlements = entitlements.copy(quotas = entitlements.quotas.copy(boosts = boosts.copy(used = boosts.used + 1)))
            kind == BoostKind.Boost && entitlements.wallet.boost > 0 ->
                entitlements = entitlements.copy(wallet = entitlements.wallet.copy(boost = entitlements.wallet.boost - 1))
            kind == BoostKind.Spotlight && entitlements.wallet.spotlight > 0 ->
                entitlements = entitlements.copy(wallet = entitlements.wallet.copy(spotlight = entitlements.wallet.spotlight - 1))
            else -> fail(429, ProblemCodes.QUOTA_EXCEEDED, "feature" to "boosts", "canBuy" to true)
        }
        val ends = now().plus(Duration.ofMinutes(30))
        entitlements = entitlements.copy(boostEndsAt = ends, boostKind = kind)
        bumpEntitlements()
        BoostStarted(ends, kind)
    }

    // MARK: - Realtime

    override suspend fun realtimeToken(): RealtimeToken = route("realtime.token") {
        val me = full()
        RealtimeToken("wss://rt.example.com/connection/websocket", "sample.rt.${nextId()}", now().plusSeconds(3600), "user:#${me.id}")
    }

    /** The in-memory Centrifugo (see [SampleRealtime]); the address is not dialled. */
    override suspend fun open(url: String): RealtimeSocket = realtime.open(url)

    // The other person in a sample conversation, for a chat that answers.

    override suspend fun peerDelivered(conversationId: Id, upTo: Id) = lock.withLock {
        val thread = threads[conversationId] ?: return@withLock
        val peer = thread.conversation.peer.id
        thread.conversation = thread.conversation.copy(peerDeliveredId = upTo)
        channel.publish(RealtimeTypes.RECEIPT, nextId(), ReceiptEvent.serializer(), ReceiptEvent(conversationId, peer, deliveredUpTo = upTo))
    }

    override suspend fun peerRead(conversationId: Id, upTo: Id) = lock.withLock {
        val thread = threads[conversationId] ?: return@withLock
        val peer = thread.conversation.peer.id
        // Read receipts reach this account only with the feature (as the server rules it).
        if (!currentEntitlements().features.readReceipts) return@withLock
        thread.conversation = thread.conversation.copy(peerReadId = upTo)
        channel.publish(RealtimeTypes.RECEIPT, nextId(), ReceiptEvent.serializer(), ReceiptEvent(conversationId, peer, readUpTo = upTo))
    }

    override suspend fun peerTyping(conversationId: Id) = lock.withLock {
        val thread = threads[conversationId] ?: return@withLock
        channel.publish(RealtimeTypes.TYPING, nextId(), TypingEvent.serializer(), TypingEvent(conversationId, thread.conversation.peer.id), ephemeral = true)
    }

    override suspend fun peerSays(conversationId: Id): Boolean = lock.withLock {
        val thread = threads[conversationId] ?: return@withLock false
        if (thread.conversation.state != ConversationState.Active) return@withLock false
        val peer = thread.conversation.peer.id
        val theirs = thread.messages.lastOrNull { it.senderId == peer }?.body.orEmpty()
        val replies = when {
            theirs.any { it in '\u0600'..'\u06FF' } -> listOf("چه جالب! 😊", "منم همین‌طور فکر می‌کنم", "آره، حتماً!")
            theirs.any { it in "ğüşıöçĞÜŞİÖÇ" } -> listOf("Harika! 😊", "Bence de", "Olur, neden olmasın!")
            else -> listOf("Ha, love that 😊", "Same here!", "Sounds good to me")
        }
        val message = Message(nextId(), conversationId, peer, kind = MessageKind.Text, body = replies[thread.messages.size % replies.size], at = now())
        thread.messages += message
        thread.conversation = thread.conversation.copy(lastMessage = message, unread = thread.conversation.unread + 1)
        bumpConversations()
        channel.publish(RealtimeTypes.MESSAGE, message.id, Message.serializer(), message)
        true
    }

    // MARK: - Deletion

    override suspend fun deletionPreflight(): DeletionPreflight = route("me.deletion.preflight") {
        user()
        val e = entitlements
        DeletionPreflight(
            subscription = if (PlanKey.isPaid(e.plan) && e.autoRenew == true && e.source != EntitlementSource.Grant) {
                StoreSubscriptionNotice(StoreName.fromWire(store), active = true, manageUrl = e.manageUrl)
            } else {
                null
            },
        )
    }

    override suspend fun deleteAccount(reason: String?): DeletionScheduled = route("me.deletion") {
        val me = user()
        val purgeAt = deletion?.purgeAt ?: now().plus(Duration.ofDays(30))
        deletion = PendingDeletion(purgeAt)
        session = me.copy(status = AccountStatus.Deleted)
        bumpMe()
        DeletionScheduled(purgeAt)
    }

    override suspend fun restoreAccount(): AuthUser = route("me.restore") {
        val me = user()
        if (me.status != AccountStatus.Deleted) fail(409, ProblemCodes.CONFLICT)
        deletion = null
        val restored = me.copy(status = AccountStatus.Active)
        session = restored
        bumpMe()
        restored
    }

    private val publicRequests = mutableMapOf<String, String>()

    override suspend fun publicDeletionStart(phone: String, locale: String): PublicDeletionChallenge = route("public.deletion.start") {
        if (!PHONE.matches(phone)) fail(400, ProblemCodes.PHONE_INVALID)
        // The same answer whether or not an account exists.
        val token = "dr_" + nextId()
        publicRequests[token] = phone
        PublicDeletionChallenge(token, SampleData.CODE.length)
    }

    override suspend fun publicDeletionConfirm(requestToken: String, code: String): DeletionScheduled = route("public.deletion.confirm") {
        publicRequests[requestToken] ?: fail(410, ProblemCodes.OTP_EXPIRED)
        if (code != SampleData.CODE) fail(400, ProblemCodes.OTP_INVALID, "attemptsLeft" to 4)
        publicRequests.remove(requestToken)
        DeletionScheduled(now().plus(Duration.ofDays(30)))
    }

    override suspend fun publicDeletionGoogle(idToken: String): DeletionScheduled = route("public.deletion.google") {
        if (idToken.isBlank()) fail(400, ProblemCodes.GOOGLE_TOKEN_INVALID)
        DeletionScheduled(now().plus(Duration.ofDays(30)))
    }

    // MARK: - Support, export, events

    /** As the server: suspended and banned accounts may write to support; a deleted one in its grace period may not. */
    private fun supportUser(): AuthUser {
        val me = user()
        if (me.status == AccountStatus.Deleted) fail(403, ProblemCodes.ACCOUNT_DELETED, "restorableUntil" to deletion?.purgeAt)
        return me
    }

    /** The page of [all] after [cursor] (an id of the list, as this sample writes its cursors). */
    private fun <T> pageAfter(all: List<T>, cursor: String?, size: Int, id: (T) -> String): Pair<List<T>, String?> {
        val from = if (cursor == null) 0 else all.indexOfFirst { id(it) == cursor }.takeIf { it >= 0 }?.plus(1) ?: fail(400, ProblemCodes.VALIDATION_FAILED)
        val page = all.drop(from).take(size)
        return page to page.lastOrNull()?.let(id)?.takeIf { from + page.size < all.size }
    }

    override suspend fun supportTickets(cursor: String?): SupportTickets = route("support.tickets") {
        supportUser()
        val (page, next) = pageAfter(tickets.values.map { it.ticket }.sortedByDescending { it.id.toLong() }, cursor, SUPPORT_PAGE) { it.id }
        SupportTickets(page, next)
    }

    override suspend fun openSupportTicket(category: String, body: String, subject: String?, clientId: String?): SupportTicket = route("support.open") {
        supportUser()
        clientId?.let(ticketByClientId::get)?.let { return@route tickets.getValue(it).ticket }
        val text = body.trim()
        val title = subject?.trim()?.takeIf { it.isNotEmpty() }
        if (category !in SUPPORT_CATEGORIES || text.isEmpty() || text.length > SUPPORT_BODY_MAX || (title?.length ?: 0) > SUPPORT_SUBJECT_MAX) {
            fail(400, ProblemCodes.VALIDATION_FAILED)
        }
        if (tickets.values.count { it.ticket.status != TicketStatus.Closed } >= SUPPORT_MAX_OPEN) {
            fail(422, ProblemCodes.LIMIT_REACHED, "limit" to SUPPORT_MAX_OPEN)
        }
        val id = nextId()
        val ticket = SupportTicket(id, category, title, TicketStatus.Open, createdAt = now(), updatedAt = now())
        tickets[id] = Ticket(ticket, mutableListOf(SupportMessage(nextId(), TicketAuthor.User, text, now())))
        clientId?.let { ticketByClientId[it] = id }
        answerLater(id)
        ticket
    }

    override suspend fun supportMessages(ticketId: Id, cursor: String?): SupportMessages = route("support.messages") {
        supportUser()
        val ticket = tickets[ticketId] ?: fail(404, ProblemCodes.NOT_FOUND)
        val (page, next) = pageAfter(ticket.messages.asReversed().toList(), cursor, SUPPORT_MESSAGES_PAGE) { it.id }
        // The first page marks the team's answers seen, and carries the request.
        if (cursor == null) ticket.ticket = ticket.ticket.copy(unread = 0)
        SupportMessages(page, next, ticket = ticket.ticket.takeIf { cursor == null })
    }

    override suspend fun sendSupportMessage(ticketId: Id, body: String, clientId: String?): SupportMessageBody = route("support.send") {
        supportUser()
        val ticket = tickets[ticketId] ?: fail(404, ProblemCodes.NOT_FOUND)
        clientId?.let { supportMessageByClientId[ticketId to it] }?.let { return@route SupportMessageBody(it, ticket.ticket) }
        val text = body.trim()
        if (text.isEmpty() || text.length > SUPPORT_BODY_MAX) fail(400, ProblemCodes.VALIDATION_FAILED)
        if (ticket.ticket.status == TicketStatus.Closed) fail(409, ProblemCodes.TICKET_CLOSED)
        val message = SupportMessage(nextId(), TicketAuthor.User, text, now())
        ticket.messages += message
        // An answered request is the team's turn again.
        ticket.ticket = ticket.ticket.copy(status = TicketStatus.Open, updatedAt = message.at)
        clientId?.let { supportMessageByClientId[ticketId to it] = message }
        answerLater(ticketId)
        SupportMessageBody(message, ticket.ticket)
    }

    override suspend fun requestExport(): ExportStarted = route("me.export") {
        user()
        val last = export
        if (last != null && nowMs() - last.requestedAt < EXPORT_EVERY_MS) {
            // The same request again (a lost answer, a second tap) is the same export.
            if (nowMs() - last.requestedAt < EXPORT_REPEAT_MS) return@route ExportStarted(last.id)
            fail(429, ProblemCodes.RATE_LIMITED, "retryAfterSeconds" to (EXPORT_EVERY_MS - (nowMs() - last.requestedAt)) / 1000)
        }
        val started = SampleExport(nextId(), nowMs())
        export = started
        followExport(started)
        ExportStarted(started.id)
    }

    override suspend fun exportStatus(): ExportStatus = route("me.export.status") {
        user()
        exportNow()
    }

    /** Where the export stands now; announces it (`account` with `export`) the first time it is seen ready. */
    private fun exportNow(): ExportStatus {
        val current = export ?: return ExportStatus(ExportState.None)
        val readyAt = current.requestedAt + EXPORT_BUILD_MS
        val expiresAt = readyAt + EXPORT_LINK_MS
        val now = nowMs()
        return when {
            now < readyAt -> ExportStatus(ExportState.Pending)
            now >= expiresAt -> ExportStatus(ExportState.None)
            else -> {
                val ready = ExportReady("https://cdn.example.com/exports/${current.id}.zip?exp=${expiresAt / 1000}&sig=c2FtcGxl", Instant.ofEpochMilli(expiresAt))
                val status = session?.status
                if (!current.announced && status != null) {
                    current.announced = true
                    channel.publish(RealtimeTypes.ACCOUNT, nextId(), AccountEvent.serializer(), AccountEvent(status, export = ready))
                }
                ExportStatus.of(ready)
            }
        }
    }

    /** On the wall clock only, as for calls: the archive is announced when it would be built. */
    private fun followExport(started: SampleExport) {
        if (clock !== Clock.System) return
        callTimers.launch {
            delay(EXPORT_BUILD_MS + 50)
            lock.withLock { if (export === started) exportNow() }
        }
    }

    override suspend fun sendEvents(events: List<AppEvent>) = route("events") {
        user()
        if (events.size > HttpServerApi.MAX_EVENTS) fail(422, ProblemCodes.FIELD_INVALID)
        eventsReceived += events.size
    }

    override suspend fun sendCrash(report: CrashReport) = route("events.crash") {
        if (!configNow(language()).crashReports.enabled) fail(403, ProblemCodes.CRASH_REPORTS_OFF)
        crashes.received += report
    }

    /** How many analytics events arrived, for tests. */
    val eventsCount: Int get() = eventsReceived

    // content

    // growth
    // The sample cannot check a proof's MAC: it records a well-formed one; anything else counts nothing (204 either way).
    override suspend fun campaignOpened(campaignId: Id, openSig: String) = route("campaigns.opened") {
        full()
        if (PushData.CAMPAIGN_OPEN_SIG.matches(openSig)) synchronized(_campaignOpens) { _campaignOpens += CampaignOpen(campaignId, openSig) }
    }

    // Referrals: this account's code, the people who joined with it, and the one code it may still claim.
    override suspend fun referral(): ReferralInfo = route("me.referral") {
        full()
        ReferralInfo(
            enabled = invitesOpen,
            code = SAMPLE_REFERRAL_CODE,
            link = "https://link.example.com/i/$SAMPLE_REFERRAL_CODE",
            invited = referralInvited,
            rewarded = referralRewarded,
            waiting = referralInvited - referralRewarded,
            rewards = ReferralRewards(ReferralReward(WalletItem.Boost, 1), ReferralReward(WalletItem.Boost, 1)),
            month = ReferralMonth(limit = 10, given = referralRewarded),
            claimUntil = if (invitesOpen && referralClaimed == null) java.time.Instant.ofEpochMilli(nowMs() + 7L * 86_400_000) else null,
        )
    }

    override suspend fun claimReferral(code: String) = route("me.referral.claim") {
        full()
        val normalized = ReferralCodes.normalize(code).takeIf { invitesOpen } ?: fail(404, "referral_code_unknown")
        if (normalized == SAMPLE_REFERRAL_CODE) fail(422, "referral_self")
        if (referralClaimed != null) fail(409, "referral_claimed")
        if (normalized !in SAMPLE_OTHER_CODES) fail(404, "referral_code_unknown")
        referralClaimed = normalized
    }

    @Volatile private var referralInvited = 2

    @Volatile private var referralRewarded = 1

    /** The code this account claimed; null while it may still claim one. */
    @Volatile var referralClaimed: String? = null
        private set

    // MARK: - Social mode
    // The sample people spread over a few real cells around Tehran; the second and fifth have waved at this account.

    @Volatile private var socialState = SocialProfile()

    private val _socialWavesSent = mutableListOf<PublicUid>()

    /** The waves this account sent, oldest first. */
    val socialWavesSent: List<PublicUid> get() = synchronized(_socialWavesSent) { _socialWavesSent.toList() }

    private val socialWavers = mutableSetOf<PublicUid>().apply { SampleData.people.getOrNull(1)?.let { add(it.id) }; SampleData.people.getOrNull(4)?.let { add(it.id) } }

    private fun socialMembers(): List<Pair<Int, ProfileCard>> =
        SampleData.people.withIndex().filter { (_, card) -> card.id !in blocked }.map { (index, card) -> index to card }

    private fun socialOn() {
        if (!socialState.on) fail(409, "social_off")
    }

    override suspend fun socialProfile(): SocialProfile = route("me.social") {
        full()
        socialState
    }

    override suspend fun updateSocialProfile(body: SocialProfileBody): SocialProfile = route("me.social.update") {
        full()
        val purposes = body.purposes.distinct()
        if (body.on && purposes.isEmpty()) fail(422, ProblemCodes.FIELD_INVALID, "field" to "purposes")
        if (purposes.size > SocialLimits.PURPOSES_MAX || purposes.any { it !in 1..6 }) fail(422, ProblemCodes.FIELD_INVALID, "field" to "purposes")
        val line = body.line?.trim()?.takeIf { it.isNotEmpty() }
        if ((line?.length ?: 0) > SocialLimits.LINE_MAX) fail(422, ProblemCodes.FIELD_INVALID, "field" to "line")
        socialState = SocialProfile(on = body.on, purposes = purposes, line = line, onMap = body.onMap)
        socialState
    }

    override suspend fun socialMap(west: Double, south: Double, east: Double, north: Double): SocialMap = route("social.map") {
        active()
        socialOn()
        if (west >= east || south >= north) fail(400, "bbox_invalid")
        val counts = socialMembers().groupingBy { (index, _) -> SampleSocial.cellOf(index).id }.eachCount()
        val cells = SampleSocial.cells
            .filter { it.lat in south..north && it.lng in west..east }
            .mapNotNull { cell -> counts[cell.id]?.let { cell.copy(count = it) } }
        SocialMap(res = 7, cells = cells, me = SampleSocial.me)
    }

    override suspend fun socialPeople(cell: String?, purpose: Int?, cursor: String?, limit: Int): SocialPeoplePage = route("social.people") {
        active()
        socialOn()
        if (cell != null && SampleSocial.cells.none { it.id == cell }) fail(422, ProblemCodes.FIELD_INVALID, "field" to "cell")
        val listed = socialMembers()
            .filter { (index, _) -> cell == null || SampleSocial.cellOf(index).id == cell }
            .filter { (index, _) -> purpose == null || purpose in SampleSocial.purposesOf(index) }
            .sortedBy { (_, card) -> if (cell == null) card.distance?.km ?: Int.MAX_VALUE else 0 }
        val start = cursor?.removePrefix("s")?.toIntOrNull() ?: 0
        val page = listed.drop(start).take(limit.coerceIn(1, 30))
        SocialPeoplePage(
            cards = page.map { (index, card) -> SampleSocial.card(card, index, language(), card.id in socialWavers) },
            nextCursor = (start + page.size).takeIf { it < listed.size }?.let { "s$it" },
        )
    }

    override suspend fun wave(to: PublicUid): SocialWaveResult = route("social.waves.send") {
        active()
        socialOn()
        val card = SampleData.people.firstOrNull { it.id == to && it.id !in blocked } ?: fail(404, ProblemCodes.NOT_FOUND)
        if (to in socialWavesSent) fail(409, "already_waved")
        synchronized(_socialWavesSent) { _socialWavesSent += to }
        if (!socialWavers.remove(to)) return@route SocialWaveResult()
        SocialWaveResult(SocialWaveChat(openSocialChat(card).id))
    }

    private fun openSocialChat(card: ProfileCard): Conversation {
        val id = nextId()
        val thread = Thread(
            Conversation(
                id = id,
                peer = ConversationPeer(card.id, card.name, card.photos.firstOrNull(), card.verified, activeRecently = card.activeRecently),
                state = ConversationState.Active,
                source = ConversationSource.Social,
                createdAt = now(),
            ),
            mutableListOf(),
        )
        threads[id] = thread
        bumpConversations()
        channel.publish(RealtimeTypes.CONVERSATION, id, ConversationEvent.serializer(), ConversationEvent(thread.conversation, ConversationChange.Matched))
        return thread.conversation
    }

    override suspend fun socialWaves(cursor: String?, limit: Int): SocialPeoplePage = route("social.waves") {
        active()
        val listed = socialMembers().filter { (_, card) -> card.id in socialWavers }
        val start = cursor?.removePrefix("w")?.toIntOrNull() ?: 0
        val page = listed.drop(start).take(limit.coerceIn(1, 50))
        SocialPeoplePage(
            cards = page.map { (index, card) -> SampleSocial.card(card, index, language(), wavedAtYou = true) },
            nextCursor = (start + page.size).takeIf { it < listed.size }?.let { "w$it" },
        )
    }

    override suspend fun hideWave(from: PublicUid) = route("social.waves.hide") {
        active()
        socialWavers.remove(from)
        Unit
    }

    // MARK: - Social plans
    // Four plans by sample people near this account (one of them full), and the ones this account posts; the first
    // ask to join this account's plan arrives as soon as it is posted.

    private class SamplePlan(
        val id: Id,
        val host: Int?,
        val purpose: Int,
        val title: String,
        val note: String?,
        val startsAt: Instant,
        val capacity: Int,
        var going: Int,
        var status: PlanStatus,
        val asks: LinkedHashMap<PublicUid, PlanRequest> = linkedMapOf(),
    )

    private val plans = mutableListOf<SamplePlan>()

    /** This account's asks to join others' plans, by plan. */
    private val myPlanAsks = mutableMapOf<Id, PlanRequestStatus>()

    private fun seedPlans() {
        if (plans.isNotEmpty()) return
        val zone = java.time.ZoneId.of("Asia/Tehran")
        val today = now().atZone(zone).toLocalDate()
        fun at(days: Long, hour: Int, minute: Int = 0) = today.plusDays(days).atTime(hour, minute).atZone(zone).toInstant()
        fun text(faText: String, en: String, tr: String) = when (language()) { "fa" -> faText; "tr" -> tr; else -> en }
        plans += SamplePlan(nextId(), 0, 1, text("جمعه کوه دربند", "Friday hike in Darband", "Cuma Darband yürüyüşü"),
            text("مسیر آسون، حدود سه ساعت. کفش خوب و آب بیارید.", "An easy trail, about three hours. Good shoes and water.", "Kolay bir parkur, yaklaşık üç saat. İyi ayakkabı ve su getirin."),
            at(2, 7), 4, 1, PlanStatus.Open)
        plans += SamplePlan(nextId(), 2, 5, text("قهوه و تمرین انگلیسی", "English–Persian coffee", "İngilizce–Farsça kahve"), null, at(1, 17, 30), 2, 2, PlanStatus.Full)
        plans += SamplePlan(nextId(), 3, 3, text("پیاده‌روی عصر توی پارک لاله", "Evening walk in Laleh Park", "Laleh Parkı’nda akşam yürüyüşü"),
            text("آروم قدم می‌زنیم و آخرش یه چای.", "A slow walk and a tea at the end.", "Yavaş bir yürüyüş ve sonunda bir çay."), at(3, 18), 5, 2, PlanStatus.Open)
        plans += SamplePlan(nextId(), 5, 4, text("صبحونه‌ی آخر هفته", "Weekend breakfast", "Hafta sonu kahvaltısı"), null, at(4, 10), 3, 0, PlanStatus.Open)
    }

    private fun ownSocialCard(): SocialCard = SocialCard(
        id = SampleData.ME,
        name = profile.name,
        age = profile.age,
        verified = profile.verified,
        photos = profile.photos.filter { it.status == PhotoStatus.Approved && it.url != null }.map { Photo(it.id, it.w, it.h, it.blurhash, it.url!!) }.take(3),
        city = profile.city,
        purposes = socialState.purposes,
        line = socialState.line,
    )

    private fun hostCard(index: Int): SocialCard? {
        val person = SampleData.people.getOrNull(index)?.takeIf { it.id !in blocked } ?: return null
        return SampleSocial.card(person, index, language(), wavedAtYou = false)
    }

    private fun planView(plan: SamplePlan): SocialPlan? {
        val mine = plan.host == null
        val host = if (mine) ownSocialCard() else hostCard(plan.host) ?: return null
        return SocialPlan(
            id = plan.id,
            host = host,
            purpose = plan.purpose,
            title = plan.title,
            note = plan.note,
            startsAt = plan.startsAt,
            city = host.city,
            distance = if (mine) null else host.distance,
            capacity = plan.capacity,
            going = plan.going,
            status = plan.status,
            mine = mine,
            myRequest = if (mine) null else myPlanAsks[plan.id]?.takeIf { it != PlanRequestStatus.Withdrawn },
            pending = if (mine) plan.asks.values.count { it.status == PlanRequestStatus.Pending } else null,
        )
    }

    override suspend fun socialPlans(purpose: Int?, cursor: String?, limit: Int): SocialPlansPage = route("social.plans") {
        active()
        socialOn()
        seedPlans()
        val listed = plans
            .filter { it.host != null && (it.status == PlanStatus.Open || it.status == PlanStatus.Full) && (purpose == null || it.purpose == purpose) }
            .sortedBy { it.startsAt }
            .mapNotNull(::planView)
        val start = cursor?.removePrefix("p")?.toIntOrNull() ?: 0
        val page = listed.drop(start).take(limit.coerceIn(1, 30))
        SocialPlansPage(page, nextCursor = (start + page.size).takeIf { it < listed.size }?.let { "p$it" })
    }

    override suspend fun myPlans(): MyPlans = route("social.plans.mine") {
        active()
        seedPlans()
        MyPlans(
            hosting = plans.filter { it.host == null && it.status != PlanStatus.Ended }.sortedBy { it.startsAt }.mapNotNull(::planView),
            joined = plans.filter { it.host != null && myPlanAsks[it.id].let { ask -> ask != null && ask != PlanRequestStatus.Withdrawn } }
                .sortedBy { it.startsAt }.mapNotNull(::planView),
        )
    }

    override suspend fun createPlan(body: NewPlanBody): SocialPlan = route("social.plans.create") {
        active()
        socialOn()
        seedPlans()
        val title = body.title.trim()
        if (title.isEmpty() || title.length > PlanLimits.TITLE_MAX || '\n' in title) fail(422, ProblemCodes.FIELD_INVALID, "field" to "title")
        if ((body.note?.length ?: 0) > PlanLimits.NOTE_MAX) fail(422, ProblemCodes.FIELD_INVALID, "field" to "note")
        if (body.capacity !in 1..PlanLimits.CAPACITY_MAX) fail(422, ProblemCodes.FIELD_INVALID, "field" to "capacity")
        val earliest = now().plusSeconds(PlanLimits.LEAD_MINUTES * 60 - 60)
        if (body.startsAt.isBefore(earliest) || body.startsAt.isAfter(now().plus(java.time.Duration.ofDays(PlanLimits.DAYS_AHEAD.toLong())))) {
            fail(422, ProblemCodes.FIELD_INVALID, "field" to "startsAt")
        }
        if (plans.count { it.host == null && it.status == PlanStatus.Open } >= MAX_OPEN_PLANS) fail(429, ProblemCodes.QUOTA_EXCEEDED, "feature" to "social_plans")
        val plan = SamplePlan(nextId(), null, body.purpose, title, body.note?.trim()?.takeIf { it.isNotEmpty() }, body.startsAt, body.capacity, 0, PlanStatus.Open)
        // Someone nearby asks to join at once, so the host has an ask to answer.
        SampleData.people.withIndex().firstOrNull { (_, card) -> card.id !in blocked }?.let { (index, card) ->
            plan.asks[card.id] = PlanRequest(
                user = SampleSocial.card(card, index, language(), wavedAtYou = false),
                message = when (language()) { "fa" -> "منم میام، اگه جا باشه."; "tr" -> "Yer varsa ben de gelirim."; else -> "I’d love to come if there’s room." },
                status = PlanRequestStatus.Pending,
                createdAt = now(),
            )
        }
        plans += plan
        planView(plan)!!
    }

    override suspend fun cancelPlan(id: Id) = route("social.plans.cancel") {
        active()
        val plan = plans.firstOrNull { it.id == id && it.host == null } ?: fail(404, ProblemCodes.NOT_FOUND)
        if (plan.status == PlanStatus.Open || plan.status == PlanStatus.Full) plan.status = PlanStatus.Cancelled
        Unit
    }

    override suspend fun requestPlan(id: Id, message: String?): PlanRequestResult = route("social.plans.request") {
        active()
        socialOn()
        val plan = plans.firstOrNull { it.id == id && it.host != null && hostCard(it.host) != null } ?: fail(404, ProblemCodes.NOT_FOUND)
        if (plan.status != PlanStatus.Open && plan.status != PlanStatus.Full) fail(404, ProblemCodes.NOT_FOUND)
        val ask = myPlanAsks[id]
        if (ask != null && ask != PlanRequestStatus.Withdrawn) fail(409, ProblemCodes.ALREADY_REQUESTED)
        if (plan.status == PlanStatus.Full) fail(409, ProblemCodes.PLAN_FULL)
        if ((message?.length ?: 0) > PlanLimits.MESSAGE_MAX) fail(422, ProblemCodes.FIELD_INVALID, "field" to "message")
        myPlanAsks[id] = PlanRequestStatus.Pending
        PlanRequestResult(PlanRequestStatus.Pending)
    }

    override suspend fun withdrawPlanRequest(id: Id) = route("social.plans.withdraw") {
        active()
        if (myPlanAsks[id] == PlanRequestStatus.Pending) myPlanAsks[id] = PlanRequestStatus.Withdrawn
        Unit
    }

    override suspend fun planRequests(id: Id): PlanRequests = route("social.plans.requests") {
        active()
        val plan = plans.firstOrNull { it.id == id && it.host == null } ?: fail(404, ProblemCodes.NOT_FOUND)
        PlanRequests(plan.asks.values.filter { it.user.id !in blocked }.sortedWith(compareBy<PlanRequest> { it.status != PlanRequestStatus.Pending }.thenByDescending { it.createdAt }))
    }

    override suspend fun decidePlanRequest(id: Id, user: PublicUid, accept: Boolean): SocialWaveResult = route("social.plans.decide") {
        active()
        val plan = plans.firstOrNull { it.id == id && it.host == null } ?: fail(404, ProblemCodes.NOT_FOUND)
        val ask = plan.asks[user] ?: fail(404, ProblemCodes.NOT_FOUND)
        if (ask.status != PlanRequestStatus.Pending) return@route SocialWaveResult()
        if (!accept) {
            plan.asks[user] = ask.copy(status = PlanRequestStatus.Declined)
            return@route SocialWaveResult()
        }
        if (plan.going >= plan.capacity) fail(409, ProblemCodes.PLAN_FULL)
        plan.asks[user] = ask.copy(status = PlanRequestStatus.Accepted)
        plan.going++
        if (plan.going >= plan.capacity) plan.status = PlanStatus.Full
        val card = SampleData.people.first { it.id == user }
        val existing = threads.values.firstOrNull { it.conversation.peer.id == user && it.conversation.state == ConversationState.Active }
        SocialWaveResult(SocialWaveChat((existing?.conversation ?: openSocialChat(card)).id))
    }

    /** The plans this account asked to join and what it asked, for tests. */
    val planAsks: Map<Id, PlanRequestStatus> get() = myPlanAsks.toMap()

    /** Every GIF that served: the sample's own list, filtered by its words; `unavailable` answers as a provider that is down. */
    override suspend fun gifs(query: String?, cursor: String?, limit: Int): GifPage = route("gifs") {
        full()
        val q = query?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }
        if (q == SampleGifs.DOWN_QUERY) fail(503, SampleGifs.GIF_UNAVAILABLE)
        if ((q?.length ?: 0) > GifLimits.QUERY_MAX || limit !in 1..30) fail(400, ProblemCodes.VALIDATION_FAILED)
        gifQueries += q.orEmpty()
        val found = SampleGifs.search(q)
        val from = cursor?.removePrefix("g")?.toIntOrNull() ?: 0
        val page = found.drop(from).take(limit)
        GifPage(items = page, nextCursor = (from + page.size).takeIf { it < found.size }?.let { "g$it" })
    }

    /** The queries the GIF search was asked, in order (trending as ""). */
    val gifQueries: MutableList<String> = java.util.Collections.synchronizedList(mutableListOf())

    // Counted only for an id the configuration carries, as the server does (204 either way).
    override suspend fun announcementEvent(id: Long, event: String) = route("announcements.events") {
        full()
        if (event !in ANNOUNCEMENT_EVENTS) fail(422, ProblemCodes.FIELD_INVALID)
        if (announcements.any { it.id == id }) synchronized(_announcementEvents) { _announcementEvents += id to event }
    }

    private val _announcementEvents = mutableListOf<Pair<Long, String>>()

    /** The counted announcement events, oldest first. */
    val announcementEvents: List<Pair<Long, String>> get() = synchronized(_announcementEvents) { _announcementEvents.toList() }

    /** One open report as the sample received it. */
    data class CampaignOpen(val campaignId: Id, val openSig: String)

    private val _campaignOpens = mutableListOf<CampaignOpen>()

    /** The campaign opens reported, in order, for tests. */
    val campaignOpens: List<CampaignOpen> get() = synchronized(_campaignOpens) { _campaignOpens.toList() }

    /** The marketing consent's version while accepted, for tests. */
    val marketingConsent: Int? get() = consents[ConsentKind.MarketingPush]

    // app
    override suspend fun resubmitReview(): ProfileReview = route("me.review.resubmit") {
        val me = full()
        if (me.status != AccountStatus.PendingReview || (review.state != ReviewState.NeedsChanges && review.state != ReviewState.Waiting)) {
            fail(409, ProblemCodes.CONFLICT)
        }
        if (review.state == ReviewState.NeedsChanges) {
            review = ProfileReview(ReviewState.Waiting)
            bumpMe()
        }
        review
    }

    /**
     * The team decides on the profile waiting for review: changes asked for
     * or not accepted ([state], with the [message] the person reads), as the
     * panel's queue does; the account's channel hears it (`profile`).
     */
    suspend fun decideReview(state: ReviewState, message: String) = route("sample.review") {
        val me = user()
        check(me.status == AccountStatus.PendingReview) { "the account is not waiting for a review" }
        require(state == ReviewState.NeedsChanges || state == ReviewState.Rejected) { "approve with approveReview" }
        review = ProfileReview(state, message, now())
        reviewSince = null
        bumpMe()
        channel.publish(RealtimeTypes.PROFILE, nextId(), ProfileEvent.serializer(), ProfileEvent(review = review))
    }

    /**
     * The team declines the profile's texts with [reason] (the bio and job, and the text answer at
     * [prompt] when given) and, with [renameTo], replaces the name; the account's channel hears `profile`.
     */
    suspend fun declineTexts(reason: String, prompt: Int? = null, renameTo: String? = null) = route("sample.moderation") {
        user()
        profile = profile.copy(
            v = profile.v + 1,
            textState = TextState.Rejected,
            textRejectReason = reason,
            name = renameTo ?: profile.name,
            nameRejectReason = if (renameTo != null) reason else profile.nameRejectReason,
            prompts = profile.prompts.map { if (it.position == prompt && !it.answer.isNullOrBlank()) it.copy(status = TextState.Rejected, rejectReason = reason) else it },
        )
        bumpMe()
        val prompts = prompt?.let { listOf(PromptModeration(it, TextState.Rejected, reason)) }
        val event = ProfileEvent(textState = TextState.Rejected, textRejectReason = reason, name = renameTo, nameRejectReason = renameTo?.let { reason }, prompts = prompts)
        channel.publish(RealtimeTypes.PROFILE, nextId(), ProfileEvent.serializer(), event)
    }

    /** The team warns the account with [reason]: it joins the history, and the account's channel hears `account` with it. */
    suspend fun warn(reason: String = "Please keep messages respectful.") = route("sample.warn") {
        val me = user()
        val action = ModerationAction(nextId(), ModerationKind.Warning, reason, startsAt = now())
        moderation += action
        channel.publish(RealtimeTypes.ACCOUNT, nextId(), AccountEvent.serializer(), AccountEvent(me.status, moderation = action))
        action
    }

    /** The team approves the profile: the account is shown, and its channel hears `account`. */
    suspend fun approveReview() = route("sample.review") {
        val me = user()
        check(me.status == AccountStatus.PendingReview) { "the account is not waiting for a review" }
        session = me.copy(status = AccountStatus.Active)
        reviewSince = null
        bumpMe()
        channel.publish(RealtimeTypes.ACCOUNT, nextId(), AccountEvent.serializer(), AccountEvent(AccountStatus.Active))
    }

    /** Sign-up closes in [country] (ISO code), as the panel's countries setting. */
    suspend fun closeSignUp(country: String) = route("sample.countries") {
        closedCountries += country
    }

    // support
    override suspend fun closeSupportTicket(ticketId: Id): SupportTicket = route("support.close") {
        supportUser()
        val ticket = tickets[ticketId] ?: fail(404, ProblemCodes.NOT_FOUND)
        if (ticket.ticket.status != TicketStatus.Closed) ticket.ticket = ticket.ticket.copy(status = TicketStatus.Closed, closedAt = now())
        ticket.ticket
    }

    /**
     * The team answers [ticketId] as the panel's reply does: the request
     * waits for the person, its answer unseen, and the account's channel
     * hears `support` (a push in the real app; none here).
     */
    suspend fun supportTeamReply(ticketId: Id, body: String = sampleSupportReply()) = route("sample.support") {
        teamReply(ticketId, body)
    }

    /** The team closes [ticketId] (the panel's close, or the sweep's for a quiet one): the channel hears `support`. */
    suspend fun supportTeamClose(ticketId: Id) = route("sample.support") {
        val ticket = tickets[ticketId] ?: return@route
        if (ticket.ticket.status == TicketStatus.Closed) return@route
        ticket.ticket = ticket.ticket.copy(status = TicketStatus.Closed, closedAt = now())
        // A close, not an answer: open screens read it again, no dot.
        channel.publish(RealtimeTypes.SUPPORT, nextId(), SupportEvent.serializer(), SupportEvent(ticketId, now(), reply = false))
    }

    /** The account's requests, newest filed first, for tests and tours. */
    val supportRequests: List<SupportTicket> get() = tickets.values.map { it.ticket }.sortedByDescending { it.id.toLong() }

    private fun teamReply(ticketId: Id, body: String) {
        val ticket = tickets[ticketId] ?: return
        if (ticket.ticket.status == TicketStatus.Closed) return
        val message = SupportMessage(nextId(), TicketAuthor.Staff, body, now())
        ticket.messages += message
        ticket.ticket = ticket.ticket.copy(status = TicketStatus.Answered, updatedAt = message.at, unread = 1)
        channel.publish(RealtimeTypes.SUPPORT, nextId(), SupportEvent.serializer(), SupportEvent(ticketId, message.at, reply = true))
    }

    /** On the wall clock only, as for calls: the sample team answers a couple of seconds after the person writes. */
    private fun answerLater(ticketId: Id) {
        if (clock !== Clock.System || !supportAnswers) return
        callTimers.launch {
            delay(SUPPORT_ANSWER_MS)
            lock.withLock { teamReply(ticketId, sampleSupportReply()) }
        }
    }

    /** Whether the sample team answers by itself (tests and tours that answer by hand turn it off). */
    @Volatile var supportAnswers: Boolean = true

    private fun sampleSupportReply(): String = when (language()) {
        "fa" -> "ممنون که نوشتی. بررسی کردیم و درست شد. اگه هنوز مشکلی هست، همین‌جا بنویس."
        "tr" -> "Yazdığın için teşekkürler. Kontrol ettik, düzeldi. Hâlâ bir sorun varsa buraya yaz."
        else -> "Thanks for writing. We checked and it’s fixed now. If anything is still wrong, write here."
    }

    private fun refused(text: String): Boolean = REFUSED.any { text.contains(it, ignoreCase = true) }

    companion object {
        /** Message and other ids count up from here, like the server's time-based ids. */
        private const val ID_BASE = 1_287_390_234_923_417_600L

        /** Voice messages, as the server holds them. */
        private val VOICE_MIMES = setOf("audio/mp4", "audio/ogg")

        /** Chat photos, as the server takes them (it keeps a WebP; here the bytes stay as sent). */
        private val PHOTO_MIMES = setOf("image/jpeg", "image/webp")
        private const val PHOTO_MIN_BYTES = 128L
        private const val PHOTO_MAX_BYTES = 4_000_000L

        private val ANNOUNCEMENT_EVENTS = setOf("shown", "tapped", "dismissed")

        /** Open plans one account may host at once (the server's `social.plans.maxOpen`). */
        private const val MAX_OPEN_PLANS = 3

        /** This account's invite code, and the codes of other people the sample knows. */
        const val SAMPLE_REFERRAL_CODE = "K7M2Q9TX"
        val SAMPLE_OTHER_CODES = setOf("H4WJ8NRB", "P3VZ6CEA")

        /** A sent photo's width and height, read from its bytes; null when they are not a picture. */
        internal fun pictureSize(bytes: ByteArray): Pair<Int, Int>? {
            val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
            android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            return if (bounds.outWidth > 0 && bounds.outHeight > 0) bounds.outWidth to bounds.outHeight else null
        }
        private const val VOICE_MIN_BYTES = 64L
        private const val VOICE_MAX_BYTES = 2_500_000L
        private const val VOICE_MIN_MS = 500L
        private const val VOICE_MAX_MS = 120_000L
        private const val RECORDINGS = "https://media.example.com/v/"
        /** How long a view-once photo's link lasts from its first opening. */
        private const val VIEW_ONCE_LINK_SECONDS = 60L

        /** Voice answers, as the server holds them, and the seeded cards' (a tone when played). */
        private const val PROMPT_MAX_BYTES = 640_000L
        private const val PROMPT_MIN_MS = 1_000L
        private const val PROMPT_MAX_MS = 30_000L
        private const val ANSWERS = "https://media.example.com/a/"
        private const val SEEDED_ANSWER_MS = 4_000L
        private const val TONE_RATE = 8_000

        /** A seeded voice message's sound: a soft tone that rises and falls each second, as long as the message (8 kHz, 8-bit WAV). */
        internal fun tone(durationMs: Long): ByteArray {
            val samples = (TONE_RATE * durationMs / 1_000).toInt().coerceAtLeast(1)
            val out = java.io.ByteArrayOutputStream(44 + samples)
            fun int(v: Int) = out.write(byteArrayOf(v.toByte(), (v shr 8).toByte(), (v shr 16).toByte(), (v shr 24).toByte()))
            fun short(v: Int) = out.write(byteArrayOf(v.toByte(), (v shr 8).toByte()))
            out.write("RIFF".toByteArray()); int(36 + samples); out.write("WAVE".toByteArray())
            out.write("fmt ".toByteArray()); int(16); short(1); short(1); int(TONE_RATE); int(TONE_RATE); short(1); short(8)
            out.write("data".toByteArray()); int(samples)
            for (i in 0 until samples) {
                val t = i.toDouble() / TONE_RATE
                val envelope = kotlin.math.sin(Math.PI * (t % 1.0))
                out.write((128 + 40 * envelope * kotlin.math.sin(2 * Math.PI * 220 * t)).toInt().coerceIn(0, 255))
            }
            return out.toByteArray()
        }

        /** The public id a new sample account gets. */
        const val NEW_ACCOUNT = "nnewacct2zzzz"

        const val RING_SECONDS = 45L
        const val CONFIRM_TOKEN = "cf_sample"

        /** The template choices the sample server takes. */
        private val TEMPLATE_CHOICES = setOf("default", "neon", "white", "system")
        private val ACTIVE_WITHIN = setOf(0, 1, 3, 7)

        private const val OTP_TTL_MS = 300_000L
        private const val RESEND_AFTER_MS = 60_000L
        private const val OTP_ATTEMPTS = 5
        private const val LOCATION_EVERY_MS = 60_000L
        private const val DAY_MS = 86_400_000L
        /** How many of the sample viewed the profile. */
        private const val SAMPLE_VIEWERS = 4
        private const val MANUAL_CITY_EVERY_MS = 7 * DAY_MS
        private const val SUPPORT_PAGE = 20
        private const val SUPPORT_MESSAGES_PAGE = 50
        private const val SUPPORT_MAX_OPEN = 3
        private const val SUPPORT_BODY_MAX = 4_000
        private const val SUPPORT_SUBJECT_MAX = 120
        private const val SUPPORT_ANSWER_MS = 2_000L
        private val SUPPORT_CATEGORIES = setOf("account", "billing", "safety", "bug", "privacy", "feedback", "other")
        private const val EXPORT_EVERY_MS = 7L * 24 * 3600 * 1000
        private const val EXPORT_REPEAT_MS = 2 * 60_000L
        private const val EXPORT_BUILD_MS = 8_000L
        private const val EXPORT_LINK_MS = 24L * 3600 * 1000
        private const val PROCESSING_MS = 5_000L
        private const val VIDEO_GRACE_MS = 500L
        private const val VIDEO_W = 720
        private const val VIDEO_H = 1280
        private const val VIDEO_BLURHASH = "LEHV6nWB2yk8pyo0adR*.7kCMdnj"
        private const val REJECT_VIDEO_EVERY = 3
        private const val VIDEO_REJECT_REASON = "The video shows someone other than you."
        private const val MAX_PHOTO_BYTES = 15L * 1024 * 1024
        private const val LIMITS_PHOTOS = 9
        private const val TEHRAN = 112931
        private const val LIMITS_PHOTOS_MIN = 2
        private const val REJECT_EVERY = 4
        private const val SHEET_MS = 600L
        private const val SMS_ARRIVES_MS = 2_500L
        private const val UPLOAD_TTL_MS = 3_600_000L
        private const val UPLOAD_STEPS = 5
        private const val UPLOAD_STEP_MS = 120L
        private const val REVIEW_MS = 15_000L
        private const val REJECT_REASON = "The face isn't clearly visible in this photo."

        /** A Google ID token starting with this signs up a new account (any other signs in the sample one). */
        const val NEW_GOOGLE_TOKEN = "sample-new"

        private val LEGAL = listOf(ConsentKind.Terms, ConsentKind.Privacy, ConsentKind.Guidelines)
        private const val LIMITS_ABOUT = 500
        private const val LIMITS_COMMENT = 300
        private const val LIMITS_MESSAGE = 2000

        private val PHONE = Regex("^\\+[1-9][0-9]{7,14}$")

        /** Words the sample refuses outright, standing in for the panel's banned terms. */
        private val REFUSED = listOf("refusedword")

        /** Words that ask "are you sure?" first (the server's severity-1 terms). */
        private val CAUTION = listOf("money transfer", "send money")
    }
}

/** When the sample's other phone says it rings, after a call is placed. */
private const val SAMPLE_RANG_AFTER_MS = 600L
