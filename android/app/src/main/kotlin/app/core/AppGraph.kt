package app.core

import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.SharingStarted
import app.core.feature.card.UnitChoice
import app.core.feature.safety.SafetyCheckIns
import app.core.feature.safety.WorkCheckInScheduler
import android.app.Application
import android.content.Context
import android.util.Log
import androidx.compose.runtime.staticCompositionLocalOf
import app.core.brand.AppBrand
import app.core.cache.CacheDatabaseHolder
import app.core.cache.ChatMapping
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.announce.AnnouncementMarks
import app.core.feature.announce.Announcements
import app.core.feature.auth.AuthGate
import app.core.feature.call.CallGraph
import app.core.feature.hide.HiddenNotes
import app.core.feature.hide.HiddenPeople
import app.core.feature.hints.Beginnings
import app.core.feature.hints.OpeningQuestions
import app.core.feature.hints.QuietMatches
import app.core.feature.poem.DailyPoem
import app.core.feature.poem.PoemBook
import app.core.feature.referral.Referrals
import app.core.feature.legal.LegalAcceptance
import app.core.feature.likes.LikesFeed
import app.core.feature.onboarding.CoarseLocation
import app.core.feature.onboarding.SignUpDrafts
import app.core.feature.settings.OffersConsent
import app.core.i18n.AppLocales
import app.core.media.SharedPictures
import app.core.media.BlobTransport
import app.core.media.ChatPhotoPrep
import app.core.media.HttpBlobTransport
import app.core.media.ImageLoading
import app.core.media.LocalPhotoCache
import app.core.media.PhotoUploader
import app.core.media.MediaVoiceEngine
import app.core.media.PhotoPrep
import app.core.media.ProfileVideoPlayers
import app.core.media.ProfileVideoUploader
import app.core.media.ProfileVoice
import app.core.media.TransformerClips
import app.core.media.ProfileVoiceUploads
import app.core.media.VoicePromptUploads
import app.core.media.VoiceRecorder
import app.core.net.Arranged
import app.core.net.AndroidDeviceIdentity
import app.core.net.ApiClient
import app.core.net.Backend
import app.core.net.ConfigRepository
import app.core.net.HttpServerApi
import app.core.net.Lines
import app.core.net.ResponseCache
import app.core.net.RoomResponseCache
import app.core.net.ServerApi
import app.core.net.SettingsTap
import app.core.net.internetAvailability
import app.core.net.origins.FileOriginsStore
import app.core.net.origins.KtorOriginsTransport
import app.core.net.origins.OriginsRepository
import app.core.net.origins.OriginsTrust
import app.core.storage.Preferences
import app.core.storage.SecureStore
import app.core.storage.SessionStore
import app.core.billing.KnownPurchases
import app.core.billing.PurchaseOutbox
import app.core.billing.PurchaseSyncWorker
import app.core.billing.Purchases
import app.core.billing.ServerStoreApi
import app.core.feature.paywall.PaywallController
import app.core.model.Controls
import app.core.model.DistanceUnit
import app.core.model.SettingsPatch
import app.core.model.SwipeOutcome
import app.core.template.TemplateController
import app.core.template.TemplateStore
import app.core.store.AgeSignalsCheck
import app.core.store.RatingPacing
import app.core.store.StoreBilling
import app.core.store.StoreModule
import app.core.store.StoreServices
import app.core.store.UpdatePacing
import app.core.places.HomeFollows
import app.core.push.CampaignOpens
import app.core.push.PushGraph
import app.core.push.SupportPushHandler
import app.core.realtime.KtorRealtimeTransport
import app.core.realtime.RealtimeCoordinator
import app.core.realtime.RealtimeTransport
import app.core.sync.CachedDeckSnapshotStore
import app.core.sync.ChatGraph
import app.core.sync.SupportInbox
import app.core.sync.DeckRepository
import app.core.sync.EntitlementRepository
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import app.core.feature.profile.OwnPhotos
import app.core.feature.profile.ProfileVideoWork
import app.core.feature.verify.FaceClips
import app.core.feature.verify.FaceMarks
import app.core.feature.verify.FaceSender
import app.core.feature.verify.OwnFaceCheck
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filterNot
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Everything the app holds once, for the life of the process (plain
 * constructor injection, no DI framework).
 *
 * The parts that cost something to build (the database, the HTTP client, the
 * store connection) are lazy, so a cold start pays only for what its first
 * screen asks for, and a process started for a background job pays for none.
 * Screens reach it through [LocalAppGraph].
 */
class AppGraph(private val app: Application) {

    val diag: Diag = Diag.Android
    val clock: Clock = Clock.System

    /** A failure nobody caught in one background job is logged and ends that job, never the process. */
    val appScope = CoroutineScope(
        SupervisorJob() + Dispatchers.Main.immediate +
            CoroutineExceptionHandler { _, e -> diag.warn("App", "background job failed: ${e.javaClass.simpleName}") },
    )

    val secureStore = SecureStore(app, diag)
    val session = SessionStore(secureStore, clock, diag)
    val preferences = Preferences(secureStore)

    /** The poems the app carries, and the one of today. */
    val poems by lazy { PoemBook(app) }
    val dailyPoem by lazy { DailyPoem(poems, preferences) }

    /** The cache database, opened on first use, rebuilt if damaged. */
    val cacheDatabase = CacheDatabaseHolder(app, diag = diag)

    val responseCache: ResponseCache = RoomResponseCache(cacheDatabase, diag)

    private fun language(): String = AppLocales.current(app).tag

    /** The connections the app holds open. */
    private val lines = Lines(inFront = ::inFront)

    /**
     * The signed origins list (net/origins): where the API, realtime and the
     * website are now, cached, verified against the build's keys, followed
     * as the admin panel changes it.
     */
    val origins: OriginsRepository by lazy {
        OriginsRepository(
            trust = OriginsTrust.fromBuild(),
            compiledApi = AppBrand.apiBaseUrl,
            compiledBootstrap = OriginsTrust.buildBootstrap(),
            // A fixed neutral name, never the brand's.
            store = FileOriginsStore(java.io.File(app.noBackupFilesDir, "origins.json")),
            transport = KtorOriginsTransport(lines.other()),
            clock = clock,
            diag = diag,
        )
    }

    /**
     * What keeps the way to the server open: the origins checks, now (the cold
     * start, alongside the config), on every new config `v` and every six hours
     * in front; and the lines that are no good any more, closed when the phone
     * changes its network and when the app leaves the screen.
     */
    fun startNetwork() {
        if (Backend.isSample(app)) return
        val state = ProcessLifecycleOwner.get().lifecycle.currentStateFlow
        origins.start(
            scope = appScope,
            foreground = state.map { it.isAtLeast(Lifecycle.State.STARTED) },
            configVersions = config.config.map { it?.v },
        )
        appScope.launch {
            // The first value is the state at registration, not news.
            app.internetAvailability().drop(1).collect { lines.renew() }
        }
        appScope.launch { state.map { inFront() }.distinctUntilChanged().filterNot { it }.collect { lines.renew() } }
    }

    private fun inFront(): Boolean = ProcessLifecycleOwner.get().lifecycle.currentStateFlow.value.isAtLeast(Lifecycle.State.STARTED)

    private val http: ApiClient by lazy {
        ApiClient(
            baseUrl = AppBrand.apiBaseUrl,
            tokens = session,
            cache = responseCache,
            engine = lines.api(),
            clientHeader = ApiClient.clientHeader(AppBrand.store.id, BuildConfig.VERSION_CODE),
            language = ::language,
            diag = diag,
            debugLog = if (BuildConfig.DEBUG) { message -> Log.d("App.Http", message) } else null,
            clock = clock,
            hosts = origins.apiHosts,
        )
    }

    /**
     * The server, or in a debug build started with the sample switch, the
     * in-memory sample backend ([Backend] decides; release builds cannot).
     */
    val api: ServerApi by lazy {
        Backend.create(app, clock, settingsTap = accountTap, language = ::language) {
            HttpServerApi(
                client = http,
                session = session,
                device = AndroidDeviceIdentity(app, preferences),
                store = AppBrand.store.id,
                clock = clock,
                settingsTap = accountTap,
            )
        }
    }

    private val unit = MutableStateFlow(DistanceUnit.Km)
    private val _unitChoice = MutableStateFlow(UnitChoice.Auto)

    /** The person's units choice on this phone (Settings → «واحدها»); automatic until one is made. */
    val unitChoice: StateFlow<UnitChoice> = _unitChoice.asStateFlow()

    /**
     * The unit distances (and heights) are shown in: the person's choice, or
     * with «خودکار» the account's (`GET /v1/me`), kilometres until the first answer.
     */
    val distanceUnit: StateFlow<DistanceUnit> = combine(unit, _unitChoice) { account, choice -> choice.resolve(account) }
        .stateIn(appScope, SharingStarted.Eagerly, DistanceUnit.Km)

    init {
        ImageLoading.hosts = { origins.apiHosts }
        ImageLoading.client = { lines.pictures() }
        appScope.launch { _unitChoice.value = UnitChoice.of(preferences.units()) }
    }

    /** Keeps [choice] on this phone and shows every distance and height in it at once. */
    fun chooseUnits(choice: UnitChoice) {
        _unitChoice.value = choice
        appScope.launch { preferences.setUnits(choice.key) }
    }

    /** The template hears the settings; the unit comes along from the same answers. */
    private val accountTap: SettingsTap by lazy {
        object : SettingsTap by templates {
            override fun distanceUnit(unit: DistanceUnit) {
                this@AppGraph.unit.value = unit
            }
        }
    }

    /**
     * The visual template: the person's choice, the admin's `config.ui`,
     * kept in step with the account's settings (template/). The theme reads
     * the same store, so the first frame is drawn before any of this runs.
     */
    val templates: TemplateController by lazy {
        TemplateController(
            store = TemplateStore.get(app),
            send = { choice -> api.updateSettings(SettingsPatch(template = choice)) },
            signedIn = { api.sessionUser() != null },
            scope = appScope,
            diag = diag,
        )
    }

    val config: ConfigRepository by lazy { ConfigRepository(api, appScope, diag, clock, { Arranged.read(app) }, ::language) }

    /** What the people somebody is about to write to ask of whoever writes to them, while the app runs. */
    val openingQuestions by lazy {
        OpeningQuestions(ask = { api.openerOf(it)?.text }, config.config, turnedOff = { config.refresh() })
    }

    /** Matches nobody has written in yet, and the first words each was offered. */
    val quietMatches by lazy { QuietMatches(secureStore) }
    val beginnings by lazy { Beginnings(openingQuestions, quietMatches, { config.config.value?.controls ?: Controls.Own }, clock) }

    /** The store this build was made for: Cafe Bazaar or Google Play, from the flavor's `StoreModule`. */
    val store: StoreServices by lazy { StoreModule.create(app, diag) }

    /** Where the app's root is: signed out, signing up, restricted, in (feature/auth). */
    val auth: AuthGate by lazy {
        AuthGate(api, store.externalSignIn, store.smsCodes, appScope, diag, ready = config::awaitFirst).also { gate ->
            // Another account's plan, quotas and purchase in progress are never shown to the next one.
            gate.onSignOut(after = {
                templates.onSignedOut()
                entitlements.clear()
                if (purchasesHolder.isInitialized()) purchases.clear()
                if (ownPhotosHolder.isInitialized()) ownPhotos.reset()
                if (profileVideoHolder.isInitialized()) profileVideo.reset()
                faceClips.forget()
                faceCheck.clear()
                preferences.rememberSignIn(null)
                support.clear()
                referrals.clear()
                safetyCheckIns.clear()
                openingQuestions.clear()
                quietMatches.clear()
                homeFollows.clear()
            })
            // Whom somebody hides from, on its own, so that nothing failing above keeps it here, and what is below goes even where this fails.
            gate.onSignOut(after = { hiddenPeople.clear() })
            // And so do what was typed in sign-up and the pictures sent from this phone.
            gate.onSignOut(after = {
                signUpDrafts.forget()
                withContext(Dispatchers.IO) { photoCache.clear() }
                SharedPictures.forget(app)
            })
        }
    }

    /** What somebody has typed in sign-up and not sent yet (feature/onboarding). */
    val signUpDrafts: SignUpDrafts by lazy { SignUpDrafts(secureStore) }

    /** The privacy notice and terms accepted on this install, before an account exists. */
    val legal: LegalAcceptance by lazy { LegalAcceptance(secureStore, clock) }

    /** Where photo bytes go: the presigned URL, never the API (on the sample backend, the sample). */
    val blobs: BlobTransport by lazy { (api as? BlobTransport) ?: HttpBlobTransport(lines.other()) }

    val photoUploader: PhotoUploader by lazy { PhotoUploader(api, blobs, clock, diag) }

    /** Photos this phone uploaded, shown while the server processes them. */
    val photoCache: LocalPhotoCache by lazy { LocalPhotoCache(java.io.File(app.cacheDir, "own-photos")) }

    private val ownPhotosHolder = lazy { OwnPhotos(api, photoUploader, photoCache, appScope, diag) }

    /** The account's photos as the profile editor changes them: uploads outlive the editor (feature/profile). */
    val ownPhotos: OwnPhotos by ownPhotosHolder

    /** Profile videos made on this phone: the camera's recordings and the clips to upload, in the cache (left-overs swept). */
    val videoClips: TransformerClips by lazy {
        TransformerClips(app, java.io.File(app.cacheDir, "video-clips"), diag).also { clips ->
            appScope.launch(Dispatchers.IO) { clips.sweep(clock.nowMillis()) }
        }
    }

    private val profileVideoHolder = lazy {
        ProfileVideoWork(
            uploader = ProfileVideoUploader(api, blobs, clock, diag),
            clips = videoClips,
            parent = appScope,
            diag = diag,
            configVersion = { config.config.value?.v ?: 0L },
            refreshConfig = { config.refresh() },
            remove = { api.deleteProfileVideo() },
        )
    }

    /** The profile video on its way up: it outlives the editor (feature/profile). */
    val profileVideo: ProfileVideoWork by profileVideoHolder

    /** The face check's film, for the minutes it exists: a folder of its own in the cache (feature/verify). */
    val faceClips: FaceClips by lazy { FaceClips(java.io.File(app.cacheDir, FaceClips.FOLDER), appScope, diag) }

    /** Where the person stands with the face check, for its page and every way to it (feature/verify). */
    val faceCheck: OwnFaceCheck by lazy {
        OwnFaceCheck(api, FaceMarks(secureStore), clock, onSwitchedOff = { appScope.launch { config.refresh() } }).also { it.follow(realtime.events, appScope) }
    }

    /** Takes that film to the team. */
    val faceSender: FaceSender by lazy { FaceSender(api, blobs, clock, diag) }

    /** Whom the person is hidden from, for its page and every way to it (feature/hide). */
    val hiddenPeople: HiddenPeople by lazy {
        HiddenPeople(api, HiddenNotes(secureStore), clock, appScope, account = { api.sessionUser()?.id }, onSwitchedOff = { appScope.launch { config.refresh() } })
    }

    /** The cards' video players (two at most) and their disk cache. */
    val videoPlayers: ProfileVideoPlayers by lazy { ProfileVideoPlayers(app, java.io.File(app.cacheDir, ProfileVideoPlayers.FOLDER)) }

    /** Plan, features and quotas, read when a screen first needs them (sync/). */
    val entitlements: EntitlementRepository by lazy {
        EntitlementRepository(fetch = { api.entitlements() }, diag = diag)
    }

    /** The deck and the swipes on their way, for the deck and the likes list (sync/). */
    val deck: DeckRepository by lazy {
        DeckRepository(
            scope = appScope,
            fetchPage = { limit -> api.deck(limit) },
            // A match the answer carries is in the chat list (and its thread
            // opens) before any read.
            sendSwipes = { swipes ->
                api.swipe(swipes).also(chat.sync::onSwipes).also { result ->
                    if (result.results.any { it.result == SwipeOutcome.Matched }) appScope.launch { ratingPacing.noteMatch() }
                }
            },
            account = { api.sessionUser()?.id },
            store = CachedDeckSnapshotStore(responseCache, diag),
            onQuotas = { result -> entitlements.applyQuotas(result.quotas) },
            clock = clock,
            diag = diag,
        )
    }

    /** Somebody who moves is shown where they are, without a visit to the settings (places/). */
    val homeFollows: HomeFollows by lazy {
        HomeFollows(
            api = api,
            preferences = preferences,
            permitted = { CoarseLocation.permitted(app) },
            find = { CoarseLocation.current(app, HomeFollows.FIND_MS) },
            clock = clock,
            onMoved = { deck.filtersChanged() },
            diag = diag,
        )
    }

    /** The store's billing: the flavor's, or in a debug build on the sample backend, the sample store's. */
    val billing: StoreBilling by lazy { Backend.billing(app) { store.billing } }

    /** The paywall and the packs sheets: what is open (feature/paywall). */
    val paywall = PaywallController()

    private val purchasesHolder = lazy {
        Purchases(
            billing = billing,
            api = ServerStoreApi(api),
            outbox = PurchaseOutbox(secureStore, diag),
            known = KnownPurchases(secureStore),
            entitlements = entitlements,
            account = { api.sessionUser()?.id },
            scope = appScope,
            clock = clock,
            diag = diag,
            retryInBackground = { PurchaseSyncWorker.enqueue(app) },
        )
    }

    /** Store purchases: verified by the server, queued until it answers, restored (billing/). */
    val purchases: Purchases by purchasesHolder

    /** When a rating or a recommended update may be asked for (store/). */
    val ratingPacing: RatingPacing by lazy { RatingPacing(secureStore, clock) }
    val updatePacing: UpdatePacing by lazy { UpdatePacing(secureStore, clock) }

    /** The store's age signal, once per install (the Play build only has one). */
    val ageCheck: AgeSignalsCheck by lazy { AgeSignalsCheck(store.ageSignals, secureStore, clock) }

    /** The realtime socket's transport: the real server's, or in a debug build on the sample backend, the sample's. */
    private val realtimeTransport: RealtimeTransport by lazy { (api as? RealtimeTransport) ?: KtorRealtimeTransport() }

    /** Conversations, messages, message requests and the realtime socket (sync/, realtime/). */
    val chat: ChatGraph by lazy {
        ChatGraph(
            app, api, cacheDatabase, realtimeTransport, blobs, auth, entitlements, config, appScope, clock, diag,
            realtimeAlternates = { origins.realtimeSockets() },
            // An answer lights the dot; a status change alone (a close, a reopen) only makes open screens read again.
            onSupport = { event -> if (event.reply) support.onReply(event.ticketId) else support.changed(event.ticketId) },
            onNetwork = {
                deck.online()
                ImageLoading.online()
            },
            onGone = { quietMatches.forget(it) },
        )
    }

    /** The microphone for voice messages: one recording at a time, into the chat's outbox folder. */
    val voiceRecorder: VoiceRecorder by lazy { VoiceRecorder(app, chat.voiceFiles, diag) }

    /** Photos picked for a chat: upright, scaled and re-encoded into the chat's photo outbox. */
    val chatPhotoPrep: ChatPhotoPrep by lazy { ChatPhotoPrep(PhotoPrep(app), chat.photoFiles, diag) }

    /** The microphone for voice answers on the profile: 1 to 30 seconds, into the same folder. */
    val promptRecorder: VoiceRecorder by lazy {
        VoiceRecorder(app, chat.voiceFiles, diag, minMs = VoicePromptUploads.MIN_MS, maxMs = VoicePromptUploads.MAX_MS, maxBytes = VoicePromptUploads.MAX_BYTES)
    }

    /** A voice answer's recording on its way to the profile. */
    val promptUploads: VoicePromptUploads by lazy { ProfileVoiceUploads(api, blobs, chat.voiceFiles) }

    /** Voice answers on profiles, one at a time across the app, cached once played. */
    val profileVoice: ProfileVoice by lazy { ProfileVoice(appScope, blobs, java.io.File(app.cacheDir, "voice-answers"), MediaVoiceEngine(), diag) }

    /**
     * The one realtime connection, while the app is in front.
     * [RealtimeCoordinator.events] is the stream for any feature that needs it
     * (calls); [RealtimeCoordinator.health] says whether it is up.
     */
    val realtime: RealtimeCoordinator get() = chat.realtime

    /**
     * Calls between matched people (feature/call): the one call on this phone,
     * its ring from push and realtime, and the match's call switch. Cheap to
     * build: nothing in it opens a socket or sends a request until a call does.
     */
    val calls: CallGraph by lazy {
        CallGraph(
            app,
            apiOf = { api },
            scope = appScope,
            clock = clock,
            diag = diag,
            // A ring names the conversation; the chat's cache has the match's photo, its blurhash and the verified mark.
            cachedFace = { conversationId ->
                api.sessionUser()?.id?.let { account -> chat.conversations.get(account, conversationId) }
                    ?.let { row -> ChatMapping.conversation(row).peer }
            },
        )
    }

    /**
     * Likes reaching the phone, whatever screen is open: the Likes tab's count
     * and when the last like came (feature/likes). It follows the realtime
     * socket's `like` events from its first use for the life of the process.
     */
    val likesFeed: LikesFeed by lazy { LikesFeed(clock).also { it.follow(realtime.events, appScope) } }

    /** Push: the FCM transport, the news the phone asks for itself, the registration, the router and the notification taps (push/). */
    val push: PushGraph by lazy {
        // Rings and their stops go to the calls, even for a push that cold-started the process.
        PushGraph(
            app, api, secureStore, chat.sync, appScope, clock, diag,
            readNewsConfig = { config.refresh()?.news },
            sockets = { realtimeTransport },
            socketAlternates = { origins.realtimeSockets() },
        ).also {
            it.router.calls = calls.pushHandler
            it.router.support = SupportPushHandler(support::onReply)
            it.router.likes = likesFeed::arrived
            it.router.reports = { reportNews.tryEmit(Unit) }
        }
    }

    /**
     * A report this account filed was decided (its push came), or its
     * notification was tapped: the reports page, if open, reads again.
     */
    val reportNews = MutableSharedFlow<Unit>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    // content

    // growth
    /** Reports taps on campaign pushes, in the background (push/). */
    val campaignOpens: CampaignOpens by lazy { CampaignOpens(api, appScope, diag) }

    /** Invite codes on their way to the server, and the account's invite link (feature/referral). */
    val referrals: Referrals by lazy { Referrals(api, secureStore, store.installReferrer, diag) }

    /** The panel's banners and dialogs: what this phone shows and closed, and their counts (feature/announce). */
    val announcements: Announcements by lazy {
        Announcements(AnnouncementMarks(secureStore), api, appScope, clock, diag, BuildConfig.VERSION_CODE)
    }

    /** The Offers switch's consent writes, held here so closing Settings never drops one (feature/settings/). */
    val offersConsent: OffersConsent by lazy { OffersConsent(api, appScope) }

    // app

    // support
    /** Whether the team answered a support request the person has not seen: the dot on Settings → Help (sync/). */
    val support: SupportInbox by lazy { SupportInbox(secureStore, appScope, diag) }

    /** Date check-ins on this phone (feature/safety): encrypted, local, gone at sign-out. */
    val safetyCheckIns: SafetyCheckIns by lazy { SafetyCheckIns(secureStore, WorkCheckInScheduler(app), clock) }
}

val Context.appGraph: AppGraph get() = (applicationContext as CoreApp).graph

val LocalAppGraph = staticCompositionLocalOf<AppGraph> { error("AppGraph is provided by MainActivity") }
