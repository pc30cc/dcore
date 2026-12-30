package app.core.feature.call

import android.app.Application
import android.app.KeyguardManager
import android.content.pm.PackageManager
import android.view.accessibility.AccessibilityManager
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import app.core.R
import app.core.common.Clock
import app.core.common.Diag
import app.core.common.runCatchingUnlessCancelled
import app.core.i18n.AppLocales
import app.core.i18n.brandString
import app.core.model.ConversationPeer
import app.core.model.Call
import app.core.model.CallKind
import app.core.model.Conversation
import app.core.model.Id
import app.core.model.RealtimeEvent
import app.core.net.ServerApi
import app.core.realtime.RealtimeCoordinator
import app.core.realtime.RealtimeHealth
import app.core.push.CallNotifications
import app.core.push.CallPushHandler
import app.core.push.CallRangReporter
import app.core.push.CallRing
import app.core.push.CallerFace
import app.core.push.IncomingCallLink
import app.core.push.IncomingCallRouter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Everything calls need, built once for the process ([app.core.AppGraph.calls]).
 *
 * What the rest of the app talks to:
 *  - the realtime socket ([listenTo]): every `call` event, and whether the
 *    socket is up;
 *  - the push router ([pushHandler]): rings and their stops, from FCM;
 *  - the chat: [controller]`.requestCall(...)` from its call buttons,
 *    [remember] with the conversation it shows, and [consent] for the
 *    match's call switch.
 *
 * Nothing here opens a socket or polls: the ring and the calls react to push
 * and realtime alone (a call reads its own state only while the socket is down).
 */
class CallGraph(
    private val app: Application,
    private val apiOf: () -> ServerApi,
    val scope: CoroutineScope,
    private val clock: Clock,
    val diag: Diag,
    /** The match's photo as the chat's cache stores it for a conversation (the ring screen's face). */
    private val cachedFace: suspend (conversationId: Id) -> ConversationPeer? = { null },
) {
    fun api(): ServerApi = apiOf()

    val signals = CallSignals()

    val rang = CallRangReporter(send = { id -> api().callRang(id) }, scope = scope, diag = diag)

    /** The matches this process has seen, for a ring that arrives over the socket with ids only. */
    private val peers = ConcurrentHashMap<Id, IncomingCallRouter.RingPeer>()

    /** A conversation the app has on screen or in a list: its match's first name and photo, for a ring. */
    fun remember(conversation: Conversation) {
        peers[conversation.id] = IncomingCallRouter.RingPeer(conversation.peer.name, conversation.peer.photo?.quick)
    }

    private suspend fun peerOf(conversationId: Id): IncomingCallRouter.RingPeer? {
        peers[conversationId]?.let { return it }
        // Not seen yet in this process: the first page of the list, which
        // normally answers "unchanged" from the stored copy.
        val page = withTimeoutOrNull(PEER_LOOKUP_MS) {
            runCatchingUnlessCancelled { api().conversations() }.getOrNull()
        } ?: return null
        page.value.items.forEach(::remember)
        return peers[conversationId]
    }

    /** The ringtone of a ring shown only in the app (notifications off). */
    private val ringer = InAppRinger(app, diag)

    private val presenter = RingPresenter(
        canNotify = { CallNotifications.canRing(app) },
        notify = { ring -> CallNotifications.showRing(app, ring, CallerFace.photo(app, ring.peerPhotoUrl), clock.now()) },
        openInApp = ::ringInApp,
        diag = diag,
    )

    /**
     * The ring screen in the app, ringing, for a ring no notification can
     * carry: only with the app in front (a ring is never forced over another
     * app), and not while another call is on here.
     */
    private suspend fun ringInApp(ring: CallRing): Boolean = withContext(Dispatchers.Main.immediate) {
        val now = clock.now()
        if (ring.expired(now)) return@withContext false
        if (!ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return@withContext false
        val link = IncomingCallLink(
            callId = ring.callId,
            conversationId = ring.conversationId,
            kind = ring.kind,
            peerName = ring.peerName.ifBlank { AppLocales.wrap(app).brandString(R.string.call_peer_fallback) },
            peerPhotoUrl = ring.peerPhotoUrl,
            answer = false,
            expiresAt = ring.expiresAt,
        )
        if (!controller.openRing(link)) return@withContext false
        ringer.start(ring.callId, ring.expiresAt.toEpochMilli() - now.toEpochMilli())
        true
    }

    /** The ring comes down, whichever way it rang. */
    private fun ringDown(callId: Id, missed: Boolean) {
        ringer.stop(callId)
        CallNotifications.stopRing(app, callId, missed)
    }

    val incoming = IncomingCallRouter(
        signedIn = { api().hasSession() },
        ring = presenter::show,
        stop = { callId, missed, reason ->
            ringDown(callId, missed)
            signals.ringStopped(callId, reason)
        },
        peerOf = ::peerOf,
        rang = rang::report,
        clock = clock,
        diag = diag,
    )

    val controller = CallController(
        newSession = ::newSession,
        scope = scope,
        onRingEnded = { callId, end ->
            incoming.dealtWith(callId)
            ringDown(callId, missed = end == CallEnd.MISSED || end == CallEnd.CANCELLED)
        },
        lingerMs = { app.recommendedMillis(CallController.END_LINGER_MS, AccessibilityManager.FLAG_CONTENT_TEXT or AccessibilityManager.FLAG_CONTENT_CONTROLS) },
        cachedFace = cachedFace,
        hasPermission = { permission -> ContextCompat.checkSelfPermission(app, permission) == PackageManager.PERMISSION_GRANTED },
        touchExploration = { app.getSystemService(AccessibilityManager::class.java)?.isTouchExplorationEnabled == true },
        locked = { app.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true },
    )

    /** The match's call switch. */
    val consent = CallConsent(apiOf = ::api, scope = scope, onChanged = ::remember)

    init {
        signals.ringListener = { call -> scope.launch { incoming.onRealtimeCall(call) } }
    }

    /** What the push router hands rings and their stops to (the missed-call push stays the router's to draw). */
    val pushHandler = CallPushHandler { _, data, sentTimeMillis -> incoming.onMessage(data, sentTimeMillis) }

    private val listening = AtomicBoolean(false)

    /**
     * Follows the realtime socket: every `call` event goes to the calls and
     * the ring, and whether it is connected decides if a call reads its own
     * state (only while it is not). Once per process; the socket itself exists
     * only while the app is in front.
     */
    fun listenTo(realtime: RealtimeCoordinator) {
        if (!listening.compareAndSet(false, true)) return
        scope.launch {
            realtime.events.collect { event -> if (event is RealtimeEvent.CallChanged) onRealtimeCall(event.call) }
        }
        scope.launch {
            realtime.health.collect { health -> setRealtimeConnected(health == RealtimeHealth.CONNECTED) }
        }
    }

    /** A `call` event from the realtime socket (the envelope's `d`). */
    fun onRealtimeCall(call: Call) = signals.onRealtimeCall(call)

    fun setRealtimeConnected(connected: Boolean) = signals.setRealtimeConnected(connected)

    /** This phone dealt with its ring here (Answer on the ring screen): the ring comes down, not as a missed call. */
    fun silenceRing(callId: Id) {
        incoming.dealtWith(callId)
        ringDown(callId, missed = false)
        CallNotifications.forget(callId)
    }

    private fun newSession(kind: CallKind): MatchCallSession = MatchCallSession(
        api = CallApi.of(api()),
        room = CallRooms.create(app, api()),
        signals = signals,
        ringback = ToneRingback(video = kind == CallKind.Video),
        foreground = ServiceCallForeground(app),
        rang = rang::report,
        clock = clock,
        diag = diag,
    )

    private companion object {
        const val PEER_LOOKUP_MS = 1_500L
    }
}
