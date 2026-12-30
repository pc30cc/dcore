package app.core.sync

import android.content.Context
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import app.core.BuildConfig
import app.core.brand.AppBrand
import app.core.cache.CacheDatabaseHolder
import app.core.cache.ChatStore
import app.core.common.Clock
import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.auth.AuthGate
import app.core.feature.auth.Root
import app.core.media.BlobTransport
import app.core.media.ChatPhotoUploads
import app.core.media.ChatVoiceUploads
import app.core.media.MediaFiles
import app.core.media.MediaSource
import app.core.model.AuthUser
import app.core.model.Id
import app.core.model.ModerationKind
import app.core.model.RealtimeEvent
import app.core.model.StoreName
import app.core.model.SupportEvent
import app.core.net.ConfigRepository
import app.core.net.ServerApi
import app.core.net.internetAvailability
import app.core.realtime.RealtimeClient
import app.core.realtime.RealtimeCoordinator
import app.core.realtime.RealtimeTransport
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The chat and its realtime connection, built once for the process: the
 * repositories over the cache, the sync that routes every change, and the one
 * socket while the app is in front.
 *
 * [start] connects it to the app's life: the process coming to the front or
 * leaving it, the account signing in, out or changing state, the network
 * returning. Nothing here runs at a cold start until [start] is called, and
 * no socket exists until an account that may use the app (or whose profile
 * waits for its review) is signed in and the app is in front.
 */
class ChatGraph(
    private val context: Context,
    private val api: ServerApi,
    holder: CacheDatabaseHolder,
    transport: RealtimeTransport,
    /** Where recordings go up to and come down from (presigned URLs, never the API). */
    blobs: BlobTransport,
    private val auth: AuthGate,
    private val entitlements: EntitlementRepository,
    private val config: ConfigRepository,
    private val scope: CoroutineScope,
    clock: Clock,
    private val diag: Diag,
    /** Realtime sockets to fall back on (the signed origins list's realtime hosts). */
    realtimeAlternates: () -> List<String> = { emptyList() },
    /** The store this build is for: an `entitlement` event of another store's build is only a hint ([EntitlementEvents]). */
    buildStore: StoreName = StoreName.fromWire(AppBrand.store.id),
    /** The team answered ([SupportEvent.reply]) or only changed a support request ([SupportInbox.onReply], [SupportInbox.changed]). */
    private val onSupport: (SupportEvent) -> Unit = {},
    /** The phone has a network again: what else waited for one (swipes). */
    private val onNetwork: () -> Unit = {},
    /** These conversations left the phone, and so does what else was kept about them. Forgotten, that would stay: no default. */
    onGone: suspend (Set<Id>) -> Unit,
) {
    val store = ChatStore(holder, diag)

    /** Voice messages' recordings: the outbox's in app storage, the played copies in the cache. */
    val voiceFiles = MediaFiles(File(context.filesDir, "voice-out"), File(context.cacheDir, "voice"))
    val voiceSource = MediaSource(api, blobs, voiceFiles)

    /** Photo messages' pictures, as [voiceFiles]: the outbox's in app storage, the shown copies in the cache. */
    val photoFiles = MediaFiles(File(context.filesDir, "photo-out"), File(context.cacheDir, "photos"))
    val photoSource = MediaSource(api, blobs, photoFiles, maxFetchBytes = ChatPhotoUploads.MAX_FETCH_BYTES, keepBytes = ChatPhotoUploads.SHOWN_MAX_BYTES)

    val conversations = ConversationRepository(api, store, clock, diag, onGone)
    val messages = MessageRepository(
        api,
        store,
        clock,
        diag = diag,
        voice = ChatVoiceUploads(api, blobs, voiceFiles),
        photos = ChatPhotoUploads(api, blobs, photoFiles),
    )
    val requests = MessageRequestsRepository(api, clock, diag = diag)

    val sync = ChatSync(
        api = api,
        conversations = conversations,
        messages = messages,
        requests = requests,
        scope = scope,
        clearStore = {
            store.clearAll()
            withContext(Dispatchers.IO) {
                voiceFiles.clear()
                photoFiles.clear()
            }
        },
        keepOnly = { who ->
            store.keepOnly(who)
            // Once per process: recordings and photos no outbox row names any more (sent elsewhere, a crash) go.
            val keep = messages.outboxRecordings(who)
            val keepPhotos = messages.outboxPhotos(who)
            withContext(Dispatchers.IO) {
                voiceFiles.sweep(keep, clock.nowMillis())
                photoFiles.sweep(keepPhotos, clock.nowMillis())
            }
        },
        // The shared channel keeps nothing for a socket that was down: a config change may have been missed.
        reconnected = { config.refreshIfStale(ConfigRepository.RECONNECTED_STALE_MS) },
        clock = clock,
        diag = diag,
        entitlements = entitlements,
    )

    /** The socket. [RealtimeCoordinator.events] and [RealtimeCoordinator.health] are for any feature that needs the stream. */
    val realtime = RealtimeCoordinator(
        clientFactory = { sink, positions ->
            RealtimeClient(
                tokens = { api.realtimeToken() },
                transport = transport,
                sink = sink,
                fallbackUrl = AppBrand.realtimeUrl,
                positions = positions,
                clock = clock::nowMillis,
                diag = diag,
                appVersion = BuildConfig.VERSION_NAME,
                alternates = realtimeAlternates,
            )
        },
        listener = sync,
        scope = scope,
        diag = diag,
    )

    private val entitlementEvents = EntitlementEvents(entitlements, buildStore, scope, diag)

    private val started = AtomicBoolean(false)

    fun start() {
        if (!started.compareAndSet(false, true)) return
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            object : DefaultLifecycleObserver {
                override fun onStart(owner: LifecycleOwner) = setForeground(true)
                override fun onStop(owner: LifecycleOwner) = setForeground(false)
            },
        )
        scope.launch {
            auth.root.collect { root -> follow(root) }
        }
        scope.launch {
            // The first value is the state at registration, not news.
            context.internetAvailability().drop(1).filter { it }.collect {
                realtime.onNetworkAvailable()
                entitlementEvents.retryPending()
                onNetwork()
            }
        }
        scope.launch {
            realtime.events.collect { event -> sideEffects(event) }
        }
        scope.launch {
            // A new configuration may change what the plans give (the panel's plan switches).
            entitlements.followConfig(config.fresh.map { it?.v })
        }
    }

    private fun setForeground(value: Boolean) {
        sync.setForeground(value)
        realtime.setForeground(value)
        if (value) entitlementEvents.retryPending()
    }

    private suspend fun follow(root: Root) {
        if (root == Root.Splash) return
        val user = if (root == Root.SignIn) null else runCatchingUnlessCancelled { api.sessionUser() }.getOrNull()
        val active = root == Root.Main && user != null
        sync.setAccount(user?.id, active)
        // A profile waiting for its review hears the team's decision too (`profile` with the review, `account` once
        // approved), so its screen moves while it is in front; the chat reads nothing until the app is in.
        realtime.setAccount(if (user != null && (active || root == Root.Review)) user.id else null)
        if (user == null) {
            entitlements.clear()
            entitlementEvents.reset()
        }
    }

    /** What the rest of the app does about events that are not the chat's. */
    private suspend fun sideEffects(event: RealtimeEvent) {
        when (event) {
            is RealtimeEvent.EntitlementsChanged -> entitlementEvents.onEvent(event)
            is RealtimeEvent.ConfigChanged -> config.refreshIfNewer(event.config.v)
            is RealtimeEvent.SupportReplied -> onSupport(event.support)
            is RealtimeEvent.ProfileModerated -> event.profile.review?.let(auth::reviewDecided)
            is RealtimeEvent.AccountChanged -> {
                // Only a new warning is shown: the same event also carries an appeal's decision or a lift.
                event.account.moderation
                    ?.takeIf { it.kind == ModerationKind.Warning && it.revokedAt == null && it.appeal == null }
                    ?.let(auth::warned)
                runCatchingUnlessCancelled { api.me().value }.getOrNull()?.let { me ->
                    auth.accountChanged(AuthUser(me.id, me.status, me.onboardingStep))
                }
            }
            else -> Unit
        }
    }
}
