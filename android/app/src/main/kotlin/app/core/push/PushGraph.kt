package app.core.push

import android.content.Context
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import app.core.BuildConfig
import app.core.brand.AppBrand
import app.core.common.Clock
import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.auth.AuthGate
import app.core.feature.auth.Root
import app.core.i18n.AppLocales
import app.core.model.Config
import app.core.model.Id
import app.core.model.NewsConfig
import app.core.model.PublicUid
import app.core.model.RequestBox
import app.core.net.ServerApi
import app.core.net.internetAvailability
import app.core.push.news.LiveNews
import app.core.push.news.NewsMemory
import app.core.push.news.NewsReader
import app.core.push.news.NewsWatch
import app.core.push.news.PhoneNewsRunners
import app.core.push.news.QuietConnection
import app.core.push.news.Uptime
import app.core.push.news.Wakefulness
import app.core.realtime.KtorRealtimeTransport
import app.core.realtime.RealtimeHealth
import app.core.realtime.RealtimeTransport
import app.core.storage.SecretStore
import app.core.sync.ChatSync
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

/** Whether Google's pushes reach this phone, as far as the phone can tell. */
enum class GoogleReach {
    Reaches,

    /** The phone has no Google Play services. */
    NoServices,

    /** The services are there, but no token has come for days (Google's servers are out of reach from here), or this build names no project. */
    NoToken,
}

/**
 * Push for the process: Google's transport, the news the phone asks for
 * itself ([news]), the registration, the router every push goes through, the
 * notifications, and the places a tap opens.
 */
class PushGraph(
    private val context: Context,
    private val api: ServerApi,
    store: SecretStore,
    private val chat: ChatSync,
    private val scope: CoroutineScope,
    private val clock: Clock,
    private val diag: Diag,
    val transport: PushTransport = FirebasePush(context, diag),
    /** Reads the server's configuration again: what it says of the news. */
    readNewsConfig: suspend () -> NewsConfig? = { null },
    /** What opens the quiet connection's socket, and where else to try (the signed origins list). */
    private val sockets: () -> RealtimeTransport = { KtorRealtimeTransport() },
    private val socketAlternates: () -> List<String> = { emptyList() },
) {
    val links = AppLinks()
    val notifications = Notifications(context)

    private val newsMemory by lazy { NewsMemory.of(context) }
    private val pushState = StoredPushState(store)
    private val notificationsAllowed = { NotificationManagerCompat.from(context).areNotificationsEnabled() }
    private val inFront = { ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) }

    val registrar = PushRegistrar(
        api = api,
        transport = transport,
        state = pushState,
        notificationsEnabled = notificationsAllowed,
        appVersion = BuildConfig.VERSION_NAME,
        locale = { AppLocales.current(context).tag },
        clock = clock,
        diag = diag,
        news = { news.mode() },
        scheduleRetry = { PushRegistrationWorker.enqueue(context, reason = "retry", replace = false) },
    )

    val router = PushRouter(
        notifications = notifications,
        chat = object : PushChatHooks {
            override suspend fun signedInAccount(): PublicUid? = runCatchingUnlessCancelled { api.sessionUser()?.id }.getOrNull()
            override fun isViewing(conversationId: Id): Boolean = chat.isViewing(conversationId)
            override fun isViewingFirst(requestId: Id): Boolean = chat.isViewingFirst(requestId)
            override suspend fun messageArrived(conversationId: Id) {
                val who = chat.account.value ?: return
                chat.messages.markStale(who, conversationId)
            }
            override suspend fun listChanged() {
                scope.launch { chat.reconcile("push") }
            }
            override suspend fun requestArrived() {
                // Over a connected socket the `request` event has put it in the inbox already.
                if (chat.health.value == RealtimeHealth.CONNECTED) return
                scope.launch { chat.requests.refresh(RequestBox.Inbox) }
            }
        },
        diag = diag,
        firstTime = { newsMemory.firstTime(it) },
        inFront = inFront,
    )

    /** The pushes this phone asks for itself: now and then, or over the quiet connection. */
    val news: NewsWatch by lazy {
        NewsWatch(
            memory = newsMemory,
            reader = NewsReader(
                ask = { after -> api.news(after) },
                memory = newsMemory,
                route = { data, sentAt -> router.onMessage(data, title = null, body = null, sentTimeMillis = sentAt) },
                inFront = inFront,
                uptime = { Uptime.now(context) },
                clock = clock,
                diag = diag,
            ),
            runners = PhoneNewsRunners(context, newsMemory, scope),
            canStayConnected = LiveNews.OFFERED,
            allowed = notificationsAllowed,
            inFront = inFront,
            online = { context.internetAvailability().first() },
            uptime = { Uptime.now(context) },
            readConfig = readNewsConfig,
            register = { reason -> registrar.sync(reason) },
            tellOwed = registrar::tellOwed,
            diag = diag,
        )
    }

    /** The connection behind «همیشه خبرم کن», for the service that keeps it. */
    fun quietConnection(wakefulness: Wakefulness): QuietConnection = QuietConnection(
        token = { api.newsToken() },
        transport = sockets(),
        ask = { news.ask() },
        knows = newsMemory::knows,
        fallbackUrl = AppBrand.realtimeUrl,
        alternates = socketAlternates,
        wakefulness = wakefulness,
        clock = clock::nowMillis,
        diag = diag,
        appVersion = BuildConfig.VERSION_NAME,
    )

    private val _google = MutableStateFlow(GoogleReach.Reaches)

    /** Whether Google's pushes reach this phone; Settings says so when they do not. */
    val google: StateFlow<GoogleReach> = _google.asStateFlow()

    /** Whether pushes reach this phone one way or the other (Google, or its own asking): the chat list says so when they do not. */
    val availability: StateFlow<PushAvailability> by lazy {
        combine(_google, news.state) { google, news ->
            if (google == GoogleReach.NoServices && !news.enabled) PushAvailability.NO_PLAY_SERVICES else PushAvailability.AVAILABLE
        }.stateIn(scope, SharingStarted.Eagerly, PushAvailability.AVAILABLE)
    }

    private suspend fun lookAtGoogle() {
        _google.value = when (transport.availability()) {
            PushAvailability.NO_PLAY_SERVICES -> GoogleReach.NoServices
            PushAvailability.NOT_CONFIGURED -> GoogleReach.NoToken
            PushAvailability.AVAILABLE -> {
                val since = pushState.tokenlessSince()
                if (since != null && clock.nowMillis() - since >= NO_TOKEN_AFTER_MS) GoogleReach.NoToken else GoogleReach.Reaches
            }
        }
    }

    private val started = AtomicBoolean(false)

    /**
     * Registers for the signed-in account and keeps it current; called once
     * the UI exists. [config] is the server's config: a build without a
     * Firebase project of its own takes the server's from it.
     */
    fun start(auth: AuthGate, config: Flow<Config?> = emptyFlow()) {
        if (!started.compareAndSet(false, true)) return
        scope.launch {
            config.map { it?.push?.firebase?.let(FirebaseClientConfig::of) }.filterNotNull().distinctUntilChanged().collect { firebase ->
                // True only when this just started Firebase: register now,
                // not at the next launch.
                if (PushConfig.adopt(context, firebase, diag)) {
                    registrar.sync("push configured")
                    lookAtGoogle()
                }
            }
        }
        scope.launch {
            config.filterNotNull().map { it.news }.distinctUntilChanged().collect { news.configured(it) }
        }
        scope.launch {
            auth.root.collect { root ->
                if (root == Root.Splash) return@collect
                // Sign-up, review and the app may register a device;
                // restricted and deleting sessions may not.
                val registers = root == Root.Main || root == Root.Onboarding || root == Root.Review
                val account = if (registers) runCatchingUnlessCancelled { api.sessionUser()?.id }.getOrNull() else null
                news.accountIs(may = account != null)
                if (account != null) registrar.bind(account, "signed in") else if (root == Root.SignIn) notifications.clearAll()
                // From the registration on the server puts this phone's news by.
                scope.launch { news.catchUp() }
                lookAtGoogle()
            }
        }
        // The opening's question may have met no network: with the connection there is one.
        scope.launch {
            chat.health.collect { if (it == RealtimeHealth.CONNECTED) news.connected() }
        }
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onStart(owner: LifecycleOwner) {
                    scope.launch { router.backInFront() }
                    scope.launch { news.cameToFront() }
                    scope.launch {
                        lookAtGoogle()
                        // Free unless something changed (the permission, the token,
                        // the language, the version), or a week went by.
                        registrar.sync("foreground")
                        // A token came at last, or none did again.
                        lookAtGoogle()
                    }
                }

                override fun onStop(owner: LifecycleOwner) {
                    scope.launch { news.leftFront() }
                }
            },
        )
        auth.onSignOut(
            before = { registrar.beforeSignOut() },
            after = {
                news.signedOut()
                router.forget()
                notifications.clearAll()
            },
        )
        // On its own and last: nothing failing above keeps the token here, and nothing of the person's stays while Google is waited for.
        auth.onSignOut(after = {
            registrar.afterSignOut()
            PushRegistrationWorker.cancel(context)
        })
    }

    /**
     * The person has just let the app's notifications through, on the phone's
     * own question. That one lies over the app, which stays in front under it:
     * unlike a visit to the phone's settings it is not noticed on the way
     * back, so whoever asked says it here, and it counts from this moment on.
     */
    suspend fun allowed() {
        news.allowedNow()
        registrar.sync("allowed")
    }

    private companion object {
        /** A phone Google's services give no token for this long hears nothing from Google. */
        const val NO_TOKEN_AFTER_MS = 2L * 24 * 60 * 60 * 1000
    }
}
