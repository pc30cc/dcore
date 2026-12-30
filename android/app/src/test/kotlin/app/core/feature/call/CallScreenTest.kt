package app.core.feature.call

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.TouchInjectionScope
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.click
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.media.LocalRemoteImages
import app.core.model.CallKind
import app.core.model.Photo
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** Every state of the call screen, drawn from a state alone (no room, no server), on a phone-sized screen. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class CallScreenTest {

    @get:Rule val compose = createComposeRule()

    private val actions = RecordedActions()
    private val negar = CallPeer("500", "Negar", photoUrl = "https://cdn.example.test/p/1/1/320.webp")

    private fun state(phase: CallPhase, incoming: Boolean = false, kind: CallKind = CallKind.Audio) =
        CallScreenState(phase = phase, incoming = incoming, kind = kind, peer = negar, cameraOn = kind == CallKind.Video, speakerOn = kind == CallKind.Video)

    private fun show(state: CallScreenState) {
        compose.setContent { Screen(state) }
    }

    @Composable
    private fun Screen(state: CallScreenState) {
        AppTheme(template = Templates.of(Templates.WHITE)) {
            CompositionLocalProvider(LocalRemoteImages provides false) {
                CallScreen(state, actions, now = { at(65_000) })
            }
        }
    }

    private fun status() = compose.onNodeWithTag(CallTags.STATUS, useUnmergedTree = true)

    private fun touchPage(touch: TouchInjectionScope.() -> Unit) {
        compose.onNodeWithTag(CallTags.SCREEN).performTouchInput(touch)
        compose.waitForIdle()
    }

    @Test
    fun theRingDrawsTheBlurhashOnceItIsKnownAndTheSilhouetteOnlyBefore() {
        var peer by mutableStateOf(CallPeer("500", "Negar"))
        compose.setContent { Screen(state(CallPhase.Ringing, incoming = true).copy(peer = peer)) }
        // Nothing known of the face yet: the silhouette (never a letter).
        compose.onNodeWithTag(CallTags.FACE_SILHOUETTE, useUnmergedTree = true).assertExists()
        compose.onNodeWithTag(CallTags.FACE_BLURHASH, useUnmergedTree = true).assertDoesNotExist()
        // The stored conversation's photo arrives: its blurhash at once, no silhouette.
        peer = peer.withCachedFace(Photo("1", blurhash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj", url = "https://cdn.example.test/p/1/1/320.webp?sig=a"))
        compose.onNodeWithTag(CallTags.FACE_BLURHASH, useUnmergedTree = true).assertExists()
        compose.onNodeWithTag(CallTags.FACE_SILHOUETTE, useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun withRemoteImagesThePhotoIsDrawnOverItsBlurhash() {
        val face = negar.copy(blurhash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj")
        compose.setContent {
            AppTheme(template = Templates.of(Templates.NEON)) {
                CallScreen(state(CallPhase.Ringing, incoming = true).copy(peer = face), actions, now = { at(65_000) })
            }
        }
        compose.onNodeWithTag(CallTags.FACE_BLURHASH, useUnmergedTree = true).assertExists()
        compose.onNodeWithTag(CallTags.FACE_PHOTO, useUnmergedTree = true).assertExists()
        compose.onNodeWithTag(CallTags.FACE_SILHOUETTE, useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun anIncomingVoiceCallShowsWhoAndAnswerAndDecline() {
        show(state(CallPhase.Ringing, incoming = true))
        compose.onNodeWithText("Negar").assertIsDisplayed()
        status().assertTextEquals("Voice call")
        compose.onNodeWithContentDescription("Answer").performClick()
        compose.onNodeWithContentDescription("Decline").performClick()
        assertEquals(listOf("answer", "decline"), actions.calls)
        // Ringing here: no in-call controls yet.
        compose.onAllNodesWithTag(CallTags.MESSAGE).assertCountEquals(0)
        compose.onAllNodesWithTag(CallTags.MUTE).assertCountEquals(0)
    }

    @Test
    fun aPressIsFeltAndSoIsTheirAnswer() {
        val felt = mutableListOf<HapticFeedbackType>()
        val hand = object : HapticFeedback {
            override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) {
                felt += hapticFeedbackType
            }
        }
        var phase: CallPhase by mutableStateOf(CallPhase.Connecting)
        compose.setContent {
            CompositionLocalProvider(LocalHapticFeedback provides hand) {
                CallFelt(phase, placedHere = true)
                Screen(state(phase))
            }
        }
        compose.onNodeWithTag(CallTags.MUTE).performClick()
        assertEquals("a switch", listOf(HapticFeedbackType.SegmentTick), felt)
        phase = CallPhase.Live(at(0))
        compose.waitForIdle()
        assertEquals("they picked up", HapticFeedbackType.Confirm, felt.last())
        compose.onNodeWithTag(CallTags.HANG_UP).performClick()
        phase = CallPhase.Ended(CallEnd.HUNG_UP)
        compose.waitForIdle()
        assertEquals("the end was felt as it was pressed, and only then", listOf(HapticFeedbackType.SegmentTick, HapticFeedbackType.Confirm, HapticFeedbackType.VirtualKey), felt)
    }

    @Test
    fun aRingIsAnsweredWithAShortMessageInOneTap() {
        show(state(CallPhase.Ringing, incoming = true))
        compose.onNodeWithText("Reply with a message").performClick()
        compose.onNodeWithTag(CallTags.REPLY_SHEET).assertIsDisplayed()
        compose.onAllNodesWithTag(CallTags.REPLY_ANSWER).assertCountEquals(3)
        assertEquals("nothing is sent or refused by looking", emptyList<String>(), actions.calls)
        compose.onNodeWithText("Can you text me?").performClick()
        assertEquals(listOf("reply:Can you text me?"), actions.calls)
        compose.onAllNodesWithTag(CallTags.REPLY_SHEET).assertCountEquals(0)
    }

    @Test
    fun aRingIsAnsweredWithOnesOwnWordsInTheChat() {
        show(state(CallPhase.Ringing, incoming = true))
        compose.onNodeWithTag(CallTags.REPLY).performClick()
        compose.onNodeWithTag(CallTags.REPLY_OWN).performClick()
        assertEquals(listOf("message"), actions.calls)
    }

    @Test
    fun aSheetFollowsTheFingerAndClosesOnceItIsPulledFarEnough() {
        show(state(CallPhase.Ringing, incoming = true))
        compose.onNodeWithTag(CallTags.REPLY).performClick()
        val place = bounds(CallTags.REPLY_SHEET).top
        fun pull(dp: Int, ms: Long) {
            compose.onNodeWithTag(CallTags.REPLY_SHEET).performTouchInput { swipe(Offset(centerX, 30.dp.toPx()), Offset(centerX, (30 + dp).dp.toPx()), ms) }
            compose.waitForIdle()
        }
        pull(dp = 50, ms = 800)
        assertEquals("it springs back", place, bounds(CallTags.REPLY_SHEET).top, 1f)
        pull(dp = 160, ms = 800)
        compose.onAllNodesWithTag(CallTags.REPLY_SHEET).assertCountEquals(0)
        assertEquals("nothing is sent or refused by it", emptyList<String>(), actions.calls)
        // A short flick is enough too.
        compose.seen()
        compose.onNodeWithTag(CallTags.REPLY).performClick()
        pull(dp = 60, ms = 60)
        compose.onAllNodesWithTag(CallTags.REPLY_SHEET).assertCountEquals(0)
    }

    @Test
    fun theShortAnswersGoWithTheRing() {
        var phase by mutableStateOf<CallPhase>(CallPhase.Ringing)
        compose.setContent { Screen(state(phase, incoming = true)) }
        compose.onNodeWithTag(CallTags.REPLY).performClick()
        phase = CallPhase.Ended(CallEnd.MISSED)
        compose.onAllNodesWithTag(CallTags.REPLY_SHEET).assertCountEquals(0)
        status().assertTextEquals("Missed voice call")
    }

    @Test
    fun whatWasSentInsteadOfAnsweringIsShown() {
        show(state(CallPhase.Ended(CallEnd.HUNG_UP), incoming = true).copy(replied = "Can you text me?"))
        status().assertTextEquals("Your message is on its way")
        compose.onNodeWithText("Can you text me?").assertIsDisplayed()
        compose.onNodeWithText("Back to the chat").assertIsDisplayed()
    }

    @Test
    fun anIncomingVideoCallCanBeAnsweredWithVoiceOnly() {
        show(state(CallPhase.Ringing, incoming = true, kind = CallKind.Video))
        status().assertTextEquals("Video call")
        // Each answer's word under it («فقط صدا», «تصویری») is drawn only; TalkBack reads the button's fuller name.
        compose.onNodeWithContentDescription("Answer with voice only").performClick()
        compose.onNodeWithContentDescription("Answer with video").performClick()
        assertEquals(listOf("answerVoiceOnly", "answer"), actions.calls)
    }

    @Test
    fun anOutgoingCallSaysCallingThenRinging() {
        show(state(CallPhase.Placing))
        status().assertTextEquals("Calling…")
        compose.onNodeWithContentDescription("End call").performClick()
        assertEquals(listOf("hangUp"), actions.calls)
        // No minimise button (the design has none): «پیام» leaves the call in its bubble for the chat; Back minimises.
        compose.onAllNodesWithTag(CallTags.MINIMISE).assertCountEquals(0)
        compose.onNodeWithContentDescription("Message").performClick()
        assertEquals("message", actions.calls.last())
    }

    @Test
    fun ringingOutAndConnecting() {
        show(state(CallPhase.Ringing))
        status().assertTextEquals("Ringing…")
    }

    @Test
    fun connectingSaysSo() {
        show(state(CallPhase.Connecting))
        status().assertTextEquals("Connecting…")
    }

    @Test
    fun aLiveCallShowsItsTimerAndTheControls() {
        show(state(CallPhase.Live(since = at(0))))
        status().assertTextEquals("01:05")
        compose.onNodeWithContentDescription("Microphone").performClick()
        compose.onNodeWithContentDescription("Speaker").performClick()
        assertEquals(listOf("mute", "speaker"), actions.calls)
    }

    @Test
    fun theRingsMoveForSomebodyWhoSeesThemOnly() {
        var asked = 0
        var dark = false
        val voice = MutableStateFlow(0f)
        lateinit var beat: CallBeat
        compose.mainClock.autoAdvance = false
        compose.setContent {
            beat = rememberCallBeat(Rings.Ringing, voice, dark = { asked++; dark })
        }
        compose.mainClock.advanceTimeBy(1_000)
        assertTrue("they go out while it rings: ${beat.time}", beat.time > 0.5f)
        assertTrue("the display was asked $asked times in a second", asked in 1..4)
        // At the ear, the screen off.
        dark = true
        compose.mainClock.advanceTimeBy(1_000)
        val stood = beat.time
        compose.mainClock.advanceTimeBy(3_000)
        assertEquals(stood, beat.time)
        dark = false
        compose.mainClock.advanceTimeBy(1_000)
        assertTrue("and on again: ${beat.time} after $stood", beat.time > stood)
    }

    @Test
    fun mutedAndSpeakerAreSaidAsSwitchesUnderFixedNames() {
        var muted by mutableStateOf(true)
        compose.setContent { Screen(state(CallPhase.Live(since = at(0))).copy(muted = muted, speakerOn = true)) }
        // "Microphone, switch, off": the name stays, the state says on or off.
        compose.onNodeWithContentDescription("Microphone").assertIsOff()
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Switch))
        compose.onNodeWithContentDescription("Speaker").assertIsOn()
        muted = false
        compose.onNodeWithContentDescription("Microphone").assertIsOn()
    }

    @Test
    fun aVideoCallHasCameraAndFlipButNoSpeakerSwitch() {
        show(state(CallPhase.Live(since = at(0)), kind = CallKind.Video))
        compose.onNodeWithContentDescription("Camera").assertIsOn().performClick()
        compose.onNodeWithContentDescription("Flip camera").performClick()
        compose.onAllNodesWithTag(CallTags.SPEAKER).assertCountEquals(0)
        assertEquals(listOf("camera", "flip"), actions.calls)
    }

    @Test
    fun cameraControlsWaitForTheAnswer() {
        show(state(CallPhase.Placing, kind = CallKind.Video))
        compose.onNodeWithContentDescription("Camera").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Flip camera").assertIsNotEnabled()
    }

    @Test
    fun reconnectingAndAWeakLinkAreShown() {
        show(state(CallPhase.Live(since = at(0), reconnecting = true)))
        status().assertTextEquals("Reconnecting…")
    }

    @Test
    fun theOtherPersonDroppingOutIsShown() {
        show(state(CallPhase.Live(since = at(0), peerAway = true)))
        status().assertTextEquals("Waiting for \u2068Negar\u2069 to reconnect…")
    }

    @Test
    fun noticesForAWeakLinkHoldAndDegradation() {
        var now by mutableStateOf(state(CallPhase.Live(since = at(0))).copy(weakNetwork = true, degraded = CallDegradation.NO_CAMERA))
        compose.setContent { Screen(now) }
        compose.onNodeWithText("The sound is weak. Give it a moment.").assertIsDisplayed()
        compose.onNodeWithText("Your camera couldn't start. The call goes on as voice.").assertIsDisplayed()
        now = now.copy(onHold = true)
        compose.waitForIdle()
        compose.onNodeWithText("On hold while another call uses the audio").assertIsDisplayed()
        compose.onNodeWithText("The sound is weak. Give it a moment.").assertDoesNotExist()
        compose.onNodeWithContentDescription("Microphone").assertIsNotEnabled()
    }

    @Test
    fun aWeakLinkMovesNoButtonFromUnderAFinger() {
        val quiet = state(CallPhase.Live(since = at(0))).copy(muted = true, degraded = CallDegradation.MICROPHONE_REFUSED)
        var now by mutableStateOf(quiet)
        compose.setContent { Screen(now) }
        val settings = insideBounds(CallTags.NOTICE_SETTINGS)
        now = quiet.copy(weakNetwork = true)
        compose.waitForIdle()
        compose.onNodeWithText("The sound is weak. Give it a moment.").assertIsDisplayed()
        assertEquals(settings, insideBounds(CallTags.NOTICE_SETTINGS))
    }

    @Test
    fun aNetworkThatMayBlockCallsIsSaidOnlyUntilTheyTalk() {
        val warning = "Your network may block calls. If it doesn't connect, try another network."
        var phase: CallPhase by mutableStateOf(CallPhase.Connecting)
        compose.setContent { Screen(state(phase).copy(relayWarning = true)) }
        compose.onNodeWithText(warning).assertIsDisplayed()
        phase = CallPhase.Live(since = at(0))
        compose.waitForIdle()
        compose.onNodeWithText(warning).assertDoesNotExist()
        status().assertTextEquals("01:05")
    }

    @Test
    fun aNoticeThatComesAndGoesMovesNobody() {
        val quiet = state(CallPhase.Live(since = at(0)))
        var now by mutableStateOf(quiet)
        compose.setContent { Screen(now) }
        val (face, status) = listOf(CallTags.FACE_SILHOUETTE, CallTags.STATUS).map(::insideBounds)
        now = quiet.copy(weakNetwork = true, muted = true)
        compose.waitForIdle()
        compose.onNodeWithText("The sound is weak. Give it a moment.").assertIsDisplayed()
        compose.onNodeWithText("Your mic is off").assertIsDisplayed()
        assertEquals(face, insideBounds(CallTags.FACE_SILHOUETTE))
        assertEquals(status, insideBounds(CallTags.STATUS))
        now = quiet
        compose.waitForIdle()
        compose.onAllNodesWithTag(CallTags.NOTICE, useUnmergedTree = true).assertCountEquals(0)
        assertEquals(status, insideBounds(CallTags.STATUS))
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp")
    fun onASmallPhoneThePersonMakesWayForTheNotices() {
        val quiet = state(CallPhase.Live(since = at(0)))
        var now by mutableStateOf(quiet)
        compose.setContent { Screen(now) }
        val before = insideBounds(CallTags.STATUS)
        now = quiet.copy(weakNetwork = true, muted = true)
        compose.waitForIdle()
        val time = insideBounds(CallTags.STATUS)
        assertTrue("they go up from ${before.top}: ${time.top}", time.top < before.top)
        val notices = compose.onAllNodesWithTag(CallTags.NOTICE, useUnmergedTree = true).fetchSemanticsNodes().map { it.boundsInRoot }
        assertEquals(2, notices.size)
        val buttons = bounds(CallTags.CAPSULE).top
        assertTrue("$notices between $time and the buttons at $buttons", notices.all { it.top >= time.bottom && it.bottom + 12f * compose.density.density <= buttons })
    }

    @Test
    fun aRefusedMicrophoneSaysSoAndOffersTheSettings() {
        show(state(CallPhase.Live(since = at(0))).copy(muted = true, degraded = CallDegradation.MICROPHONE_REFUSED))
        compose.onNodeWithText("Allow the microphone so they can hear you.").assertIsDisplayed()
        compose.onNodeWithTag(CallTags.NOTICE_SETTINGS).assertIsDisplayed().performClick()
        assertEquals(listOf("settings"), actions.calls)
    }

    @Test
    fun aNoticeThatSettingsCannotFixOffersNoWayThere() {
        show(state(CallPhase.Live(since = at(0))).copy(muted = true, degraded = CallDegradation.NO_MICROPHONE))
        compose.onAllNodesWithTag(CallTags.NOTICE_SETTINGS).assertCountEquals(0)
    }

    @Test
    fun aHeadsetTurnsTheSpeakerSwitchIntoARouteChoice() {
        show(state(CallPhase.Live(since = at(0))).copy(routes = AudioRoutes(listOf(AudioRoute.Earpiece, AudioRoute.Speaker, AudioRoute.Bluetooth("Car kit")), AudioRoute.Bluetooth("Car kit"))))
        compose.onAllNodesWithTag(CallTags.SPEAKER).assertCountEquals(0)
        compose.onNodeWithTag(CallTags.AUDIO).performClick()
        compose.onNodeWithTag(CallTags.ROUTES).assertIsDisplayed()
        compose.onNodeWithText("Car kit").assertIsDisplayed()
        compose.onNodeWithText("Speaker").performClick()
        assertEquals(listOf("route:Speaker"), actions.calls)
    }

    @Test
    fun aTapOnTheRouteSheetsTitleKeepsItOpen() {
        show(state(CallPhase.Live(since = at(0))).copy(routes = AudioRoutes(listOf(AudioRoute.Earpiece, AudioRoute.Speaker, AudioRoute.Bluetooth("Car kit")), AudioRoute.Bluetooth("Car kit"))))
        compose.onNodeWithTag(CallTags.AUDIO).performClick()
        compose.onNodeWithText("Play the call on").performClick()
        compose.waitForIdle()
        // The title is the sheet's, not the scrim's: the list stays and nothing is chosen.
        compose.onNodeWithTag(CallTags.ROUTES).assertIsDisplayed()
        assertEquals(emptyList<String>(), actions.calls.filter { it.startsWith("route:") })
    }

    @Test
    fun endsSayHowItEndedAndOfferWhatCanBeDone() {
        show(state(CallPhase.Ended(CallEnd.NO_ANSWER)))
        status().assertTextEquals("No answer")
        compose.onNodeWithText("Leave a message").performClick()
        compose.onNodeWithText("Call again").performClick()
        compose.onNodeWithContentDescription("Close").performClick()
        assertEquals(listOf("message", "retry", "done"), actions.calls)
    }

    @Test
    fun aCallThatDroppedIsTriedAgainFirst() {
        show(state(CallPhase.Ended(CallEnd.CONNECTION_LOST)))
        compose.onNodeWithText("Call again").performClick()
        compose.onNodeWithText("Back to the chat").performClick()
        assertEquals(listOf("retry", "message"), actions.calls)
    }

    @Test
    fun aCallThatWasTalkedSaysHowLongAndWithWhom() {
        var talked by mutableStateOf(742L)
        compose.setContent { Screen(state(CallPhase.Ended(CallEnd.PEER_ENDED)).copy(talked = talked)) }
        // One line with the name in it: the name does not stand over it a second time.
        status().assertTextEquals("12-minute call with \u2068Negar\u2069")
        compose.onAllNodesWithText("Negar").assertCountEquals(0)
        for ((seconds, words) in mapOf(0L to "1-second call with", 59L to "59-second call with", 60L to "1-minute call with", 3_600L to "1-hour call with", 3_725L to "1 h 2 min call with")) {
            talked = seconds
            status().assertTextEquals("$words \u2068Negar\u2069")
        }
    }

    @Test
    fun aTalkThatWasCutOffSaysThatNobodyHungUp() {
        var end by mutableStateOf(CallEnd.CONNECTION_LOST)
        compose.setContent { Screen(state(CallPhase.Ended(end)).copy(talked = 742)) }
        status().assertTextEquals("12-minute call with \u2068Negar\u2069")
        compose.onNodeWithTag(CallTags.DETAIL, useUnmergedTree = true).assertTextEquals("The connection dropped while you were talking.")
        compose.onNodeWithTag(CallTags.RETRY).assertIsDisplayed()
        // One of the two hung up: nothing to explain.
        end = CallEnd.PEER_ENDED
        compose.waitForIdle()
        compose.onNodeWithTag(CallTags.DETAIL, useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun aFailureIsSaidInWordsNeverInACode() {
        show(state(CallPhase.Ended(CallEnd.FAILED, detail = "join_timeout")))
        status().assertTextEquals("Couldn't connect the call")
        compose.onNodeWithTag(CallTags.DETAIL, useUnmergedTree = true).assertTextEquals("The connection may be weak. Try again.")
        compose.onNodeWithText("join_timeout", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Call again").assertIsDisplayed()
    }

    @Test
    fun anUnansweredOrRefusedCallBlamesNobody() {
        var end by mutableStateOf(CallEnd.DECLINED)
        compose.setContent { Screen(state(CallPhase.Ended(end))) }
        status().assertTextEquals("They can't talk right now")
        compose.onNodeWithTag(CallTags.DETAIL, useUnmergedTree = true).assertTextEquals("Try again another time.")
        end = CallEnd.NO_ANSWER
        compose.onNodeWithTag(CallTags.DETAIL, useUnmergedTree = true).assertTextEquals("They may be busy right now.")
    }

    @Test
    fun aPlanWithoutCallsShowsTheWayToOne() {
        show(state(CallPhase.Ended(CallEnd.NEEDS_PLAN), kind = CallKind.Video))
        status().assertTextEquals("Calls aren't included in your plan")
        compose.onNodeWithTag(CallTags.DETAIL, useUnmergedTree = true).assertTextEquals("With a subscription you can video call your matches.")
        compose.onNodeWithTag(CallTags.PLANS).performClick()
        compose.onNodeWithText("Back to the chat").performClick()
        assertEquals(listOf("plans", "message"), actions.calls)
        // Ringing again would be refused again.
        compose.onAllNodesWithTag(CallTags.RETRY).assertCountEquals(0)
    }

    @Test
    fun withoutTheMicrophoneTheScreenPointsToTheSettings() {
        show(state(CallPhase.Ended(CallEnd.NO_MICROPHONE)))
        status().assertTextEquals("Calls need the microphone")
        compose.onNodeWithTag(CallTags.DETAIL, useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Open settings").performClick()
        assertEquals(listOf("settings"), actions.calls)
    }

    @Test
    fun withTheMicrophoneAllowedTheScreenOffersTheCall() {
        show(state(CallPhase.Ended(CallEnd.NO_MICROPHONE)).copy(microphoneAllowed = true))
        status().assertTextEquals("Your microphone is ready")
        compose.onNodeWithTag(CallTags.DETAIL, useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag(CallTags.SETTINGS).assertDoesNotExist()
        compose.onNodeWithText("Call again").performClick()
        compose.onNodeWithText("Back to the chat").performClick()
        assertEquals(listOf("retry", "message"), actions.calls)
    }

    @Test
    fun turnedOffMeanwhileThereIsNoCallingAgain() {
        var end by mutableStateOf(CallEnd.NO_ANSWER)
        compose.setContent { Screen(state(CallPhase.Ended(end)).copy(offered = false, microphoneAllowed = true)) }
        for (each in CallEnd.entries.filter { it.retryable || it == CallEnd.NO_MICROPHONE }) {
            end = each
            compose.waitForIdle()
            compose.onNodeWithTag(CallTags.RETRY).assertDoesNotExist()
            compose.onNodeWithTag(CallTags.MESSAGE).assertIsDisplayed()
        }
    }

    @Test
    fun aMissedVideoCallSaysSoAndOffersNoRetryToTheCallee() {
        show(state(CallPhase.Ended(CallEnd.MISSED), incoming = true, kind = CallKind.Video))
        status().assertTextEquals("Missed video call")
        compose.onAllNodesWithTag(CallTags.RETRY).assertCountEquals(0)
    }

    @Test
    fun theEndGoesOnATapAnywhereOnIt() {
        show(state(CallPhase.Ended(CallEnd.PEER_ENDED)).copy(talked = 742, safety = true))
        touchPage { click(Offset(centerX, height * 0.2f)) }
        assertEquals(listOf("done"), actions.calls)
        assertEquals("held while the finger was on it", listOf(true, false), actions.holds)
    }

    @Test
    fun aButtonOfTheEndIsNoTapOnThePage() {
        show(state(CallPhase.Ended(CallEnd.PEER_ENDED)).copy(talked = 742, safety = true))
        compose.onNodeWithTag(CallTags.REPORT).performClick()
        compose.onNodeWithText("Back to the chat").performClick()
        assertEquals(listOf("report", "message"), actions.calls)
    }

    @Test
    fun theEndNeverGoesFromUnderAFinger() {
        show(state(CallPhase.Ended(CallEnd.MISSED), incoming = true).copy(safety = true))
        // On the way to the report link, which it has not reached yet.
        touchPage { down(Offset(centerX, height * 0.7f)) }
        assertEquals(listOf(true), actions.holds)
        assertEquals(emptyList<String>(), actions.calls)
        touchPage { up() }
        assertEquals(listOf(true, false), actions.holds)
    }

    @Test
    fun anEndThatWaitsForAnAnswerStaysOnATap() {
        show(state(CallPhase.Ended(CallEnd.NO_ANSWER)))
        touchPage { click(Offset(centerX, height * 0.2f)) }
        assertEquals("the way out is its own button", emptyList<String>(), actions.calls)
    }

    @Test
    fun refusalsHaveTheirOwnWords() {
        val words = mapOf(
            CallEnd.NOT_ALLOWED to "You both need to allow calls first",
            CallEnd.CALLER_BUSY to "You're already on a call",
            CallEnd.CALLS_OFF to "Calls aren't available right now",
            CallEnd.UNAVAILABLE to "This call can't be made",
            CallEnd.LIMIT_REACHED to "Calls are busy right now. Try again in a moment.",
            CallEnd.RATE_LIMITED to "Too many calls. Try again in a minute.",
            CallEnd.OFFLINE to "You're offline",
            CallEnd.ANSWERED_ELSEWHERE to "Answered on another device",
            CallEnd.DECLINED_ELSEWHERE to "Declined on another device",
            CallEnd.CANCELLED to "Call cancelled",
            CallEnd.CONNECTION_LOST to "Call dropped",
        )
        var end by mutableStateOf(words.keys.first())
        compose.setContent { Screen(state(CallPhase.Ended(end))) }
        for ((each, said) in words) {
            end = each
            compose.waitForIdle()
            status().assertTextEquals(said)
        }
    }

    @Test
    fun theStatusLineIsALiveRegionButTheTimerIsNot() {
        show(state(CallPhase.Placing))
        status().assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.LiveRegion))
    }

    private fun centreX(tag: String) = compose.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot.center.x

    private fun bounds(tag: String) = compose.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot

    /** The same of something inside another node, which TalkBack does not stop at. */
    private fun insideBounds(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot

    @Test
    fun aVoiceCallsButtonsStandEvenlyAroundTheRedOneInTheMiddle() {
        compose.setContent { Screen(state(CallPhase.Live(since = at(0))).copy(safety = true)) }
        // Speaker, microphone, end, message, more: in this order, none over another.
        val row = listOf(CallTags.SPEAKER, CallTags.MUTE, CallTags.HANG_UP, CallTags.MESSAGE, CallTags.MENU)
        row.map(::bounds).zipWithNext { a, b -> assertTrue("$a then $b", a.right <= b.left + 0.5f) }
        val (speaker, mic, end, message, more) = row.map(::centreX)
        assertEquals("the red one in the very middle", bounds(CallTags.SCREEN).center.x, end, 1f)
        assertEquals("the two sides mirror each other", end - mic, message - end, 1f)
        assertEquals(end - speaker, more - end, 1f)
    }

    @Test
    fun nothingMovesAsTheServerNamesTheCall() {
        // Until then there is nothing to report, and the menu's place waits empty.
        var safety by mutableStateOf(false)
        compose.setContent { Screen(state(CallPhase.Placing).copy(safety = safety)) }
        val before = listOf(CallTags.SPEAKER, CallTags.MUTE, CallTags.HANG_UP, CallTags.MESSAGE).map(::bounds)
        compose.onAllNodesWithTag(CallTags.MENU).assertCountEquals(0)
        safety = true
        compose.onNodeWithTag(CallTags.MENU).assertIsDisplayed()
        assertEquals(before, listOf(CallTags.SPEAKER, CallTags.MUTE, CallTags.HANG_UP, CallTags.MESSAGE).map(::bounds))
    }

    @Test
    fun theEndButtonIsInTheMiddleOfAVideoCall() {
        compose.setContent { Screen(state(CallPhase.Live(since = at(0)), kind = CallKind.Video)) }
        val screen = compose.onNodeWithTag(CallTags.SCREEN).fetchSemanticsNode().boundsInRoot
        assertEquals(screen.center.x, centreX(CallTags.HANG_UP), 2f)
        assertEquals(screen.center.x - centreX(CallTags.FLIP), centreX(CallTags.MESSAGE) - screen.center.x, 2f)
    }

    @Test
    @Config(qualifiers = "w360dp-h740dp")
    fun aHeadsetOnAVideoCallKeepsEveryButtonA48DpTargetOnANarrowPhone() {
        val headset = AudioRoutes(listOf(AudioRoute.Earpiece, AudioRoute.Speaker, AudioRoute.Wired), AudioRoute.Wired)
        var cameraOn by mutableStateOf(true)
        compose.setContent { Screen(state(CallPhase.Live(since = at(0)), kind = CallKind.Video).copy(routes = headset, cameraOn = cameraOn)) }
        val min = 48f * compose.density.density - 0.5f
        val tags = listOf(CallTags.FLIP, CallTags.MUTE, CallTags.HANG_UP, CallTags.CAMERA, CallTags.AUDIO, CallTags.MESSAGE)
        tags.forEach { tag ->
            val bounds = compose.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot
            assertTrue("$tag is ${bounds.width} x ${bounds.height}", bounds.width >= min && bounds.height >= min)
        }
        // None overlaps the next one; where the sound goes stands in the corner over them, out of the crowd.
        val edges = tags.minus(CallTags.AUDIO).map(::bounds).sortedBy { it.left }
        edges.zipWithNext().forEach { (a, b) -> assertTrue("$a overlaps $b", a.right <= b.left + 0.5f) }
        assertTrue(bounds(CallTags.AUDIO).bottom < edges.minOf { it.top })
        // The camera off: where the sound goes takes the flip's place beside the others.
        val flip = bounds(CallTags.FLIP)
        cameraOn = false
        compose.waitForIdle()
        compose.onAllNodesWithTag(CallTags.FLIP).assertCountEquals(0)
        assertEquals(flip, bounds(CallTags.AUDIO))
        val screen = compose.onNodeWithTag(CallTags.SCREEN).fetchSemanticsNode().boundsInRoot
        assertEquals(screen.center.x, centreX(CallTags.HANG_UP), 2f)
    }

    @Test
    fun aLiveTimerIsNotReadEverySecond() {
        show(state(CallPhase.Live(since = at(0))))
        status().assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.LiveRegion))
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun persianIsRightToLeftWithPersianDigits() {
        show(state(CallPhase.Live(since = at(0))))
        status().assertTextEquals("۰۱:۰۵")
        compose.onNodeWithContentDescription("میکروفون").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "fa-w411dp-h891dp")
    fun persianRing() {
        show(state(CallPhase.Ringing, incoming = true, kind = CallKind.Video))
        status().assertTextEquals("تماس تصویری")
        compose.onNodeWithContentDescription("رد").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "tr-w411dp-h891dp")
    fun turkish() {
        show(state(CallPhase.Placing))
        status().assertTextEquals("Aranıyor…")
    }

    @Test
    @Config(qualifiers = "w411dp-h360dp-land")
    fun aPhoneOnItsSideKeepsTheEndButtonOnScreen() {
        show(state(CallPhase.Live(since = at(0))))
        compose.onNodeWithContentDescription("End call").assertIsDisplayed()
    }
}
