package app.core.feature.call

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.common.Clock
import app.core.media.LocalRemoteImages
import app.core.model.CallKind
import app.core.model.Catalog
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestCoroutineScheduler
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Report and block from a call: «بیشتر» while it is on, links on its ended screen, and what came of them. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class CallSafetyScreenTest {

    @get:Rule val compose = createComposeRule()

    private class Recorder : CallScreenActions {
        val calls = mutableListOf<String>()
        override fun answer() { calls += "answer" }
        override fun answerVoiceOnly() { calls += "answerVoiceOnly" }
        override fun decline() { calls += "decline" }
        override fun hangUp() { calls += "hangUp" }
        override fun toggleMute() { calls += "mute" }
        override fun toggleCamera() { calls += "camera" }
        override fun switchCamera() { calls += "flip" }
        override fun toggleSpeaker() { calls += "speaker" }
        override fun selectRoute(route: AudioRoute) { calls += "route:$route" }
        override fun minimise() { calls += "minimise" }
        override fun done() { calls += "done" }
        override fun retry() { calls += "retry" }
        override fun openSettings() { calls += "settings" }
        override fun message() { calls += "message" }
        override fun report() { calls += "report" }
        override fun block() { calls += "block" }
    }

    private val actions = Recorder()
    private val negar = CallPeer("500", "Negar", peerId = "bnegar2kq7xm4")
    private var state by mutableStateOf(CallScreenState(phase = CallPhase.Live(at(5_000)), incoming = false, kind = CallKind.Audio, peer = negar, safety = true))

    private fun show() {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.NEON)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    CallScreen(state, actions, now = { at(65_000) })
                }
            }
        }
    }

    @Test
    fun aLiveCallsMenuReportsOrBlocksThePersonOnIt() {
        show()
        compose.onNodeWithTag(CallTags.MENU).assertIsDisplayed()
        compose.onNodeWithContentDescription("More").performClick()
        compose.onNodeWithTag(CallTags.MENU_SHEET).assertIsDisplayed()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.PaneTitle, "More"))
        // Focus leaves the call's buttons for the sheet's first row.
        compose.onNodeWithTag(CallTags.MENU_REPORT).assertIsFocused()
        compose.onNodeWithText("Report \u2068Negar\u2069").performClick()
        compose.onNodeWithTag(CallTags.MENU_SHEET).assertDoesNotExist()
        compose.onNodeWithTag(CallTags.MENU).performClick()
        compose.onNodeWithTag(CallTags.MENU_BLOCK).assertTextEquals("Block").performClick()
        assertEquals(listOf("report", "block"), actions.calls)
        // Not on the screen of a call that is over: its own links take their place.
        compose.onNodeWithTag(CallTags.REPORT).assertDoesNotExist()
    }

    @Test
    fun theMenuIsThereFromTheRingAndOnAVideoCall() {
        show()
        for (phase in listOf(CallPhase.Placing, CallPhase.Ringing, CallPhase.Connecting)) {
            state = state.copy(phase = phase)
            compose.onNodeWithTag(CallTags.MENU).assertIsDisplayed()
        }
        state = state.copy(phase = CallPhase.Ringing, incoming = true)
        compose.onNodeWithTag(CallTags.MENU).assertIsDisplayed()
        state = state.copy(phase = CallPhase.Live(at(5_000)), incoming = false, kind = CallKind.Video, cameraOn = true)
        compose.onNodeWithTag(CallTags.MENU).assertIsDisplayed()
    }

    @Test
    fun theMenuShowsOnceTheCreateAnswersWithTheIdEvenBeforeTheirPhoneRings() {
        val scheduler = TestCoroutineScheduler()
        val api = ScriptedCallApi().apply {
            // Created, ringing on the server, their phone not ringing yet (no `rangAt`), the peer the one already known.
            place = { conversation, kind -> testCall(conversationId = conversation, kind = kind, rangAt = null, peerId = negar.peerId) }
        }
        val session = MatchCallSession(
            api = api,
            room = FakeCallRoom(),
            signals = CallSignals().apply { setRealtimeConnected(true) },
            ringback = SilentRingback,
            foreground = NoCallForeground,
            clock = Clock { T0 },
            dispatcher = StandardTestDispatcher(scheduler),
        )
        session.place(negar, CallKind.Audio)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.NEON)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    CallScreen(rememberCallScreenState(session), actions, now = { at(1_000) })
                }
            }
        }
        compose.onNodeWithTag(CallTags.MENU).assertDoesNotExist()
        val peer = session.peer.value
        compose.runOnIdle { scheduler.runCurrent() }
        assertEquals(listOf("place"), api.log)
        assertEquals("9001", session.callId)
        assertEquals("9001", session.callIdFlow.value)
        assertEquals("still calling", CallPhase.Placing, session.phase.value)
        assertSame("the peer as it was", peer, session.peer.value)
        compose.onNodeWithTag(CallTags.MENU).assertIsDisplayed()
        compose.runOnIdle { session.close() }
    }

    @Test
    fun theEndedScreenReportsOrBlocksWithItsOwnLinks() {
        show()
        state = state.copy(phase = CallPhase.Ended(CallEnd.PEER_ENDED))
        compose.onNodeWithTag(CallTags.MENU).assertDoesNotExist()
        compose.onNodeWithTag(CallTags.REPORT).assertTextEquals("Report \u2068Negar\u2069").performClick()
        compose.onNodeWithTag(CallTags.BLOCK).assertTextEquals("Block").performClick()
        compose.onNodeWithContentDescription("Close").performClick()
        assertEquals(listOf("report", "block", "done"), actions.calls)
    }

    @Test
    fun withoutTheCallsIdThereIsNothingToReport() {
        state = state.copy(safety = false)
        show()
        compose.onNodeWithTag(CallTags.MENU).assertDoesNotExist()
        state = state.copy(phase = CallPhase.Ended(CallEnd.HUNG_UP))
        compose.onNodeWithTag(CallTags.REPORT).assertDoesNotExist()
        compose.onNodeWithTag(CallTags.BLOCK).assertDoesNotExist()
    }

    @Test
    fun whatCameOfItIsSaidOverTheButtons() {
        show()
        state = state.copy(toast = "Report sent.")
        compose.onNodeWithTag(CallTags.TOAST).assertIsDisplayed()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite))
        compose.onNodeWithText("Report sent.").assertIsDisplayed()
        state = state.copy(toast = null, phase = CallPhase.Ended(CallEnd.HUNG_UP))
        compose.onNodeWithTag(CallTags.TOAST).assertDoesNotExist()
    }

    // MARK: - The sheets over the call, and the hold on its ended screen

    private val log = mutableListOf<String>()
    private var blockReply = CompletableDeferred<Result<Unit>>()
    private var sheetsShown by mutableStateOf(true)
    private lateinit var safety: CallSafety

    private fun ringingSession(): MatchCallSession = MatchCallSession(
        api = ScriptedCallApi(),
        room = FakeCallRoom(),
        signals = CallSignals(),
        ringback = SilentRingback,
        foreground = NoCallForeground,
        clock = Clock { T0 },
        dispatcher = StandardTestDispatcher(),
    ).also { it.ring("9001", negar, CallKind.Audio, at(45_000)) }

    @Composable
    private fun Sheets(session: MatchCallSession, toastMs: Long = SAFETY_TOAST_MS) {
        AppTheme {
            val held = rememberCallSafety(session.callId, toastMs)
            safety = held
            if (sheetsShown) {
                CallSafetySheets(
                    session = session,
                    safety = held,
                    catalog = Catalog(),
                    scope = CoroutineScope(Dispatchers.Unconfined),
                    hold = { log += "hold" },
                    release = { log += "release" },
                    report = { _, _, _, _, _ -> Result.success("rep1") },
                    block = { _ -> blockReply.await() },
                    silenceRing = { log += "silence" },
                )
            }
            Text("done:" + (held.done?.name ?: "-"))
        }
    }

    @Test
    fun theEndedScreenIsHeldFromTheSheetUntilItsResultHasBeenSaid() {
        val session = ringingSession()
        compose.setContent { Sheets(session) }
        compose.runOnIdle { safety.sheet = CallSafetySheet.Block }
        compose.onNodeWithText("Block").performClick()
        compose.waitForIdle()
        assertEquals("the ring is quiet before the block is sent; on its way, still held", listOf("hold", "silence"), log)
        assertFalse(session.phase.value.isOver)
        compose.mainClock.autoAdvance = false
        compose.runOnIdle { blockReply.complete(Result.success(Unit)) }
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(100)
        assertTrue("the block ends the ringing call", session.phase.value.isOver)
        assertTrue("nothing left to report or block", session.peer.value.blocked)
        assertFalse(session.peer.value.reportable)
        assertEquals(CallSafetyDone.Blocked, safety.done)
        compose.onNodeWithText("done:Blocked").assertExists()
        compose.mainClock.advanceTimeBy(SAFETY_TOAST_MS - 600)
        assertEquals("said, and still held", listOf("hold", "silence"), log)
        compose.mainClock.advanceTimeBy(1_000)
        compose.onNodeWithText("done:-").assertExists()
        assertEquals(listOf("hold", "silence", "release"), log)
    }

    @Test
    fun aSheetPutAwayLetsTheScreenGoAtOnce() {
        compose.setContent { Sheets(ringingSession()) }
        compose.runOnIdle { safety.sheet = CallSafetySheet.Block }
        compose.onNodeWithText("Cancel").performClick()
        compose.waitForIdle()
        assertEquals(listOf("hold", "release"), log)
    }

    @Test
    fun theWindowOrTheBubbleTakingTheScreenLetsItGo() {
        compose.setContent { Sheets(ringingSession()) }
        compose.runOnIdle { safety.sheet = CallSafetySheet.Block }
        compose.waitForIdle()
        sheetsShown = false
        compose.waitForIdle()
        assertEquals(listOf("hold", "release"), log)
    }

    @Test
    fun theSheetOutlivesTheActivityBeingMadeAgain() {
        val restoration = StateRestorationTester(compose)
        val session = ringingSession()
        restoration.setContent { Sheets(session) }
        compose.runOnIdle { safety.sheet = CallSafetySheet.Block }
        compose.waitForIdle()
        restoration.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        assertEquals(CallSafetySheet.Block, safety.sheet)
        compose.onNodeWithText("Block").assertIsDisplayed()
        assertEquals("let go with the old screen, held again by the new", listOf("hold", "release", "hold"), log)
    }

    @Test
    fun theResultStaysAsLongAsTheAccessibilitySettingsAsk() {
        var recommended = 0L
        compose.setContent { recommended = recommendedToastMillis() }
        compose.waitForIdle()
        assertEquals("no longer time asked for here", SAFETY_TOAST_MS, recommended)
    }

    @Test
    fun aLongerToastTimeHoldsTheScreenAsLong() {
        compose.setContent { Sheets(ringingSession(), toastMs = 10_000) }
        compose.mainClock.autoAdvance = false
        compose.runOnIdle { safety.done = CallSafetyDone.Reported }
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(100)
        compose.mainClock.advanceTimeBy(SAFETY_TOAST_MS + 1_000)
        assertEquals("still said, still held", listOf("hold"), log)
        compose.mainClock.advanceTimeBy(10_000 - SAFETY_TOAST_MS)
        compose.onNodeWithText("done:-").assertExists()
        assertEquals(listOf("hold", "release"), log)
    }

    @Test
    fun theScreenIsHeldThroughTheUnlockAndLetGoIfItIsCancelled() {
        compose.setContent { Sheets(ringingSession()) }
        var unlocked: (() -> Unit)? = null
        var cancelled: (() -> Unit)? = null
        val unlock: (() -> Unit, () -> Unit) -> Unit = { then, cancel ->
            unlocked = then
            cancelled = cancel
        }
        compose.runOnIdle { safety.ask(CallSafetySheet.Block, unlock) }
        compose.waitForIdle()
        assertEquals("held while the PIN is typed", listOf("hold"), log)
        compose.runOnIdle { cancelled!!() }
        compose.waitForIdle()
        assertEquals(listOf("hold", "release"), log)
        assertEquals(null, safety.sheet)

        // Unlocked: the sheet opens with the screen still held, never let go in between.
        compose.runOnIdle { safety.ask(CallSafetySheet.Block, unlock) }
        compose.runOnIdle { unlocked!!() }
        compose.waitForIdle()
        assertEquals(CallSafetySheet.Block, safety.sheet)
        compose.onNodeWithText("Block").assertIsDisplayed()
        assertEquals(listOf("hold", "release", "hold"), log)
    }

    @Test
    fun oneRequestAtATime() {
        val one = CallSafety(mutableStateOf(null), mutableStateOf(null))
        var asked = 0
        val unlock: (() -> Unit, () -> Unit) -> Unit = { then, _ ->
            asked++
            then()
        }
        one.sending = true
        one.ask(CallSafetySheet.Report, unlock)
        assertEquals("nothing while a request is on its way", 0, asked)
        assertEquals(null, one.sheet)
        one.sending = false
        one.asking = true
        one.ask(CallSafetySheet.Block, unlock)
        assertEquals("nor while an unlock is", 0, asked)
        one.asking = false
        one.ask(CallSafetySheet.Block, unlock)
        assertEquals(CallSafetySheet.Block, one.sheet)
        one.ask(CallSafetySheet.Report, unlock)
        assertEquals("nor over an open sheet", CallSafetySheet.Block, one.sheet)
        assertEquals(1, asked)
    }

    @Test
    fun theMenuGoesWithTheCallsEnd() {
        show()
        compose.onNodeWithTag(CallTags.MENU).performClick()
        compose.onNodeWithTag(CallTags.MENU_SHEET).assertIsDisplayed()
        state = state.copy(phase = CallPhase.Ended(CallEnd.PEER_ENDED))
        compose.onNodeWithTag(CallTags.MENU_SHEET).assertDoesNotExist()
        // Closed, not only hidden: nothing comes back, and Back is the ended screen's own.
        state = state.copy(phase = CallPhase.Live(at(5_000)))
        compose.onNodeWithTag(CallTags.MENU).assertIsDisplayed()
        compose.onNodeWithTag(CallTags.MENU_SHEET).assertDoesNotExist()
    }

    // Text is measured with real font metrics only under native graphics.
    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun aLongResultWrapsToThreeLinesThenEnds() {
        show()
        val long = "Bildirimin gönderildi ve bu kişiyi engelledin. Ekip bildirimini inceleyecek; bu kişi artık seni bulamaz, sana yazamaz ya da seni arayamaz."
        state = state.copy(toast = long)
        val wrapped = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(long).performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(wrapped) }
        assertTrue("wraps: ${wrapped.single().lineCount}", wrapped.single().lineCount in 2..3)
        val longer = List(4) { long }.joinToString(" ")
        state = state.copy(toast = longer)
        val ended = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(longer).performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(ended) }
        assertEquals(3, ended.single().lineCount)
        assertTrue("ends in an ellipsis", ended.single().hasVisualOverflow)
    }

    @Test
    fun theCallLeavesTheLockScreenOnceItIsOver() {
        val first = ringingSession()
        var current by mutableStateOf<MatchCallSession?>(first)
        var minimised by mutableStateOf(false)
        compose.setContent { LockScreenRule(current, minimised) { on -> log += "lock:$on" } }
        compose.waitForIdle()
        assertEquals("ringing: left as the ring set it", emptyList<String>(), log)
        compose.runOnIdle { first.hangUp() }
        compose.waitForIdle()
        assertEquals("over: the ended screen never sits over the keyguard", listOf("lock:false"), log)

        log.clear()
        current = ringingSession()
        compose.waitForIdle()
        assertEquals(emptyList<String>(), log)
        minimised = true
        compose.waitForIdle()
        assertEquals("the bubble is never over the lock screen", listOf("lock:false"), log)
        log.clear()
        minimised = false
        compose.waitForIdle()
        current = null
        compose.waitForIdle()
        assertEquals("no call: off", listOf("lock:false"), log)
    }
}
