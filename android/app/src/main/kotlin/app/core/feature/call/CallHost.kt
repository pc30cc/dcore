package app.core.feature.call

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.WindowManager
import android.view.accessibility.AccessibilityManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.card.isolate
import app.core.feature.chat.ReportSheet
import app.core.feature.paywall.PaywallEntry
import app.core.i18n.brandString
import app.core.model.CallKind
import app.core.model.Catalog
import app.core.model.Id
import app.core.model.ReportReason
import app.core.net.ApiError
import app.core.ui.components.AppDialog
import app.core.push.CallNotifications
import app.core.push.OpenTarget
import app.core.push.IncomingCallLink
import app.core.realtime.RealtimeCoordinator
import app.core.ui.theme.BarIcons
import app.core.ui.theme.SystemBarsOverride
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

/**
 * What the one activity does for calls, in four calls from its own
 * lifecycle: [onCreate], [onNewIntent], [onUserLeaveHint], [onDestroy].
 *
 * A ring's Answer or tap reaches the activity as an intent; only one that
 * names a call ringing on this phone right now is acted on (the activity is
 * exported, so any app could hand it an intent shaped like a ring's). Over the
 * lock screen only for the call, and only while it is on screen.
 */
class CallActivityHooks(
    private val activity: ComponentActivity,
    private val calls: CallGraph,
    /** The realtime socket the calls follow while the app is in front. */
    private val realtime: () -> RealtimeCoordinator,
) {

    val pictureInPicture = CallPictureInPicture(activity)

    fun onCreate(savedInstanceState: Bundle?) {
        pictureInPicture.attach()
        calls.listenTo(realtime())
        // A recreated activity's intent was already followed.
        if (savedInstanceState == null) handle(activity.intent)
    }

    /** True when [intent] was a ring's, handled or dropped. */
    fun onNewIntent(intent: Intent): Boolean {
        if (IncomingCallLink.from(intent) != null) pictureInPicture.notificationOpened()
        return handle(intent)
    }

    fun onUserLeaveHint() = pictureInPicture.onUserLeaveHint()

    fun onDestroy() = pictureInPicture.detach()

    private fun handle(intent: Intent?): Boolean {
        val link = runCatching { IncomingCallLink.from(intent) }.getOrNull() ?: return false
        // Reopened from Recents after the process died: that tap was followed.
        if (intent != null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return true
        val onScreen = calls.controller.session.value?.callId == link.callId
        if (!onScreen && !CallNotifications.isRinging(activity, link.callId)) return true
        showOverLockScreen(true)
        if (!calls.controller.openRing(link)) {
            showOverLockScreen(false)
            return true
        }
        if (link.answer) {
            calls.silenceRing(link.callId)
            // The accept is sent here, before any dialog: what the call still lacks is asked while it connects,
            // and that dialog is not the person leaving the app (no window for it).
            if (calls.controller.requestAnswer(withVideo = link.kind == CallKind.Video) != null) pictureInPicture.holdForPermission()
        }
        return true
    }

    /**
     * Runs [then] with the phone unlocked: at once when it is not locked, else
     * once the person unlocks it (the system's bouncer, Android 8+). Cancelled
     * or refused, [onCancel] runs instead and the call screen stays. Android 7
     * has no such request: the screen leaves the lock screen first, so
     * whatever [then] opens is behind the keyguard until the phone is unlocked.
     */
    fun unlockThen(onCancel: () -> Unit = {}, then: () -> Unit) {
        val keyguard = activity.getSystemService(KeyguardManager::class.java)
        if (keyguard == null || !keyguard.isKeyguardLocked) {
            then()
            return
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            showOverLockScreen(false)
            then()
            return
        }
        keyguard.requestDismissKeyguard(
            activity,
            object : KeyguardManager.KeyguardDismissCallback() {
                override fun onDismissSucceeded() = activity.runOnUiThread(then)
                override fun onDismissCancelled() = activity.runOnUiThread(onCancel)
                override fun onDismissError() = activity.runOnUiThread(onCancel)
            },
        )
    }

    /**
     * Over the lock screen, and waking it, while a call is on: a phone rings
     * and is answered without being unlocked. Off again when the call goes or
     * is minimised, so the rest of the app is never shown to whoever holds a
     * locked phone; leaving the call screen for the app goes through
     * [unlockThen].
     */
    fun showOverLockScreen(on: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            activity.setShowWhenLocked(on)
            activity.setTurnScreenOn(on)
        } else {
            @Suppress("DEPRECATION")
            val flags = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
            if (on) activity.window.addFlags(flags) else activity.window.clearFlags(flags)
        }
    }
}

/**
 * The call, drawn over the whole app: full screen, as a bubble while
 * minimised, or alone in the picture-in-picture window. Also where the
 * permissions a call needs are asked, at the moment of the call. Put after
 * the app's content, so it is on top and its Back comes first.
 */
@Composable
fun CallHost(hooks: CallActivityHooks?) {
    val calls = LocalAppGraph.current.calls
    val controller = calls.controller
    val session by controller.session.collectAsStateWithLifecycle()
    val minimised by controller.minimised.collectAsStateWithLifecycle()
    CallPermissionFlow(calls, hooks)

    val current = session
    LockScreenRule(current, minimised) { on -> hooks?.showOverLockScreen(on) }
    LaunchedEffect(current == null) { if (current == null) hooks?.pictureInPicture?.update(null) }
    if (current == null) return

    // Back from the phone's settings with the microphone allowed: it turns on in the call that was waiting for it, and
    // a call that was never placed for want of it can be placed.
    val context = LocalContext.current
    var microphoneAllowed by remember(current) { mutableStateOf(false) }
    LifecycleResumeEffect(current) {
        microphoneAllowed = context.holds(CallPermissions.MICROPHONE)
        if (current.microphone.value != MicrophoneAccess.GRANTED && microphoneAllowed) current.microphonePermission(true)
        onPauseOrDispose {}
    }

    // Observed, not read once: the id can arrive with nothing else about the call changing.
    val id by current.callIdFlow.collectAsStateWithLifecycle()
    val safety = rememberCallSafety(id)
    val replied = rememberSaveable(id) { mutableStateOf<String?>(null) }
    val config by LocalAppGraph.current.config.config.collectAsStateWithLifecycle()
    val state = rememberCallScreenState(current, safety.done).copy(
        replied = replied.value,
        microphoneAllowed = microphoneAllowed,
        offered = config?.calls?.callBack(current.kind) == current.kind,
    )
    val room = current.room as? LiveKitRoom
    val none = remember { MutableStateFlow<io.livekit.android.room.track.VideoTrack?>(null) }
    val remote by (room?.remoteVideo ?: none).collectAsStateWithLifecycle()
    val local by (room?.localVideo ?: none).collectAsStateWithLifecycle()
    val actions = rememberCallActions(current, calls, hooks, safety, replied)
    CallFelt(state.phase, placedHere = !state.incoming)

    // The picture-in-picture window: a video call placed or answered and not over.
    val pip = hooks?.pictureInPicture
    val aspect = rememberVideoAspect(remote)
    val pictures = CallPictures(theirs = rememberTrackPicture(remote, room, seen = aspect != null), own = rememberTrackPicture(local, room))
    val windowed = state.video && !state.ringingHere && !state.phase.isOver
    // The screen turning re-measures where the window grows from.
    val screen = LocalWindowInfo.current.containerSize
    LaunchedEffect(pip, windowed, aspect, state.muted, state.phase is CallPhase.Live, screen) {
        // The window cannot ask for a permission, but one allowed in the settings meanwhile is taken.
        pip?.onMute = { current.pressMute(microphoneHeld = context.holds(CallPermissions.MICROPHONE)) }
        pip?.onHangUp = current::hangUp
        pip?.onRestored = controller::expand
        pip?.update(if (windowed) CallPictureInPicture.Spec(aspect ?: VOICE_PIP_ASPECT, state.muted, state.phase is CallPhase.Live) else null)
    }
    // Neither the window nor the bubble asks a report or a block: a sheet left open there is closed.
    val away = pip?.inWindow == true || minimised
    LaunchedEffect(away) { if (away) safety.sheet = null }
    if (pip?.inWindow == true) {
        PipCallView(state, pictures.theirs)
        LaunchedEffect(state.phase.isOver) { if (state.phase.isOver) pip.close() }
        return
    }

    if (minimised) {
        FloatingCallBubble(state, pictures.theirs, onOpen = controller::expand)
        return
    }
    // The call is dark in every template: light bar icons while it covers the app.
    SystemBarsOverride(BarIcons(lightStatus = true, lightNavigation = true))
    BackHandler {
        when {
            state.ringingHere -> actions.decline()
            state.phase.isOver -> controller.dismiss()
            // The bubble leaves the rest of the app on screen: unlocked first.
            else -> actions.unlockThen(then = controller::minimise)
        }
    }
    // It opens over whatever is being touched: a tap meant for that answers nobody.
    CallScreen(state, actions, Modifier.takesNoHurriedTap(Unit, opening = true), pictures, current.room.voice)
    val graph = LocalAppGraph.current
    CallSafetySheets(
        session = current,
        safety = safety,
        catalog = config?.catalog ?: Catalog(),
        scope = graph.appScope,
        hold = controller::holdEnded,
        release = controller::releaseEnded,
        report = { peer, callId, reason, details, block -> graph.chat.sync.reportCall(peer.conversationId, callId, peer.peerId, reason, details, block) },
        block = { peer -> graph.chat.sync.blockFromCall(peer.conversationId, peer.peerId) },
        silenceRing = calls::silenceRing,
    )
}

/** Which of report and block is being asked over the call screen. */
internal enum class CallSafetySheet { Report, Block }

/** What came of a report or block from a call, said over its buttons for a moment. */
internal enum class CallSafetyDone { Reported, ReportedBlocked, Blocked, Offline, Failed }

internal const val SAFETY_TOAST_MS = 3_000L

@Composable
private fun callSafetyText(done: CallSafetyDone?, name: String): String? = when (done) {
    null -> null
    CallSafetyDone.Reported -> brandString(R.string.report_sent)
    CallSafetyDone.ReportedBlocked -> brandString(R.string.report_sent_blocked)
    CallSafetyDone.Blocked -> brandString(R.string.deck_blocked, isolate(name.ifBlank { brandString(R.string.call_peer_fallback) }))
    CallSafetyDone.Offline -> brandString(R.string.error_offline)
    CallSafetyDone.Failed -> brandString(R.string.error_generic)
}

/**
 * Report and block over one call's screen: the unlock it waits for
 * ([asking]), the sheet being asked ([sheet]), its request on its way
 * ([sending]) and what came of it ([done], said for the toast's time).
 * [busy] while any of them lasts.
 */
@Stable
internal class CallSafety(sheet: MutableState<CallSafetySheet?>, done: MutableState<CallSafetyDone?>) {
    var sheet by sheet
    var done by done
    var asking by mutableStateOf(false)
    var sending by mutableStateOf(false)
    val busy: Boolean get() = asking || sheet != null || sending || done != null

    /**
     * Asks [which] once the phone is unlocked ([unlock] runs its first
     * argument then, its second when the unlock is cancelled). One at a time:
     * nothing while another is being asked or sent.
     */
    fun ask(which: CallSafetySheet, unlock: (then: () -> Unit, onCancel: () -> Unit) -> Unit) {
        if (asking || sheet != null || sending) return
        asking = true
        unlock(
            {
                sheet = which
                asking = false
            },
            { asking = false },
        )
    }
}

/**
 * The call's [CallSafety]: the sheet and the result outlive the activity
 * being made again, an unlock or a request on its way does not. The result
 * is said for [toastMs].
 */
@Composable
internal fun rememberCallSafety(callId: Id?, toastMs: Long = recommendedToastMillis()): CallSafety {
    val sheet = rememberSaveable(callId) { mutableStateOf<CallSafetySheet?>(null) }
    val done = rememberSaveable(callId) { mutableStateOf<CallSafetyDone?>(null) }
    val safety = remember(sheet, done) { CallSafety(sheet, done) }
    LaunchedEffect(safety.done) {
        if (safety.done != null) {
            delay(toastMs)
            safety.done = null
        }
    }
    return safety
}

/** [SAFETY_TOAST_MS] as the accessibility settings would have a text stay. */
@Composable
internal fun recommendedToastMillis(): Long {
    val context = LocalContext.current
    return remember(context) { context.recommendedMillis(SAFETY_TOAST_MS) }
}

/**
 * How long a text that leaves by itself after [millis] stays for this
 * phone's reader, with something to press in it if [controls]: longer where
 * the accessibility settings ask for it (Android 10+).
 */
internal fun Context.recommendedMillis(millis: Long, controls: Boolean = false): Long {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return millis
    val manager = getSystemService(AccessibilityManager::class.java) ?: return millis
    val pressed = if (controls) AccessibilityManager.FLAG_CONTENT_CONTROLS else 0
    return manager.getRecommendedTimeoutMillis(millis.toInt(), AccessibilityManager.FLAG_CONTENT_TEXT or pressed).toLong()
}

/**
 * The call's window over the lock screen ([showOverLockScreen]): turned off
 * once there is no call, the call is in the bubble or it is over, so neither
 * the app nor an ended call ever sits over the keyguard. Only a ring turns it
 * on ([CallActivityHooks]).
 */
@Composable
internal fun LockScreenRule(session: MatchCallSession?, minimised: Boolean, showOverLockScreen: (Boolean) -> Unit) {
    val ended = session != null && session.phase.collectAsStateWithLifecycle().value.isOver
    val off = session == null || minimised || ended
    val show by rememberUpdatedState(showOverLockScreen)
    LaunchedEffect(off) { if (off) show(false) }
}

/**
 * What becomes of a call without a touch here is felt, on its page, in the
 * bubble and in the window alike: whoever has the phone at the ear sees
 * nothing of it. What the call was already as this began is no news.
 */
@Composable
internal fun CallFelt(phase: CallPhase, placedHere: Boolean) {
    val haptics = rememberHaptics()
    val was = remember { arrayOf(phase) }
    LaunchedEffect(phase) {
        feltAs(was[0], phase, placedHere)?.let { haptics(it) }
        was[0] = phase
    }
}

/**
 * How the step from [before] to [now] is felt: the two are connected, or it
 * is over and nobody here ended it. Null where there is nothing to feel; a
 * ring that stops has shaken the phone enough.
 */
internal fun feltAs(before: CallPhase, now: CallPhase, placedHere: Boolean): Touch? = when {
    now is CallPhase.Live && before !is CallPhase.Live -> Touch.Success
    now is CallPhase.Ended && !before.isOver && now.end != CallEnd.HUNG_UP && (placedHere || before is CallPhase.Live) -> Touch.Refuse
    else -> null
}

/**
 * The report sheet ([ReportContext.Call][app.core.model.ReportContext.Call]
 * with the call's id, through [report]) and the block question ([block]),
 * over the call screen. While [CallSafety.busy] the ended screen is held
 * ([hold], [CallController.holdEnded]); [release] comes once that is over or
 * when this leaves the screen (the window, the bubble, the activity made
 * again). A block, alone or with the report, ends a call still on. The
 * requests run in [scope], which outlives the screen.
 */
@Composable
internal fun CallSafetySheets(
    session: MatchCallSession,
    safety: CallSafety,
    catalog: Catalog,
    scope: CoroutineScope,
    hold: () -> Unit,
    release: () -> Unit,
    report: suspend (peer: CallPeer, callId: Id, reason: ReportReason, details: String?, block: Boolean) -> Result<*>,
    block: suspend (peer: CallPeer) -> Result<*>,
    silenceRing: (Id) -> Unit,
) {
    val holdNow by rememberUpdatedState(hold)
    val releaseNow by rememberUpdatedState(release)
    val busy = safety.busy
    DisposableEffect(session, busy) {
        if (busy) holdNow()
        onDispose { if (busy) releaseNow() }
    }
    val open = safety.sheet ?: return
    val peer by session.peer.collectAsStateWithLifecycle()
    val callId = session.callIdFlow.collectAsStateWithLifecycle().value ?: return
    val name = peer.name.ifBlank { brandString(R.string.call_peer_fallback) }
    val reportNow by rememberUpdatedState(report)
    val blockNow by rememberUpdatedState(block)
    fun close() {
        safety.sheet = null
    }
    // One request at a time. The result is said before the request counts as done, so the screen is held from the
    // press to the end of it.
    fun send(request: suspend (CallPeer) -> CallSafetyDone) {
        if (safety.sending) return
        val who = peer
        safety.sending = true
        close()
        scope.launch {
            safety.done = request(who)
            safety.sending = false
        }
    }
    // A block asked during an incoming ring quiets it before anything is sent.
    fun silenceIfRinging() {
        if (session.direction == MatchCallSession.Direction.INCOMING && session.phase.value == CallPhase.Ringing) silenceRing(callId)
    }
    // Blocked: nothing left to report or block on this call, and a call still on ends.
    fun blocked() {
        session.peerBlocked()
        if (!session.phase.value.isOver) session.hangUp()
    }
    fun failure(e: Throwable?): CallSafetyDone = if (e is ApiError.Network) CallSafetyDone.Offline else CallSafetyDone.Failed
    when (open) {
        CallSafetySheet.Report -> ReportSheet(
            name = name,
            catalog = catalog,
            withMessage = false,
            onDismiss = ::close,
            onSend = { reason, details, alsoBlock ->
                if (alsoBlock && !safety.sending) silenceIfRinging()
                send { who ->
                    val sent = reportNow(who, callId, reason, details, alsoBlock)
                    if (sent.isSuccess && alsoBlock) blocked()
                    when {
                        sent.isFailure -> failure(sent.exceptionOrNull())
                        alsoBlock -> CallSafetyDone.ReportedBlocked
                        else -> CallSafetyDone.Reported
                    }
                }
            },
            evidenceNote = brandString(R.string.call_report_note),
        )
        CallSafetySheet.Block -> AppDialog(
            title = brandString(R.string.chat_block_title, isolate(name)),
            body = brandString(R.string.chat_block_body),
            confirm = brandString(R.string.chat_block),
            onConfirm = {
                if (!safety.sending) silenceIfRinging()
                send { who ->
                    val done = blockNow(who)
                    if (done.isSuccess) blocked()
                    if (done.isSuccess) CallSafetyDone.Blocked else failure(done.exceptionOrNull())
                }
            },
            dismiss = brandString(R.string.action_cancel),
            onDismiss = ::close,
        )
    }
}

/** The session's flows as one state for the screen. */
@Composable
internal fun rememberCallScreenState(session: MatchCallSession, done: CallSafetyDone? = null): CallScreenState {
    val phase by session.phase.collectAsStateWithLifecycle()
    val callId by session.callIdFlow.collectAsStateWithLifecycle()
    val peer by session.peer.collectAsStateWithLifecycle()
    val muted by session.muted.collectAsStateWithLifecycle()
    val cameraOn by session.cameraOn.collectAsStateWithLifecycle()
    val frontCamera by session.frontCamera.collectAsStateWithLifecycle()
    val speakerOn by session.speakerOn.collectAsStateWithLifecycle()
    val routes by session.room.audioRoutes.collectAsStateWithLifecycle()
    val relayWarning by session.relayWarning.collectAsStateWithLifecycle()
    val degraded by session.degraded.collectAsStateWithLifecycle()
    val weak by session.weakNetwork.collectAsStateWithLifecycle()
    val onHold by session.onHold.collectAsStateWithLifecycle()
    val talked by session.talked.collectAsStateWithLifecycle()
    return CallScreenState(
        phase = phase,
        incoming = session.direction == MatchCallSession.Direction.INCOMING,
        kind = session.kind,
        peer = peer,
        muted = muted,
        cameraOn = cameraOn,
        frontCamera = frontCamera,
        speakerOn = speakerOn,
        routes = routes,
        relayWarning = relayWarning,
        degraded = degraded,
        weakNetwork = weak,
        onHold = onHold,
        safety = callId != null && peer.reportable,
        toast = callSafetyText(done, peer.name),
        talked = talked,
    )
}

/** The screen's actions, plus the unlock that leaving the call screen for the app goes through. */
private interface HostCallActions : CallScreenActions {
    /** Runs [then] with the phone unlocked; [onCancel] when the unlock is cancelled. */
    fun unlockThen(onCancel: () -> Unit = {}, then: () -> Unit)
}

@Composable
private fun rememberCallActions(
    session: MatchCallSession,
    calls: CallGraph,
    hooks: CallActivityHooks?,
    safety: CallSafety,
    replied: MutableState<String?>,
): HostCallActions {
    val context = LocalContext.current
    val controller = calls.controller
    val graph = LocalAppGraph.current
    val links = graph.push.links
    val hold = { hooks?.pictureInPicture?.holdForPermission() ?: Unit }
    val toggleMic = rememberPermissionToggle(
        CallPermissions.MICROPHONE,
        asksWhen = { session.muted.value },
        beforeAsk = hold,
        // Answered before the microphone was allowed: allowing it is what turns it on.
        toggle = { session.pressMute(microphoneHeld = context.holds(CallPermissions.MICROPHONE)) },
        onRefused = { session.microphonePermission(false) },
    )
    val toggleCamera = rememberPermissionToggle(CallPermissions.CAMERA, asksWhen = { !session.cameraOn.value }, beforeAsk = hold, toggle = session::toggleCamera)
    return remember(session, toggleMic, toggleCamera, links, hooks, safety, replied) {
        object : HostCallActions {
            override fun unlockThen(onCancel: () -> Unit, then: () -> Unit) {
                if (hooks != null) hooks.unlockThen(onCancel, then) else then()
            }

            override fun answer() = answerWith(true)
            override fun answerVoiceOnly() = answerWith(false)

            private fun answerWith(video: Boolean) {
                // Pressed: the ring stops and the accept is sent at once, before any permission dialog. The hold is
                // taken now, before the answered video call's window would turn auto-enter on under that dialog.
                session.callId?.let(calls::silenceRing)
                if (controller.requestAnswer(withVideo = video) != null) hold()
            }

            override fun decline() {
                session.callId?.let(calls::silenceRing)
                session.hangUp()
                controller.dismiss()
            }

            override fun hangUp() = session.hangUp()
            override fun toggleMute() = toggleMic()
            override fun toggleCamera() = toggleCamera()
            override fun switchCamera() = session.switchCamera()
            override fun toggleSpeaker() = session.toggleSpeaker()
            override fun selectRoute(route: AudioRoute) = session.selectRoute(route)
            override fun minimise() = controller.minimise()
            override fun done() = controller.dismiss()
            override fun retry() = controller.retry()
            override fun openSettings() {
                // Not the person leaving the call: no window for it (Android 12+ would enter one as the settings
                // open), so Back from the settings comes to the call screen, whose resume takes what was allowed.
                if (!session.phase.value.isOver) hold()
                openAppSettings(context)
            }

            override fun message() {
                fun ringing() = session.direction == MatchCallSession.Direction.INCOMING && session.phase.value == CallPhase.Ringing
                // The ring goes quiet while the phone is being unlocked.
                if (ringing()) session.callId?.let(calls::silenceRing)
                // The chat is the rest of the app: never over the lock screen.
                unlockThen {
                    val conversationId = session.peer.value.conversationId
                    when {
                        ringing() -> decline()
                        session.phase.value.isOver -> controller.dismiss()
                        else -> controller.minimise()
                    }
                    if (conversationId.isNotBlank()) links.open(OpenTarget.Thread(conversationId))
                }
            }

            override fun reply(text: String) {
                // One answer, however often it is pressed while the sheet goes.
                if (replied.value != null) return
                val conversationId = session.peer.value.conversationId
                session.callId?.let(calls::silenceRing)
                // The chat's own outbox: it goes out as any message of theirs, once there is a network.
                if (conversationId.isNotBlank()) {
                    graph.appScope.launch { graph.chat.sync.send(conversationId, text) }
                    replied.value = text
                }
                session.hangUp()
            }

            override fun safety() = unlockThen {
                if (session.phase.value.isOver) controller.dismiss() else controller.minimise()
                links.open(OpenTarget.Safety)
            }

            override fun seePlans() {
                controller.dismiss()
                graph.paywall.plans(PaywallEntry.GENERAL)
            }

            override fun hold(on: Boolean) = if (on) controller.holdEnded() else if (!safety.busy) controller.releaseEnded() else Unit

            override fun report() = askSafety(CallSafetySheet.Report)
            override fun block() = askSafety(CallSafetySheet.Block)

            // Report and block are asked of whoever holds the phone unlocked; the ended screen waits for them, the
            // unlock included ([CallSafetySheets] holds it while the safety is busy).
            private fun askSafety(sheet: CallSafetySheet) {
                if (session.callId == null || !session.peer.value.reportable) return
                safety.ask(sheet) { then, cancel -> unlockThen(cancel, then) }
            }
        }
    }
}

/**
 * Asks for what the pending request needs (the microphone, the camera for
 * video; never Bluetooth). Placing says first what it is for
 * ([CallPermissionSheet]), asks before anybody is rung, and without the
 * microphone rings nobody. Answering has sent the accept already
 * ([CallController.requestAnswer]) and asks while the call connects: the
 * other person is waiting, so the phone's own question comes at once, and a
 * refused microphone leaves the call muted, with the screen saying so.
 */
@Composable
private fun CallPermissionFlow(calls: CallGraph, hooks: CallActivityHooks?) {
    val context = LocalContext.current
    val controller = calls.controller
    val pending by controller.pending.collectAsStateWithLifecycle()
    fun granted(permission: String) = context.holds(permission)
    fun proceed(request: CallRequest, results: Map<String, Boolean>) {
        when (request) {
            is CallRequest.Place -> {
                val got = CallPermissions.outcome(results, ::granted)
                controller.place(request.peer, request.kind, microphone = got.microphone, camera = got.camera)
            }
            is CallRequest.Grant -> controller.permissionsAnswered(request, results)
        }
    }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
        controller.pending.value?.let { proceed(it, results) }
    }
    fun ask(request: CallRequest, missing: List<String>) {
        hooks?.pictureInPicture?.holdForPermission()
        runCatching { launcher.launch(missing.toTypedArray()) }.onFailure { proceed(request, emptyMap()) }
    }
    val missing = remember(pending) { pending?.let { CallPermissions.missing(it.needs, ::granted) }.orEmpty() }
    LaunchedEffect(pending) {
        val request = pending ?: return@LaunchedEffect
        if (missing.isEmpty()) proceed(request, emptyMap()) else if (request is CallRequest.Grant) ask(request, missing)
    }
    val place = pending as? CallRequest.Place ?: return
    // Turned off by the panel while it waited: the phone is not asked, and nobody is called.
    val config by LocalAppGraph.current.config.config.collectAsStateWithLifecycle()
    val off = config?.calls?.callBack(place.kind) != place.kind
    LaunchedEffect(off) { if (off) controller.clearPending() }
    val need = CallNeed.of(missing)?.takeUnless { off } ?: return
    // The phone's question is up (this outlives the activity being made again under it): the sheet has done its part.
    var asked by rememberSaveable(place) { mutableStateOf(false) }
    if (asked) return
    CallPermissionSheet(
        need,
        onAgree = {
            asked = true
            ask(place, missing)
        },
        onDismiss = controller::clearPending,
    )
}

/**
 * A call control that needs [permission] in one direction ([asksWhen]):
 * asked for first when missing, then the toggle ([onRefused] when it is
 * refused). The other direction asks nothing.
 */
@Composable
private fun rememberPermissionToggle(
    permission: String,
    asksWhen: () -> Boolean,
    beforeAsk: () -> Unit,
    toggle: () -> Unit,
    onRefused: () -> Unit = {},
): () -> Unit {
    val context = LocalContext.current
    val currentToggle by rememberUpdatedState(toggle)
    val currentAsks by rememberUpdatedState(asksWhen)
    val currentBefore by rememberUpdatedState(beforeAsk)
    val currentRefused by rememberUpdatedState(onRefused)
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted -> if (granted) currentToggle() else currentRefused() }
    return remember(context, permission) {
        {
            val granted = context.holds(permission)
            if (currentAsks() && !granted) {
                // The dialog is not the person leaving the app: no window for it.
                currentBefore()
                ask.launch(permission)
            } else {
                currentToggle()
            }
        }
    }
}

/** Whether this app holds the runtime [permission]. */
private fun Context.holds(permission: String): Boolean =
    ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

/** The app's page in the phone's settings, where a refused permission can be allowed. */
internal fun openAppSettings(context: Context) {
    val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { context.startActivity(intent) }
}

/** The settings page that lets this app ring full screen (Android 14+), else the app's notification settings. */
internal fun openFullScreenSettings(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        // Android 7 has no notification settings page of its own: the app's page.
        openNotificationSettings(context)
        return
    }
    val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.fromParts("package", context.packageName, null))
    // A phone without that page (some vendors leave it out): the notification settings, never a dead button.
    if (runCatching { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isFailure) openNotificationSettings(context)
}
