package app.core.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.feature.call.AudioRoute
import app.core.feature.call.AudioRoutes
import app.core.feature.call.CallBeat
import app.core.feature.call.CallDegradation
import app.core.feature.call.CallEnd
import app.core.feature.call.CallNeed
import app.core.feature.call.CallPeer
import app.core.feature.call.CallPermissionSheet
import app.core.feature.call.CallPhase
import app.core.feature.call.CallPicture
import app.core.feature.call.CallPictures
import app.core.feature.call.CallReadiness
import app.core.feature.call.CallScreen
import app.core.feature.call.CallScreenActions
import app.core.feature.call.CallScreenState
import app.core.feature.call.CallSettingsSheet
import app.core.feature.call.CallSettingsState
import app.core.feature.call.CallTags
import app.core.feature.call.FloatingCallBubble
import app.core.feature.call.PipCallView
import app.core.feature.call.RingedFace
import app.core.feature.call.Rings
import app.core.media.ImageLoading
import app.core.model.CallKind
import app.core.model.CallSwitches
import app.core.model.Photo
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import coil3.compose.AsyncImage
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/**
 * A call in every state a person can meet, page by page: ringing out and in,
 * talking, video with a still for each camera, the sheets over it, every end,
 * the small window and the bubble. In both templates, on the smallest phone,
 * with large text, and on a phone that may not blur.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp-xhdpi")
class CallTourTest : PictureTour() {

    override val part = "call"

    private var page by mutableStateOf<@Composable () -> Unit>({})
    private var turn by mutableStateOf(0)
    private var view: android.view.View? = null
    private val voice = MutableStateFlow(0f)

    // MARK: - The looks

    @Test fun light() = everything()
    @Test @Config(qualifiers = "+night") fun dark() = everything()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun smallPhone() = everything()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f) fun smallPhoneLargeText() = everything()
    @Test @Config(fontScale = 1.5f) fun largeText() = everything()

    private fun everything() {
        start()
        ringing()
        talking()
        video()
        ends()
        refusals()
        smaller()
        asks()
    }

    /** The rings on their way, moment by moment: while it rings, and around a voice from silence to loud. */
    @Test fun rings() {
        start()
        page("rings") {
            Column(Modifier.fillMaxSize().background(Color(0xFF241A38)), Arrangement.SpaceEvenly, Alignment.CenterHorizontally) {
                for (moment in listOf(0f, 0.45f, 0.9f, 1.35f).chunked(2)) Row(Modifier.fillMaxWidth(), Arrangement.SpaceEvenly) {
                    moment.forEach { at -> RingedFace(peer(HER), 100.dp, Rings.Ringing, CallBeat().apply { advance(at, 0f) }) }
                }
                for (level in listOf(0f, 0.12f, 0.45f, 1f).chunked(2)) Row(Modifier.fillMaxWidth(), Arrangement.SpaceEvenly) {
                    level.forEach { voice -> RingedFace(peer(HER), 100.dp, Rings.Voice, CallBeat().apply { hear(voice) }) }
                }
            }
        }
    }

    /** From one moment to the next, frame by frame: a ring is answered, the microphone goes off, their camera comes on, it ends. */
    @Test fun steps() {
        start()
        val ring = state(CallPhase.Ringing, incoming = true, kind = CallKind.Video)
        val on = live(CallKind.Video).copy(incoming = true)
        var shown by mutableStateOf(ring to CallPictures())
        page("steps-0-rings") { CallScreen(shown.first, NoActions, pictures = shown.second, voice = voice, now = NOW) }
        compose.mainClock.autoAdvance = false
        listOf(
            "answered" to (on to CallPictures()),
            "muted" to (on.copy(muted = true) to CallPictures()),
            "camera" to (on.copy(muted = true) to CallPictures(theirs = THEIRS)),
            "over" to (ended(CallEnd.PEER_ENDED, talked = 742).copy(incoming = true, kind = CallKind.Video) to CallPictures()),
        ).forEachIndexed { step, (name, next) ->
            compose.runOnUiThread { shown = next }
            for (at in listOf(48L, 96L, 160L, 400L)) {
                compose.mainClock.advanceTimeBy(if (at == 48L) 48L else if (at == 96L) 48L else if (at == 160L) 64L else 240L)
                write("steps-${step + 1}-$name-$at")
            }
            compose.mainClock.advanceTimeBy(1_000)
        }
        compose.mainClock.autoAdvance = true
    }

    /** Under a finger: a sheet half pulled away, and one's own picture on its way across. */
    @Test fun held() {
        start()
        call("held-ring", state(CallPhase.Ringing, incoming = true))
        tap(CallTags.REPLY, "held-sheet")
        drag(CallTags.REPLY_SHEET, Offset(0f, 90f), "held-sheet-pulled")
        call("held-video", live(CallKind.Video, camera = true), both)
        drag(CallTags.SELF_VIEW, Offset(150f, 210f), "held-own-picture")
    }

    /** A phone that may not blur: the ground is their photo's own soft colours. */
    @Test fun withoutBlur() {
        start(blur = false)
        call("no-blur-ring-in-voice", state(CallPhase.Ringing, incoming = true))
        call("no-blur-voice", live())
        call("no-blur-end", ended(CallEnd.PEER_ENDED, talked = 742))
    }

    /** Other people's light: a bright photo, a dark one, none at all. */
    @Test fun grounds() {
        start()
        for (id in listOf(BRIGHT, WARM, GREEN, DARK)) call("ground-$id", live(peer = peer(id)))
        call("ground-none", live(peer = CallPeer("c1", "مهسا")))
        call("ground-long-name", state(CallPhase.Ringing, incoming = true, kind = CallKind.Video, peer = peer(HER).copy(name = "سیده فاطمه‌زهرا نازنین")))
    }

    /** On its side: no photo, every button. */
    @Test @Config(qualifiers = "fa-w891dp-h411dp-land-xhdpi") fun onItsSide() {
        start()
        call("land-voice", live())
        call("land-ring-in", state(CallPhase.Ringing, incoming = true, kind = CallKind.Video))
        call("land-video", live(CallKind.Video, camera = true), both)
        call("land-end", ended(CallEnd.NO_ANSWER))
    }

    @Test @Config(qualifiers = "en-w411dp-h891dp-xhdpi") fun english() {
        start()
        call("en-ring-in-video", state(CallPhase.Ringing, incoming = true, kind = CallKind.Video))
        call("en-voice", live())
        call("en-video", live(CallKind.Video, camera = true), both)
        call("en-end", ended(CallEnd.PEER_ENDED, talked = 742))
    }

    // MARK: - The states

    private fun ringing() {
        call("ring-out-voice", state(CallPhase.Ringing))
        call("ring-out-video", state(CallPhase.Placing, kind = CallKind.Video, safety = false))
        call("ring-in-voice", state(CallPhase.Ringing, incoming = true))
        call("ring-in-video", state(CallPhase.Ringing, incoming = true, kind = CallKind.Video))
        tap(CallTags.REPLY, "reply-sheet")
        call("ring-in-muted-toast", state(CallPhase.Ringing, incoming = true).copy(toast = app.getString(R.string.error_offline)))
    }

    private fun talking() {
        call("voice-quiet", live())
        voice.value = 0.5f
        call("voice-loud", live().copy(speakerOn = true))
        voice.value = 0f
        call("voice-weak-muted", live().copy(muted = true, weakNetwork = true))
        call("voice-reconnecting", state(CallPhase.Live(SINCE, reconnecting = true)))
        call("voice-peer-away", state(CallPhase.Live(SINCE, peerAway = true)))
        call("voice-connecting-relay", state(CallPhase.Connecting).copy(relayWarning = true))
        call("voice-on-hold", live().copy(onHold = true, weakNetwork = true, muted = true))
        call("voice-refused-mic", live().copy(muted = true, degraded = CallDegradation.MICROPHONE_REFUSED))
        call("voice-refused-mic-weak", live().copy(muted = true, weakNetwork = true, degraded = CallDegradation.MICROPHONE_REFUSED))
        call("voice-headset", live().copy(routes = headset))
        tap(CallTags.AUDIO, "routes-sheet")
        call("voice-menu-before", live())
        tap(CallTags.MENU, "menu-sheet")
    }

    private fun video() {
        call("video-both", live(CallKind.Video, camera = true), both)
        compose.mainClock.advanceTimeBy(5_000)
        compose.waitForIdle()
        write("video-buttons-gone")
        call("video-weak-muted", live(CallKind.Video, camera = true).copy(muted = true, weakNetwork = true), both)
        call("video-headset", live(CallKind.Video, camera = true).copy(routes = headset), both)
        call("video-their-camera-off", live(CallKind.Video, camera = true), CallPictures(own = OWN))
        call("video-own-camera-off", live(CallKind.Video), CallPictures(theirs = THEIRS))
        call("video-swapped-before", live(CallKind.Video, camera = true).copy(muted = true), both)
        tap(CallTags.SELF_VIEW, "video-swapped")
    }

    private fun ends() {
        call("end-talked", ended(CallEnd.PEER_ENDED, talked = 742))
        call("end-no-answer", ended(CallEnd.NO_ANSWER))
        call("end-declined", ended(CallEnd.DECLINED))
        call("end-missed", ended(CallEnd.MISSED).copy(incoming = true))
        call("end-needs-plan", ended(CallEnd.NEEDS_PLAN).copy(safety = false))
        call("end-no-microphone", ended(CallEnd.NO_MICROPHONE).copy(safety = false))
        call("end-microphone-ready", ended(CallEnd.NO_MICROPHONE).copy(safety = false, microphoneAllowed = true))
        call("end-dropped", ended(CallEnd.CONNECTION_LOST, talked = 742))
        call("end-replied", ended(CallEnd.HUNG_UP).copy(incoming = true, replied = app.getString(R.string.call_reply_1)))
    }

    /** A call that never rang, or that another phone or the caller took away. */
    private fun refusals() {
        call("end-failed", state(CallPhase.Ended(CallEnd.FAILED, detail = "join_timeout")))
        val placed = listOf(CallEnd.OFFLINE, CallEnd.CALLS_OFF, CallEnd.NOT_ALLOWED, CallEnd.UNAVAILABLE, CallEnd.LIMIT_REACHED, CallEnd.RATE_LIMITED, CallEnd.CALLER_BUSY)
        for (end in placed) call("end-${end.name.lowercase()}", ended(end).copy(safety = false))
        for (end in listOf(CallEnd.ANSWERED_ELSEWHERE, CallEnd.DECLINED_ELSEWHERE, CallEnd.CANCELLED)) call("end-${end.name.lowercase()}", ended(end).copy(incoming = true))
    }

    private fun smaller() {
        page("bubble") {
            Paper()
            FloatingCallBubble(live().copy(muted = true), null, {}, now = NOW)
        }
        page("bubble-video") {
            Paper()
            FloatingCallBubble(live(CallKind.Video), THEIRS, {}, now = NOW)
        }
        page("pip") {
            Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg), contentAlignment = Alignment.Center) {
                Column(verticalArrangement = Arrangement.spacedBy(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(Modifier.size(150.dp, 200.dp).clip(RoundedCornerShape(12.dp))) { PipCallView(live(CallKind.Video), null, now = NOW) }
                    Box(Modifier.size(150.dp, 266.dp).clip(RoundedCornerShape(12.dp))) { PipCallView(live(CallKind.Video).copy(muted = true), THEIRS, now = NOW) }
                }
            }
        }
    }

    /** What is asked before a call: both people's yes, and the phone's own permissions. */
    private fun asks() {
        settings("consent-off", me = false)
        settings("consent-waiting", me = true)
        settings("consent-both", me = true, them = true)
        settings("consent-failed-not-ready", me = false, failed = true, readiness = CallReadiness(notifications = false, fullScreen = false))
        settings("consent-voice-only-banner", me = true, them = true, readiness = CallReadiness(notifications = true, fullScreen = false), switches = CallSwitches(audio = true, video = false))
        for (need in CallNeed.entries) sheet("need-${need.name.lowercase()}") { CallPermissionSheet(need, onAgree = {}, onDismiss = {}) }
    }

    private fun settings(
        name: String,
        me: Boolean,
        them: Boolean = false,
        failed: Boolean = false,
        readiness: CallReadiness = CallReadiness(notifications = true, fullScreen = true),
        switches: CallSwitches = CallSwitches(audio = true, video = true),
    ) = sheet(name) {
        val state = CallSettingsState(peer(HER).name, me, them, saving = false, failed, switches, active = true, readiness, photo = photo(HER), ownPhoto = photo("8202"))
        CallSettingsSheet(state, onToggle = {}, onCall = {}, onEnableNotifications = {}, onAllowFullScreen = {}, onDismiss = {})
    }

    // MARK: - Helpers

    /** [content] over a page of the app. */
    private fun sheet(name: String, content: @Composable () -> Unit) = page(name) {
        Paper()
        content()
    }

    private fun photo(id: String) = Photo(id, w = 640, h = 800, blurhash = TourPhotos.blurhashFor(id).orEmpty(), url = "https://media.example.com/p/$id/1/640.webp")

    private fun start(blur: Boolean = true) {
        compose.runOnUiThread { WindowCompat.setDecorFitsSystemWindows(compose.activity.window, false) }
        show(PHOTOS) {
            view = LocalView.current
            CompositionLocalProvider(LocalBlur provides (blur && LocalBlur.current)) { key(turn) { page() } }
        }
        compose.runOnUiThread {
            val density = compose.density.density
            val insets = WindowInsetsCompat.Builder()
                .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, (32 * density).toInt(), 0, 0))
                .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, (24 * density).toInt()))
                .build()
            ViewCompat.dispatchApplyWindowInsets(view!!, insets)
        }
    }

    private fun page(name: String, content: @Composable () -> Unit) {
        page = content
        turn += 1
        compose.waitForIdle()
        write(name)
    }

    /** What a tap on [tag] brings. */
    private fun tap(tag: String, name: String) {
        compose.onNodeWithTag(tag).performClick()
        // A tap beside a double tap waits for the second one.
        compose.mainClock.advanceTimeBy(600)
        compose.waitForIdle()
        write(name)
    }

    /** [tag] under a finger that went [by] dp; it lets go once the picture is taken. */
    private fun drag(tag: String, by: Offset, name: String) {
        val held = compose.onNodeWithTag(tag)
        held.performTouchInput {
            down(Offset(centerX, 24.dp.toPx()))
            repeat(6) { moveBy(by * (density / 6f)) }
        }
        compose.waitForIdle()
        write(name)
        held.performTouchInput { cancel() }
    }

    private fun call(name: String, state: CallScreenState, pictures: CallPictures = CallPictures()) =
        page(name) { CallScreen(state, NoActions, pictures = pictures, voice = voice, now = NOW) }

    private fun peer(id: String) = CallPeer("c1", if (app.resources.configuration.locales[0].language == "fa") "مهسا" else "Mahsa", "https://media.example.com/p/$id/1/640.webp", TourPhotos.blurhashFor(id), verified = true, peerId = "p1")

    private fun state(phase: CallPhase, incoming: Boolean = false, kind: CallKind = CallKind.Audio, peer: CallPeer = peer(HER), safety: Boolean = true) =
        CallScreenState(phase = phase, incoming = incoming, kind = kind, peer = peer, safety = safety)

    private fun live(kind: CallKind = CallKind.Audio, camera: Boolean = false, peer: CallPeer = peer(HER)) = state(CallPhase.Live(SINCE), kind = kind, peer = peer).copy(cameraOn = camera)

    private fun ended(end: CallEnd, talked: Long? = null) = state(CallPhase.Ended(end)).copy(talked = talked)

    private val both = CallPictures(THEIRS, OWN)
    private val headset = AudioRoutes(listOf(AudioRoute.Earpiece, AudioRoute.Speaker, AudioRoute.Bluetooth("Galaxy Buds")), AudioRoute.Bluetooth("Galaxy Buds"))

    /** A page of the app under the bubble: quiet lines on its own paper. */
    @Composable
    private fun Paper() {
        val t = AppTheme.template
        Column(Modifier.fillMaxSize().background(t.colors.bg).padding(top = 96.dp, start = 20.dp, end = 20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            repeat(9) { i -> Box(Modifier.width((180 + 37 * (i * 5 % 4)).dp).height(if (i % 3 == 0) 88.dp else 44.dp).background(t.colors.surface2, RoundedCornerShape(22.dp))) }
        }
    }

    private object NoActions : CallScreenActions {
        override fun answer() {}
        override fun answerVoiceOnly() {}
        override fun decline() {}
        override fun hangUp() {}
        override fun toggleMute() {}
        override fun toggleCamera() {}
        override fun switchCamera() {}
        override fun toggleSpeaker() {}
        override fun selectRoute(route: AudioRoute) {}
        override fun minimise() {}
        override fun done() {}
        override fun retry() {}
        override fun openSettings() {}
        override fun message() {}
    }

    private companion object {
        const val HER = "8101"
        const val BRIGHT = "8102"
        const val WARM = "8103"
        const val GREEN = "8104"
        const val DARK = "8105"
        val PHOTOS = mapOf(
            HER to "people/p-mahsa.jpg",
            BRIGHT to "people/p-sara.jpg",
            WARM to "people/p-elnaz.jpg",
            GREEN to "people/p-parya.jpg",
            DARK to "people/p-kiana.jpg",
            "8201" to "people/p-negar.jpg",
            "8202" to "people/p-arash.jpg",
        )
        val SINCE: Instant = Instant.parse("2026-01-01T20:30:00Z")
        val NOW = { SINCE.plusSeconds(754) }
        val THEIRS = still("8201")
        val OWN = still("8202")

        /** A photo in the place of a camera's picture. */
        fun still(id: String) = CallPicture(id) { modifier, mirror ->
            val context = LocalContext.current
            Box(modifier.fillMaxWidth().graphicsLayer { scaleX = if (mirror) -1f else 1f }) {
                AsyncImage(
                    model = ImageLoading.request(context, "https://media.example.com/p/$id/1/1080.webp"),
                    contentDescription = null,
                    imageLoader = ImageLoading.loader(context),
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }
    }
}
