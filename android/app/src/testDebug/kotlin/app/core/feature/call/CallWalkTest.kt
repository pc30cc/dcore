package app.core.feature.call

import android.Manifest
import android.content.pm.PackageManager
import android.os.Looper
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.click
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.brand.AppBrand
import app.core.feature.chat.LocalChatCallBack
import app.core.feature.chat.LocalChatHeaderActions
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallRequest
import app.core.i18n.LocalAppName
import app.core.media.LocalRemoteImages
import app.core.model.CallKind
import app.core.model.CallOutcome
import app.core.model.CallState
import app.core.model.CallSwitches
import app.core.model.Conversation
import app.core.net.Backend
import app.core.net.SampleApi
import app.core.push.IncomingCallLink
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

/**
 * Calls walked as a person walks them, from a conversation's own buttons, on
 * the sample backend with the app's own host over it: what is asked before
 * the first one, a refusal, a ring answered in words, a plan without calls,
 * and calls turned off by the panel while the conversation is open.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class CallWalkTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()
    private val controller get() = app.graph.calls.controller
    private val sample get() = app.graph.api as SampleApi
    private lateinit var conversation: Conversation
    private var before = 0

    @Before
    fun open() {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        val graph = app.graph
        graph.config.start()
        graph.chat.start()
        // Signed in: the chat, whose outbox carries a short answer, follows the account.
        graph.chat.sync.setAccount(runBlocking { sample.me().value.id }, active = true)
        conversation = runBlocking { sample.conversations().value.items.first { it.callsAllowed.both } }
        before = sample.requestLog.size
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalAppGraph provides graph, LocalAppName provides AppBrand.appName, LocalRemoteImages provides false) {
                    ProvideCallsToChat { Chat() }
                    CallHost(null)
                }
            }
        }
    }

    /** What a conversation has of calls: the buttons in its header, and "call back" on the lines of past calls. */
    @Composable
    private fun Chat() {
        Column {
            Row { LocalChatHeaderActions.current(this, conversation) }
            LocalChatCallBack.current(CallKind.Video)?.let { back -> BasicText(VIDEO_LINE, Modifier.clickable { back(conversation) }) }
            LocalChatCallBack.current(CallKind.Audio)?.let { back -> BasicText(VOICE_LINE, Modifier.clickable { back(conversation) }) }
        }
    }

    @After
    fun close() {
        compose.runOnUiThread { controller.dismiss() }
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    /** What the server has been asked since the walk began. */
    private fun asked() = sample.requestLog.drop(before)

    /** Waits for [done], the main thread's clock moving along with the wall's: the calls run on it. */
    private fun until(what: String, done: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (true) {
            compose.waitForIdle()
            if (done()) return
            check(System.currentTimeMillis() < end) { "never: $what; asked ${asked()}, ${controller.session.value?.phase?.value}" }
            Thread.sleep(20)
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(20))
        }
    }

    private fun call(kind: CallKind) {
        compose.onNodeWithTag(if (kind == CallKind.Video) CallTags.HEADER_VIDEO else CallTags.HEADER_AUDIO).performClick()
        compose.waitForIdle()
    }

    private fun hangUp() {
        compose.runOnUiThread {
            controller.session.value?.hangUp()
            controller.dismiss()
        }
        compose.waitForIdle()
    }

    /** The panel saves its switches of calls, and this phone reads them. */
    private fun panelHas(calls: CallSwitches) {
        runBlocking {
            sample.switchCalls(calls)
            app.graph.config.refresh()
        }
        compose.waitForIdle()
    }

    /** The phone's own question, answered: [allowed] of what it asked for. */
    private fun answerThePhone(allowed: Set<String>) {
        val question = shadowOf(compose.activity).lastRequestedPermission
        allowed.forEach { shadowOf(app).grantPermissions(it) }
        val answers = question.requestedPermissions.map { if (it in allowed) PackageManager.PERMISSION_GRANTED else PackageManager.PERMISSION_DENIED }
        compose.runOnUiThread { compose.activity.onRequestPermissionsResult(question.requestCode, question.requestedPermissions, answers.toIntArray()) }
    }

    /** The other person of [conversation] calls. */
    private fun ring(kind: CallKind) {
        val ring = runBlocking { sample.ringFrom(conversation.id, kind) }
        compose.runOnUiThread {
            controller.openRing(IncomingCallLink(ring.id, ring.conversationId, ring.kind, conversation.peer.name, peerPhotoUrl = null, answer = false, expiresAt = ring.ringExpiresAt))
        }
    }

    /** The call on screen rings out: the server says so. */
    private fun nobodyPicksUp() {
        val call = runBlocking { sample.call(controller.session.value?.callId.orEmpty()) }
        compose.runOnUiThread {
            app.graph.calls.signals.onRealtimeCall(call.copy(state = CallState.Missed, outcome = CallOutcome.Missed, endReason = "ring_timeout"))
        }
        until("nobody picked up") { controller.session.value?.phase?.value == CallPhase.Ended(CallEnd.NO_ANSWER) }
    }

    /** Away to another page of the phone, and back. */
    private fun comeBack() {
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
    }

    /** The cross; a sheet's own handle says the same. */
    private fun putAway() {
        compose.onNode(hasContentDescription("Close") and hasClickAction()).performClick()
        compose.waitForIdle()
    }

    private fun status() = compose.onNodeWithTag(CallTags.STATUS, useUnmergedTree = true)

    @Test
    fun theFirstCallSaysWhatItNeedsAndPutAwayCallsNobody() {
        call(CallKind.Audio)
        compose.onNodeWithText("You need your microphone to talk").assertIsDisplayed()
        assertNull("the phone has not asked yet", shadowOf(compose.activity).lastRequestedPermission)
        putAway()
        compose.onNodeWithTag(CallTags.NEEDS).assertDoesNotExist()
        assertNull(controller.pending.value)
        assertNull(controller.session.value)
        assertFalse("calls.place" in asked())
    }

    @Test
    fun agreedAndAllowedTheCallIsPlaced() {
        call(CallKind.Video)
        compose.onNodeWithText("A video call needs your microphone and camera").assertIsDisplayed()
        compose.onNodeWithText("OK, go on").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag(CallTags.NEEDS).assertDoesNotExist()
        val both = setOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA)
        assertEquals(both, shadowOf(compose.activity).lastRequestedPermission.requestedPermissions.toSet())
        assertFalse("nobody is called while the phone asks", "calls.place" in asked())
        answerThePhone(both)
        until("the call is placed") { "calls.place" in asked() }
        compose.onNodeWithTag(CallTags.SCREEN).assertIsDisplayed()
        // Allowed once, the next call asks nothing.
        hangUp()
        call(CallKind.Video)
        compose.onNodeWithTag(CallTags.NEEDS).assertDoesNotExist()
        until("placed again") { asked().count { it == "calls.place" } == 2 }
    }

    @Test
    fun withoutTheMicrophoneNobodyIsCalledAndTheSettingsAreOneTapAway() {
        call(CallKind.Audio)
        compose.onNodeWithText("OK, go on").performClick()
        compose.waitForIdle()
        answerThePhone(emptySet())
        compose.waitForIdle()
        status().assertTextEquals("Calls need the microphone")
        assertFalse("calls.place" in asked())
        compose.seen()
        compose.onNodeWithText("Open settings").performClick()
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, shadowOf(compose.activity).nextStartedActivity.action)
        // It waits there for the way back, however long that takes.
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMinutes(5))
        compose.waitForIdle()
        status().assertTextEquals("Calls need the microphone")
        putAway()
        compose.onNodeWithTag(CallTags.SCREEN).assertDoesNotExist()
    }

    @Test
    fun backFromTheSettingsWithTheMicrophoneTheCallIsOneTapAway() {
        call(CallKind.Audio)
        compose.onNodeWithText("OK, go on").performClick()
        compose.waitForIdle()
        answerThePhone(emptySet())
        compose.seen()
        compose.onNodeWithTag(CallTags.RETRY).assertDoesNotExist()
        compose.onNodeWithText("Open settings").performClick()
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, shadowOf(compose.activity).nextStartedActivity.action)
        comeBack()
        // Nothing allowed there: the way to the settings is still what is needed.
        compose.onNodeWithTag(CallTags.SETTINGS).assertIsDisplayed()
        compose.onNodeWithText("Open settings").performClick()
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        comeBack()
        assertFalse("nobody is called without a tap", "calls.place" in asked())
        compose.onNodeWithTag(CallTags.SETTINGS).assertDoesNotExist()
        compose.onNodeWithTag(CallTags.RETRY).assertIsDisplayed().performClick()
        until("the call is placed") { "calls.place" in asked() }
        compose.onNodeWithTag(CallTags.NEEDS).assertDoesNotExist()
    }

    @Test
    fun turnedOffWhileThePhoneIsAboutToBeAskedNobodyIsCalled() {
        call(CallKind.Video)
        compose.onNodeWithTag(CallTags.NEEDS).assertIsDisplayed()
        panelHas(CallSwitches(audio = true, video = false))
        compose.onNodeWithTag(CallTags.NEEDS).assertDoesNotExist()
        assertNull(controller.pending.value)
        call(CallKind.Audio)
        compose.onNodeWithTag(CallTags.NEEDS).assertIsDisplayed()
        panelHas(CallSwitches(audio = false, video = false))
        compose.onNodeWithTag(CallTags.NEEDS).assertDoesNotExist()
        assertNull("nothing is asked of the phone", shadowOf(compose.activity).lastRequestedPermission)
        assertFalse("calls.place" in asked())
    }

    @Test
    fun aRingAnsweredInWordsIsDeclinedAndTheWordsGoToTheChat() {
        ring(CallKind.Audio)
        compose.seen()
        compose.onNodeWithText("Reply with a message").performClick()
        compose.seen()
        compose.onNodeWithText("Can you text me?").performClick()
        compose.waitForIdle()
        status().assertTextEquals("Your message is on its way")
        compose.onNodeWithText("Can you text me?").assertIsDisplayed()
        until("the call is declined") { asked().any { it == "calls.decline" || it == "calls.end" } }
        until("the words are in the chat") { runBlocking { sample.messagesBefore(conversation.id, before = null) }.items.any { it.body == "Can you text me?" } }
        // And the page goes by itself.
        until("the page has gone") { controller.session.value == null }
        compose.onNodeWithTag(CallTags.SCREEN).assertDoesNotExist()
    }

    @Test
    fun callingAgainTheChatNeverShowsBetweenTheTwoPages() {
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        call(CallKind.Audio)
        until("the call is placed") { "calls.place" in asked() }
        nobodyPicksUp()
        compose.seen()
        compose.mainClock.autoAdvance = false
        compose.onNodeWithTag(CallTags.RETRY).performClick()
        repeat(12) { frame ->
            compose.waitForIdle()
            compose.mainClock.advanceTimeByFrame()
            assertEquals("the page is there in frame $frame", 1, compose.onAllNodesWithTag(CallTags.SCREEN).fetchSemanticsNodes().size)
        }
        compose.mainClock.autoAdvance = true
        until("the second call is placed") { asked().count { it == "calls.place" } == 2 }
    }

    @Test
    fun turnedOffWhileItRingsThereIsNoCallingAgain() {
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        call(CallKind.Audio)
        until("the call is placed") { "calls.place" in asked() }
        panelHas(CallSwitches(audio = false, video = false))
        nobodyPicksUp()
        compose.onNodeWithTag(CallTags.RETRY).assertDoesNotExist()
        compose.onNodeWithTag(CallTags.MESSAGE).assertIsDisplayed()
    }

    @Test
    fun aShortAnswerTappedTwiceIsSentOnce() {
        ring(CallKind.Audio)
        compose.seen()
        compose.onNodeWithText("Reply with a message").performClick()
        compose.seen()
        compose.onNodeWithText("Can you text me?").performTouchInput { doubleClick() }
        until("the call is declined") { asked().any { it == "calls.decline" || it == "calls.end" } }
        until("the page has gone") { controller.session.value == null }
        assertEquals(1, asked().count { it == "conversations.send" })
    }

    @Test
    fun aRingThatComesUnderAFingerIsNotAnsweredByIt() {
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA)
        compose.mainClock.autoAdvance = false
        ring(CallKind.Video)
        compose.mainClock.advanceTimeBy(100)
        // A tap that was on its way to what stood here before.
        compose.onNodeWithTag(CallTags.ANSWER).performTouchInput { click() }
        compose.mainClock.advanceTimeBy(100)
        assertEquals(CallPhase.Ringing, controller.session.value?.phase?.value)
        compose.mainClock.advanceTimeBy(400)
        compose.onNodeWithTag(CallTags.ANSWER).performTouchInput { click() }
        compose.mainClock.advanceTimeBy(100)
        assertFalse(controller.session.value?.phase?.value == CallPhase.Ringing)
    }

    @Test
    fun aPlanWithoutCallsLeadsToTheSubscriptions() {
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        sample.callsNeedPlan = true
        try {
            call(CallKind.Audio)
            until("the refusal is said") { controller.session.value?.phase?.value == CallPhase.Ended(CallEnd.NEEDS_PLAN) }
            status().assertTextEquals("Calls aren't included in your plan")
            compose.seen()
            compose.onNodeWithTag(CallTags.PLANS).performClick()
            compose.waitForIdle()
            assertEquals(PaywallRequest.Plans(PaywallEntry.GENERAL), app.graph.paywall.request.value)
            assertTrue("the call's page is out of its way", controller.session.value == null)
        } finally {
            sample.callsNeedPlan = false
            app.graph.paywall.close()
        }
    }

    @Test
    fun turnedOffByThePanelTheyLeaveAnOpenConversation() {
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        compose.onNodeWithTag(CallTags.HEADER_VIDEO).assertIsDisplayed()
        panelHas(CallSwitches(audio = true, video = false))
        compose.onNodeWithTag(CallTags.HEADER_VIDEO).assertDoesNotExist()
        compose.onNodeWithTag(CallTags.HEADER_AUDIO).assertIsDisplayed()
        // The line of a video call from before is called back by voice.
        compose.onNodeWithText(VIDEO_LINE).performClick()
        until("the voice call is placed") { "calls.place" in asked() && controller.session.value?.kind == CallKind.Audio }
        hangUp()
        // The line of a voice call never becomes a video call.
        panelHas(CallSwitches(audio = false, video = true))
        compose.onNodeWithTag(CallTags.HEADER_AUDIO).assertDoesNotExist()
        compose.onNodeWithText(VIDEO_LINE).assertIsDisplayed()
        compose.onNodeWithText(VOICE_LINE).assertDoesNotExist()
        panelHas(CallSwitches(audio = false, video = false))
        listOf(CallTags.HEADER_VIDEO, CallTags.HEADER_AUDIO, CallTags.HEADER_SETTINGS).forEach { compose.onNodeWithTag(it).assertDoesNotExist() }
        listOf(VIDEO_LINE, VOICE_LINE).forEach { compose.onNodeWithText(it).assertDoesNotExist() }
        // And on again, without opening anything anew.
        panelHas(CallSwitches(audio = true, video = true))
        listOf(CallTags.HEADER_VIDEO, CallTags.HEADER_AUDIO).forEach { compose.onNodeWithTag(it).assertIsDisplayed() }
        listOf(VIDEO_LINE, VOICE_LINE).forEach { compose.onNodeWithText(it).assertIsDisplayed() }
    }

    private companion object {
        const val VIDEO_LINE = "Video call, 5 minutes"
        const val VOICE_LINE = "Voice call, 3 minutes"
    }
}
