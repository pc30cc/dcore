package app.core.feature.call

import android.content.Context
import android.os.PowerManager
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.add
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.i18n.AppLanguage
import app.core.i18n.Digits
import app.core.i18n.brandString
import app.core.model.CallKind
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.PhotoToast
import app.core.ui.components.glassSource
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.icons.AppIcons
import app.core.ui.theme.CallPalette
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import java.time.Instant

/** Everything the call screen draws, from the session's flows (or a test). */
data class CallScreenState(
    val phase: CallPhase,
    val incoming: Boolean,
    val kind: CallKind,
    val peer: CallPeer,
    val muted: Boolean = false,
    val cameraOn: Boolean = false,
    val frontCamera: Boolean = true,
    val speakerOn: Boolean = false,
    val routes: AudioRoutes = AudioRoutes(),
    val relayWarning: Boolean = false,
    val degraded: CallDegradation? = null,
    val weakNetwork: Boolean = false,
    val onHold: Boolean = false,
    /** Report and block are offered: the call has an id and a conversation. */
    val safety: Boolean = false,
    /** A short line over the buttons (a report sent, a block done or failed). */
    val toast: String? = null,
    /** How long the two talked, in seconds, once a call that was on is over. */
    val talked: Long? = null,
    /** The short answer that was sent instead of picking up. */
    val replied: String? = null,
    /** The phone allows this app the microphone: a call that ended for want of it can be placed. */
    val microphoneAllowed: Boolean = false,
    /** Calls of this kind can be placed: turned off meanwhile, none is offered again. */
    val offered: Boolean = true,
) {
    val ringingHere: Boolean get() = incoming && phase == CallPhase.Ringing
    val video: Boolean get() = kind == CallKind.Video

    /** The two hear each other: the clock runs. */
    val connected: Boolean get() = phase is CallPhase.Live && !phase.reconnecting && !phase.peerAway

    /** The menu with report and block: while the call is not over. */
    val showsMenu: Boolean get() = safety && !phase.isOver
}

/** What the call screen's buttons do. */
interface CallScreenActions {
    fun answer()
    fun answerVoiceOnly()
    fun decline()
    fun hangUp()
    fun toggleMute()
    fun toggleCamera()
    fun switchCamera()
    fun toggleSpeaker()
    fun selectRoute(route: AudioRoute)
    fun minimise()
    fun done()
    fun retry()
    fun openSettings()

    /** The chat with this person: the call goes on in its bubble (or, ringing, is declined first). */
    fun message()

    /** Ringing here: [text] goes to the chat and the call is declined. */
    fun reply(text: String) {}

    /** Report the other person on this call. */
    fun report() {}

    /** Block the other person (asked first). */
    fun block() {}

    /** The safety page: the call goes on in its bubble. */
    fun safety() {}

    /** The subscriptions, where the plan does not give calls. */
    fun seePlans() {}

    /** Whether a finger is on the page of a call that is over: it does not close under one. */
    fun hold(on: Boolean) {}
}

/**
 * A call, from "Calling…" (or an incoming call) to its end, voice or video;
 * the same in every template.
 *
 * The other person fills it: their photo as a soft light ([CallGround]) with
 * their face in its rings in the middle ([FacePage]), or their picture edge
 * to edge under the name and the time, this phone's own in a card in a corner
 * ([SelfView]). Ringing here: «با یه پیام جواب بده», then decline (left),
 * voice only and answer (right). Otherwise one capsule of glass with every
 * button and its word, hang up in the middle ([CallCapsule]); over a picture
 * the name and the buttons go after a few seconds and come back on a tap
 * ([VideoChrome]). Once over, the same page says how it ended and what can be
 * done, and goes on a tap where nothing is left to do.
 *
 * With [CallScreenState.safety], «بیشتر» opens report, block and the safety
 * page while the call is on, and the page of its end has the first two as
 * links. [voice] is the other person's, 0 to 1 ([CallRoom.voice]).
 */
@Composable
fun CallScreen(
    state: CallScreenState,
    actions: CallScreenActions,
    modifier: Modifier = Modifier,
    pictures: CallPictures = CallPictures(),
    voice: StateFlow<Float> = Quiet,
    now: () -> Instant = Instant::now,
) {
    val phase = state.phase
    StaysAwake(state.video && !phase.isOver)
    ProximityScreenOff(active = !state.video && !state.speakerOn && !state.routes.hasHeadset && !phase.isOver && !state.ringingHere)

    val own = pictures.own?.takeIf { state.cameraOn && !phase.isOver }
    var swapped by rememberStageSwap(own?.key)
    val stage = CallStage.of(
        remote = pictures.theirs?.takeUnless { phase.isOver },
        // A phone sends its camera's picture as the camera saw it.
        remoteMirror = false,
        own = own,
        // A front camera's own preview is a mirror; the back camera's is not.
        ownMirror = state.frontCamera,
        swapped = swapped,
    )
    val big = stage.big

    // Kept through a new text size, theme or language: the call goes on, and so does what was being chosen.
    var asked by rememberSaveable { mutableStateOf<CallSheet?>(null) }
    val sheet = asked?.takeIf(state::offers)
    // What a sheet is about is over: the sheet goes, and its Back with it.
    LaunchedEffect(sheet) { asked = sheet }
    BackHandler(enabled = sheet != null) { asked = null }

    val touchExploration = rememberTouchExploration()
    val chrome = rememberVideoChrome(
        mayGo = big != null && state.connected && sheet == null && state.toast == null && state.degraded == null && !state.onHold && !touchExploration,
        seconds = rememberControl(AppControls.CallVideoButtons),
    )
    val rings = when {
        phase.isOver || (phase is CallPhase.Live && (!state.connected || big != null)) -> Rings.Still
        phase is CallPhase.Live -> Rings.Voice
        else -> Rings.Ringing
    }
    val beat = rememberCallBeat(rings, voice)
    // Glass over the ground, which stands still; over a moving picture the same shapes are plain smoke.
    val ground = rememberGlassBackdrop()
    val glass = ground.takeIf { big == null }

    var fetched by remember(state.peer.photoUrl) { mutableStateOf(false) }
    var screenTop by remember { mutableFloatStateOf(0f) }
    var topBarBottom by remember { mutableFloatStateOf(0f) }
    var footTop by remember { mutableFloatStateOf(Float.MAX_VALUE) }
    Box(
        modifier
            .fillMaxSize()
            .background(CallPalette.stage)
            .takesNoHurriedTap(Triple(state.moment, sheet, chrome.returns))
            .keeps(chrome)
            .then(if (state.closesByItself) Modifier.goesOnTap(actions) else Modifier)
            .onGloballyPositioned { screenTop = it.boundsInRoot().top }
            .testTag(CallTags.SCREEN),
    ) {
        if (!covers(big)) CallGround(state.peer.photoUrl.takeIf { fetched }, state.peer.blurhash, Modifier.glassSource(ground))
        if (big != null) {
            StageView(big, Modifier.fillMaxSize().testTag(CallTags.PICTURE))
            Chrome(chrome.shown, Modifier.fillMaxSize()) { VideoScrims() }
            if (chrome.mayGo) PictureTap(chrome)
        }
        Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
            // The buttons never shrink: the person above them takes what is left, and scrolls on a short screen.
            Box(Modifier.weight(1f).fillMaxWidth()) {
                // Their camera goes on or off: the person melts into the picture, and back.
                Chrome(big == null, Modifier.fillMaxSize()) {
                    FacePage(state, now, beat, rings, taken = if (stage.hasCard) CallLayout.topBar + SelfViewRoom else 0.dp, onFetched = { fetched = true }, onOpenSettings = actions::openSettings)
                }
            }
            Foot(state, actions, beat, chrome.shown, glass, onAsk = { asked = it }, modifier = Modifier.onGloballyPositioned { footTop = it.boundsInRoot().top })
        }
        TopBar(state, actions, now, overPicture = big != null, ownCard = stage.hasCard && !stage.swapped, shown = chrome.shown, onAsk = { asked = it }, modifier = Modifier.onGloballyPositioned { topBarBottom = it.boundsInRoot().bottom })
        if (stage.hasCard && footTop != Float.MAX_VALUE) {
            SelfView(
                areaTop = topBarBottom - screenTop,
                areaBottom = footTop - screenTop,
                peerName = state.peer.name,
                swapped = stage.swapped,
                onSwap = { swapped = !swapped },
                lens = state.frontCamera.takeUnless { stage.swapped },
            ) {
                StageCardContent(stage.small) { size -> CallFace(state.peer, size) }
                if (state.muted && !stage.swapped) MutedMark(Modifier.align(Alignment.BottomStart).padding(CallLayout.markGap))
            }
        }
        CallSheets(state, sheet, actions, glass, onClose = { asked = null })
    }
}

/** Which sheets the call has room for as it stands. */
private fun CallScreenState.offers(sheet: CallSheet): Boolean = when (sheet) {
    CallSheet.Routes -> !phase.isOver
    CallSheet.Menu -> showsMenu
    CallSheet.Reply -> ringingHere
}

/** Over, with nothing left to do about it: the page goes by itself, and on a tap. */
private val CallScreenState.closesByItself: Boolean get() = (phase as? CallPhase.Ended)?.end in CallController.CLOSES_BY_ITSELF

/**
 * Above everything on the page: over a picture the name, the time and what
 * should be known; in the corners «بیشتر», where the sound goes when the
 * capsule has no room for it, and the way out of a call that is over.
 */
@Composable
private fun TopBar(state: CallScreenState, actions: CallScreenActions, now: () -> Instant, overPicture: Boolean, ownCard: Boolean, shown: Boolean, onAsk: (CallSheet) -> Unit, modifier: Modifier) {
    Box(modifier.fillMaxWidth().windowInsetsPadding(topInsets()).heightIn(min = CallLayout.topBar)) {
        if (overPicture) VideoHeader(state, now, shown, mutedElsewhere = ownCard, actions::openSettings)
        Chrome(shown, Modifier.fillMaxWidth()) {
            val look = if (overPicture) DiscLook.Smoke else DiscLook.Quiet
            Row(Modifier.fillMaxWidth().padding(horizontal = CallLayout.corner), horizontalArrangement = Arrangement.SpaceBetween) {
                Box(Modifier.size(ControlLayout.target)) {
                    if (state.phase.isOver) {
                        CallDisc(AppIcons.Close, brandString(R.string.call_action_done), CallTags.HANG_UP, actions::done, look = look, size = CallLayout.cornerDisc)
                    } else if (state.video && state.cameraOn && state.routes.hasHeadset && !state.ringingHere) {
                        CallDisc(routeIcon(state.routes.selected), brandString(R.string.call_route_title), CallTags.AUDIO, { onAsk(CallSheet.Routes) }, look = look, size = CallLayout.cornerDisc)
                    }
                }
                Box(Modifier.size(ControlLayout.target)) {
                    if (state.showsMenu && (state.video || state.ringingHere)) MenuDisc(onAsk, CallLayout.cornerDisc, look)
                }
            }
        }
    }
}

/** «بیشتر»: TalkBack says what is behind it. */
@Composable
private fun MenuDisc(onAsk: (CallSheet) -> Unit, size: Dp, look: DiscLook = DiscLook.Quiet) =
    CallDisc(AppIcons.More, brandString(R.string.profile_view_more), CallTags.MENU, { onAsk(CallSheet.Menu) }, look = look, size = size, onClickLabel = brandString(R.string.call_more_label))

/** The three moments of a call that have buttons of their own: it rings here, it is on, it is over. */
private enum class Moment { Rings, On, Over }

private val CallScreenState.moment: Moment
    get() = when {
        ringingHere -> Moment.Rings
        phase.isOver -> Moment.Over
        else -> Moment.On
    }

/**
 * Everything under the person: what came of a report, and the buttons of the
 * [Moment]. From one moment to the next the ones go and the others come in
 * their place; the person above goes to their new place by themselves.
 */
@Composable
private fun Foot(state: CallScreenState, actions: CallScreenActions, beat: CallBeat, shown: Boolean, glass: GlassBackdrop?, onAsk: (CallSheet) -> Unit, modifier: Modifier) {
    Column(
        modifier
            .fillMaxWidth()
            .windowInsetsPadding(WindowInsets.navigationBars.add(WindowInsets(bottom = CallLayout.foot))),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        state.toast?.let { toast ->
            PhotoToast(
                toast,
                maxLines = CallLayout.TOAST_LINES,
                modifier = Modifier
                    .padding(horizontal = CallLayout.gutter)
                    .padding(bottom = CallLayout.toastGap)
                    .semantics { liveRegion = LiveRegionMode.Polite }
                    .testTag(CallTags.TOAST),
            )
        }
        AnimatedContent(
            state,
            Modifier.fillMaxWidth(),
            transitionSpec = givesWay(),
            contentAlignment = Alignment.BottomCenter,
            contentKey = { it.moment },
            label = "callButtons",
        ) { at ->
            // The ones that go say what they said: [at] is the call as it was for them.
            val phase = at.phase
            when {
                at.ringingHere -> Column(Modifier.padding(bottom = CallLayout.ringLift), horizontalAlignment = Alignment.CenterHorizontally) {
                    ReplyPill({ onAsk(CallSheet.Reply) }, Modifier.padding(bottom = CallLayout.replyGap))
                    Box(Modifier.padding(horizontal = CallLayout.gutter)) {
                        IncomingCallButtons(at.video, beat, actions::decline, actions::answer, actions::answerVoiceOnly)
                    }
                }
                phase is CallPhase.Ended -> EndedActions(at, phase.end, actions, Modifier.padding(horizontal = CallLayout.endSide))
                else -> Chrome(shown, Modifier.fillMaxWidth()) {
                    Box(Modifier.fillMaxWidth().padding(horizontal = CallLayout.side), contentAlignment = Alignment.Center) { LiveControls(at, actions, glass, onAsk) }
                }
            }
        }
    }
}

/**
 * The capsule's buttons, start to end. A voice call: the loudspeaker (or,
 * with a headset, where the sound goes), the microphone, end, message, more.
 * A video call: flip, the microphone, end, the camera, message; with a
 * headset, where the sound goes takes the flip's place while there is no
 * camera to flip.
 */
@Composable
private fun LiveControls(state: CallScreenState, actions: CallScreenActions, glass: GlassBackdrop?, onAsk: (CallSheet) -> Unit) {
    val live = state.phase is CallPhase.Live
    val headset = state.routes.hasHeadset
    val sound = CallControl(brandString(R.string.call_word_sound)) { size ->
        CallDisc(routeIcon(state.routes.selected), brandString(R.string.call_route_title), CallTags.AUDIO, { onAsk(CallSheet.Routes) }, size = size)
    }
    // Mute works before the answer too: the call starts muted.
    val mic = CallControl(brandString(R.string.call_action_mic)) { size ->
        Switch(if (state.muted) AppIcons.MicOff else AppIcons.Mic, R.string.call_action_mic, CallTags.MUTE, on = !state.muted, enabled = !state.onHold, size, actions::toggleMute)
    }
    val end = CallControl(brandString(R.string.call_word_end)) { size ->
        CallDisc(AppIcons.PhoneDown, brandString(R.string.call_action_hang_up_full), CallTags.HANG_UP, actions::hangUp, look = DiscLook.End, size = size)
    }
    val message = CallControl(brandString(R.string.call_action_message)) { size ->
        CallDisc(AppIcons.Message, brandString(R.string.call_action_message), CallTags.MESSAGE, actions::message, size = size)
    }
    if (state.video) {
        val flip = CallControl(brandString(R.string.call_word_flip)) { size ->
            CallDisc(AppIcons.FlipCamera, brandString(R.string.call_action_flip_full), CallTags.FLIP, actions::switchCamera, size = size, enabled = live && state.cameraOn)
        }
        val camera = CallControl(brandString(R.string.call_action_camera)) { size ->
            Switch(if (state.cameraOn) AppIcons.Video else AppIcons.VideoOff, R.string.call_action_camera, CallTags.CAMERA, on = state.cameraOn, enabled = live, size, actions::toggleCamera)
        }
        CallCapsule(before = listOf(if (headset && !state.cameraOn) sound else flip, mic), end = end, after = listOf(camera, message), backdrop = glass)
    } else {
        // Chosen while it rings too: the call starts where it says.
        val speaker = CallControl(brandString(R.string.call_action_speaker)) { size ->
            Switch(AppIcons.Speaker, R.string.call_action_speaker, CallTags.SPEAKER, on = state.speakerOn, enabled = true, size, actions::toggleSpeaker)
        }
        val more = CallControl(brandString(R.string.call_word_more)) { size -> MenuDisc(onAsk, size) }
        // Its place is kept while the server has not named the call yet, so nothing moves as it does.
        val menu = if (state.showsMenu || state.phase == CallPhase.Placing) listOf(message, more.takeIf { state.showsMenu }) else listOf(message)
        CallCapsule(before = listOf(if (headset) sound else speaker, mic), end = end, after = menu, backdrop = glass)
    }
}

/** A button that is on or off, white while it is on; TalkBack hears a switch under a name that does not change. */
@Composable
private fun Switch(icon: ImageVector, label: Int, tag: String, on: Boolean, enabled: Boolean, size: Dp, onClick: () -> Unit) =
    CallDisc(icon, brandString(label), tag, onClick, look = if (on) DiscLook.On else DiscLook.Quiet, size = size, enabled = enabled, switchOn = on)

@Composable
private fun CallSheets(state: CallScreenState, sheet: CallSheet?, actions: CallScreenActions, glass: GlassBackdrop?, onClose: () -> Unit) {
    fun after(act: () -> Unit): () -> Unit = {
        onClose()
        act()
    }
    AudioRouteSheet(sheet == CallSheet.Routes, state.routes, glass, onSelect = { route -> after { actions.selectRoute(route) }() }, onDismiss = onClose)
    CallMenuSheet(
        sheet == CallSheet.Menu,
        name = peerName(state.peer.name),
        backdrop = glass,
        onReport = after(actions::report),
        onBlock = after(actions::block),
        // A ring has its own two answers first.
        onSafety = after(actions::safety).takeUnless { state.ringingHere },
        onDismiss = onClose,
    )
    ReplySheet(sheet == CallSheet.Reply, shortAnswers(), glass, onReply = { text -> after { actions.reply(text) }() }, onOwn = after(actions::message), onDismiss = onClose)
}

/** The short answers of «با یه پیام جواب بده»: the panel's, else the app's own. */
@Composable
internal fun shortAnswers(): List<String> = rememberControl(AppControls.CallReplies).ifEmpty {
    listOf(brandString(R.string.call_reply_1), brandString(R.string.call_reply_2), brandString(R.string.call_reply_3))
}

/** The whole picture: a tap on it takes the name and the buttons away, or brings them back. */
@Composable
private fun PictureTap(chrome: VideoChrome) {
    val label = brandString(if (chrome.shown) R.string.call_hide_buttons else R.string.call_show_buttons)
    Box(Modifier.fillMaxSize().clickable(interactionSource = null, indication = null, onClickLabel = label, onClick = chrome::toggle).testTag(CallTags.PICTURE_TAP))
}

/** Whether [picture] hides the ground: a moment after its first frame. Until then their photo stays under it, however slow the network. */
@Composable
private fun covers(picture: StagePicture<CallPicture>?): Boolean {
    val key = picture?.track?.key
    var covers by remember(key) { mutableStateOf(false) }
    val seen = picture?.track?.seen == true
    LaunchedEffect(key, seen) {
        if (!seen) return@LaunchedEffect
        delay(SETTLES_MS)
        covers = true
    }
    return covers
}

/** The page goes on a tap anywhere on it that is not a button's, and never under a finger. */
private fun Modifier.goesOnTap(actions: CallScreenActions): Modifier = pointerInput(actions) {
    awaitEachGesture {
        awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        var free = true
        actions.hold(true)
        try {
            do {
                val event = awaitPointerEvent(PointerEventPass.Final)
                // A button's press, a scroll or a cancelled touch is not a tap on the page.
                if (event.changes.any { it.isConsumed }) free = false
            } while (event.changes.any { it.pressed })
        } finally {
            actions.hold(false)
        }
        if (free) actions.done()
    }
}

/** A video call is watched, not touched: the phone stays awake. A voice call at the ear turns the screen off instead. */
@Composable
private fun StaysAwake(awake: Boolean) {
    val view = LocalView.current
    DisposableEffect(view, awake) {
        if (awake) view.keepScreenOn = true
        onDispose { if (awake) view.keepScreenOn = false }
    }
}

/** What the page keeps clear at its top, also where the phone names no status bar. */
@Composable
internal fun topInsets(): WindowInsets = WindowInsets.statusBars.union(WindowInsets(top = CallLayout.statusBar))

/** After its first frame a picture has this long to be on the glass before what is under it goes. */
private const val SETTLES_MS = 400L

/** The page's numbers. */
private object CallLayout {
    val statusBar = 24.dp
    val gutter = 20.dp

    /** The bar over the page and the round buttons in its corners. */
    val topBar = 52.dp
    val corner = 10.dp
    val cornerDisc = 44.dp
    val markGap = 8.dp

    /** The capsule from the sides, and everything at the foot from the navigation bar. */
    val side = 12.dp
    val endSide = 24.dp
    val foot = 16.dp

    /** A ring's two answers stand this much higher than the capsule. */
    val ringLift = 16.dp
    val replyGap = 34.dp
    val toastGap = 16.dp

    /** A result said over the buttons wraps this far (a long name, a large font), then ends in an ellipsis. */
    const val TOAST_LINES = 3
}

/** The language on screen, for the reader's digits. */
@Composable
internal fun rememberLanguage(): AppLanguage {
    val locale = LocalConfiguration.current.locales[0]
    return remember(locale) { AppLanguage.fromTag(locale?.toLanguageTag()) ?: AppLanguage.EN }
}

/**
 * The call's timer: `mm:ss` (m13 «۰۴:۱۲»), or `h:mm:ss` from an hour on, in
 * the reader's digits.
 */
fun callTimer(seconds: Long, language: AppLanguage): String {
    val total = seconds.coerceAtLeast(0)
    if (total >= 3600) return callDuration(total, language)
    return Digits.localize("%02d:%02d".format(java.util.Locale.ROOT, total / 60, total % 60), language)
}

/**
 * `m:ss`, or `h:mm:ss` from an hour on, in the reader's digits: the length
 * of a voice message.
 */
fun callDuration(seconds: Long, language: AppLanguage): String {
    val total = seconds.coerceAtLeast(0)
    val hours = total / 3600
    val minutes = (total % 3600) / 60
    val secs = total % 60
    val text = if (hours > 0) "%d:%02d:%02d".format(java.util.Locale.ROOT, hours, minutes, secs) else "%d:%02d".format(java.util.Locale.ROOT, minutes, secs)
    return Digits.localize(text, language)
}

/**
 * The screen off while the phone is at the ear on a voice call on the
 * earpiece: a cheek on the glass must not mute or hang up the call. The
 * platform's own proximity lock, held only while [active].
 */
@Composable
private fun ProximityScreenOff(active: Boolean) {
    val context = LocalContext.current
    DisposableEffect(context, active) {
        val lock = if (active) proximityLock(context)?.also { runCatching { it.acquire(PROXIMITY_MAX_MS) } } else null
        onDispose {
            lock?.let { held -> runCatching { if (held.isHeld) held.release(PowerManager.RELEASE_FLAG_WAIT_FOR_NO_PROXIMITY) } }
        }
    }
}

private fun proximityLock(context: Context): PowerManager.WakeLock? {
    val power = ContextCompat.getSystemService(context, PowerManager::class.java) ?: return null
    if (!power.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK)) return null
    return runCatching { power.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, PROXIMITY_TAG).apply { setReferenceCounted(false) } }.getOrNull()
}

/** For the system's diagnostics: what holds the lock, never who is on the call. */
private const val PROXIMITY_TAG = "app:call-proximity"

/** Longer than any call; released at its end. A bound so a lock is never held for ever. */
private const val PROXIMITY_MAX_MS = 4 * 60 * 60 * 1000L
