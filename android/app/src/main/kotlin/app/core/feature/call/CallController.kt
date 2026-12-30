package app.core.feature.call

import android.Manifest
import app.core.common.runCatchingUnlessCancelled
import app.core.model.ConversationPeer
import app.core.model.CallKind
import app.core.model.Id
import app.core.push.IncomingCallLink
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** What waits on the permission dialog ([CallHost] runs it). */
sealed interface CallRequest {
    /** The runtime permissions it is about, whether the phone holds them or not. */
    val needs: List<String>

    /** A call the person asked for: nobody is rung until the dialog is answered. */
    data class Place(val peer: CallPeer, val kind: CallKind) : CallRequest {
        override val needs: List<String> get() = CallPermissions.needed(kind, withVideo = true)
    }

    /** The call [callId] was answered already: [permissions] are asked while it connects. */
    data class Grant(val callId: Id, val permissions: List<String>) : CallRequest {
        override val needs: List<String> get() = permissions
    }
}

/**
 * The one call on this phone, for the whole app: a person is in at most one
 * call at a time (the server refuses a second with `caller_busy`, and never
 * rings a busy account).
 *
 * The call is not a screen on the navigation stack: it lives here, app-wide,
 * and [CallHost] draws it over whatever the app shows, full screen or as a
 * small bubble ([minimise]). So a call survives every navigation, and the
 * rest of the app needs to know nothing about it but [requestCall].
 */
class CallController(
    private val newSession: (CallKind) -> MatchCallSession,
    private val scope: CoroutineScope,
    /** An incoming call ended on this phone: its ring comes down, as a missed call when it was one. */
    private val onRingEnded: (callId: Id, end: CallEnd) -> Unit = { _, _ -> },
    /** How long an ended screen with nothing to do about it stays before it closes by itself. */
    private val lingerMs: () -> Long = { END_LINGER_MS },
    /** Whether touch exploration (TalkBack) is on: an ended screen offering report and block then never closes by itself. */
    private val touchExploration: () -> Boolean = { false },
    /**
     * Whether the phone is locked (the keyguard is up). An ended call is no
     * longer over the lock screen and report and block need an unlock first,
     * so a call ending on a locked phone closes by itself whatever else.
     */
    private val locked: () -> Boolean = { false },
    /** The match's photo as the chat's cache has it for a conversation, or null (signed out, not stored). */
    private val cachedFace: suspend (conversationId: Id) -> ConversationPeer? = { null },
    /** Whether this phone already holds a runtime permission. */
    private val hasPermission: (String) -> Boolean = { true },
) {
    private val _session = MutableStateFlow<MatchCallSession?>(null)

    /** The call on screen (live, or over and still showing how it ended), or null. */
    val session: StateFlow<MatchCallSession?> = _session.asStateFlow()

    private val _minimised = MutableStateFlow(false)
    val minimised: StateFlow<Boolean> = _minimised.asStateFlow()

    private val _pending = MutableStateFlow<CallRequest?>(null)
    val pending: StateFlow<CallRequest?> = _pending.asStateFlow()

    private var lingering: Job? = null

    /** The session whose ended screen stays up for now ([holdEnded]). */
    private var held: MatchCallSession? = null

    /** The session while its call is still on. */
    val liveSession: MatchCallSession? get() = _session.value?.takeIf { !it.phase.value.isOver }

    /**
     * The call button: asks for the permissions a call needs, then places it.
     * Already in a call: that call comes back to the front instead, and false.
     */
    fun requestCall(peer: CallPeer, kind: CallKind): Boolean {
        if (liveSession != null) {
            expand()
            return false
        }
        _pending.value = CallRequest.Place(peer, kind)
        return true
    }

    /**
     * Answer (or "voice only", [withVideo] false) on the ring screen or the
     * ring's notification. The accept is sent at once, before any dialog: a
     * dialog left open must never let the ring run out under a call the
     * person answered. What the call still lacks (the microphone, the camera
     * for a video answer) comes back as a [CallRequest.Grant], asked while it
     * connects; until the microphone is allowed the call is joined muted.
     * Null when nothing is left to ask, or nothing was answered.
     */
    fun requestAnswer(withVideo: Boolean): CallRequest.Grant? {
        val live = liveSession ?: return null
        if (live.direction != MatchCallSession.Direction.INCOMING || live.phase.value != CallPhase.Ringing) return null
        val callId = live.callId ?: return null
        val video = live.kind == CallKind.Video && withVideo
        live.answer(
            withVideo = video,
            microphone = hasPermission(CallPermissions.MICROPHONE),
            camera = !video || hasPermission(CallPermissions.CAMERA),
        )
        val missing = CallPermissions.missing(CallPermissions.needed(live.kind, withVideo), hasPermission)
        val grant = missing.takeIf { it.isNotEmpty() }?.let { CallRequest.Grant(callId, it) }
        _pending.value = grant
        return grant
    }

    fun clearPending() {
        _pending.value = null
    }

    /**
     * Places the call once the permission dialog is answered. Without the
     * microphone nobody is rung, and the screen says why. [camera] false
     * places a video call with the camera off.
     */
    fun place(peer: CallPeer, kind: CallKind, microphone: Boolean, camera: Boolean) {
        _pending.value = null
        if (liveSession != null) return
        val session = start(kind)
        if (!microphone) {
            session.refuseWithoutMicrophone(peer, kind)
            return
        }
        session.place(peer, kind, cameraAllowed = camera)
    }

    /**
     * The dialog for [request] was answered ([results]; empty when it could
     * not open): what was allowed is turned on in that call, and a refused
     * microphone leaves it muted with the screen saying why.
     */
    fun permissionsAnswered(request: CallRequest.Grant, results: Map<String, Boolean>) {
        if (_pending.value == request) _pending.value = null
        val live = liveSession?.takeIf { it.callId == request.callId } ?: return
        val got = CallPermissions.outcome(results, hasPermission)
        if (CallPermissions.MICROPHONE in request.permissions) live.microphonePermission(got.microphone)
        if (CallPermissions.CAMERA in request.permissions) live.cameraPermission(got.camera)
    }

    /**
     * The ring's notification tapped, or its Answer pressed: the ring screen
     * for that call (a second tap brings the same one back). False when
     * another call is on here.
     */
    fun openRing(link: IncomingCallLink): Boolean {
        val current = _session.value
        if (current != null && current.callId == link.callId) {
            expand()
            return true
        }
        if (liveSession != null) return false
        val session = start(link.kind)
        session.ring(link.callId, CallPeer(link.conversationId, link.peerName, link.peerPhotoUrl), link.kind, link.expiresAt)
        // The ring carries a photo URL at most: the blurhash (and the photo, if
        // the ring had none) come from the conversation the phone has stored.
        scope.launch {
            val face = runCatchingUnlessCancelled { cachedFace(link.conversationId) }.getOrNull() ?: return@launch
            session.knowFace(link.conversationId, face.photo, face.verified, face.id)
        }
        return true
    }

    private fun start(kind: CallKind): MatchCallSession {
        lingering?.cancel()
        _session.value?.close()
        held = null
        val session = newSession(kind)
        _session.value = session
        _minimised.value = false
        scope.launch {
            val ended = session.phase.first { it.isOver } as CallPhase.Ended
            val callId = session.callId
            if (session.direction == MatchCallSession.Direction.INCOMING && callId != null) onRingEnded(callId, ended.end)
            if ((ended.end in CLOSES_BY_ITSELF || _minimised.value) && held !== session) linger(session)
        }
        return session
    }

    private fun linger(session: MatchCallSession) {
        lingering?.cancel()
        lingering = null
        // Read aloud, report and block take longer to reach than any wait: the page stays until it is closed.
        if (touchExploration() && offersSafety(session) && !_minimised.value && !locked()) return
        lingering = scope.launch {
            delay(lingerMs())
            if (_session.value === session) dismiss()
        }
    }

    /** The ended screen offers report and block: the call has its id and the other member is known. */
    private fun offersSafety(session: MatchCallSession): Boolean = session.callId != null && session.peer.value.reportable

    /**
     * Keeps the call screen up once the call is over, while a finger rests on
     * it or a report or a block is being asked from it: an end that closes by
     * itself waits for [releaseEnded] (or [dismiss]).
     */
    fun holdEnded() {
        val session = _session.value ?: return
        held = session
        lingering?.cancel()
    }

    /** The finger is up, the report or block done: an ended call that closes by itself does so after the usual moment. */
    fun releaseEnded() {
        val session = held ?: return
        held = null
        if (_session.value !== session) return
        val ended = session.phase.value as? CallPhase.Ended ?: return
        if (ended.end in CLOSES_BY_ITSELF || _minimised.value) linger(session)
    }

    /** Back on a call placed or answered: it goes on in a bubble over the rest of the app; no report or block is asked there. */
    fun minimise() {
        val live = liveSession ?: return
        if (live.direction == MatchCallSession.Direction.INCOMING && live.phase.value == CallPhase.Ringing) return
        held = null
        _minimised.value = true
    }

    fun expand() {
        _minimised.value = false
    }

    /** Closes the call screen; a call still on is hung up first. */
    fun dismiss() {
        val session = _session.value ?: return
        lingering?.cancel()
        held = null
        _session.value = null
        _minimised.value = false
        _pending.value = null
        session.close()
    }

    /**
     * "Call again" on a call that did not go through. With nothing left to
     * ask of the phone the new call takes the old one's place at once, so
     * what lies under the page never shows between the two.
     */
    fun retry() {
        val session = _session.value ?: return
        val again = CallRequest.Place(session.peer.value, session.kind)
        if (CallPermissions.missing(again.needs, hasPermission).isEmpty()) {
            place(again.peer, again.kind, microphone = true, camera = true)
        } else {
            dismiss()
            requestCall(again.peer, again.kind)
        }
    }

    /** End on the ongoing notification: true when the call on screen took it. */
    fun hangUpFromNotification(callId: Id): Boolean {
        val live = liveSession ?: return false
        if (live.callId != callId) return false
        live.hangUp()
        return true
    }

    internal companion object {
        /** How long how it ended stays before the screen closes by itself. */
        const val END_LINGER_MS = 2_200L

        /** Ends with nothing to do about them: the screen says so briefly and closes. */
        val CLOSES_BY_ITSELF = setOf(
            CallEnd.HUNG_UP,
            CallEnd.PEER_ENDED,
            CallEnd.DECLINED,
            CallEnd.DECLINED_ELSEWHERE,
            CallEnd.CANCELLED,
            CallEnd.MISSED,
            CallEnd.ANSWERED_ELSEWHERE,
        )
    }
}

/**
 * The runtime permissions a call asks for, at the moment of the call and
 * never at launch: the microphone always, the camera for a video call that
 * will use it. Never Bluetooth: the media SDK's audio router (LiveKit 2.29.2
 * and its audio switch) lists Bluetooth headsets from the audio manager's
 * communication devices on Android 12+ (audio device callbacks before), which
 * need no runtime permission; check again when the SDK is upgraded. Pure, so
 * the flow is tested on a JVM.
 */
object CallPermissions {
    const val MICROPHONE = Manifest.permission.RECORD_AUDIO
    const val CAMERA = Manifest.permission.CAMERA

    fun needed(kind: CallKind, withVideo: Boolean): List<String> = buildList {
        add(MICROPHONE)
        if (kind == CallKind.Video && withVideo) add(CAMERA)
    }

    /** What still has to be asked: [needed] less what is granted. */
    fun missing(needed: List<String>, granted: (String) -> Boolean): List<String> = needed.filterNot(granted)

    /**
     * What the call goes ahead with once the dialog is answered (or without
     * one, when nothing was missing): [results] are the dialog's answers,
     * [granted] what the phone already had.
     */
    fun outcome(results: Map<String, Boolean>, granted: (String) -> Boolean): Granted {
        fun has(permission: String) = results[permission] ?: granted(permission)
        return Granted(microphone = has(MICROPHONE), camera = has(CAMERA))
    }

    data class Granted(val microphone: Boolean, val camera: Boolean)
}
