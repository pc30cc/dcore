package app.core.feature.call

import app.core.common.Clock
import app.core.model.Call
import app.core.model.CallAcceptance
import app.core.model.CallOutcome
import app.core.model.ConversationPeer
import app.core.model.CallKind
import app.core.model.CallRole
import app.core.model.CallState
import app.core.model.Id
import app.core.model.Photo
import app.core.model.Wire
import app.core.push.IncomingCallLink
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The one call on the phone: asked for, placed after the permissions, rung,
 * answered before any permission dialog, minimised, and closed by itself.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class CallControllerTest {

    private class App(
        scope: TestScope,
        cachedFace: suspend (Id) -> ConversationPeer? = { null },
        touchExploration: () -> Boolean = { false },
        locked: () -> Boolean = { false },
        lingerMs: Long = CallController.END_LINGER_MS,
    ) {
        val api = ScriptedCallApi()
        val signals = CallSignals().apply { setRealtimeConnected(true) }
        val ringsEnded = mutableListOf<Pair<Id, CallEnd>>()
        /** The runtime permissions this phone holds. */
        val granted = mutableSetOf<String>()
        val rooms = mutableListOf<FakeCallRoom>()
        val dispatcher = StandardTestDispatcher(scope.testScheduler)
        val controller = CallController(
            newSession = { kind ->
                MatchCallSession(
                    api = api,
                    room = FakeCallRoom().also { rooms += it },
                    signals = signals,
                    ringback = SilentRingback,
                    foreground = NoCallForeground,
                    clock = Clock { T0 + scope.testScheduler.currentTime },
                    dispatcher = dispatcher,
                )
            },
            scope = scope.backgroundScope,
            onRingEnded = { id, end -> ringsEnded += id to end },
            lingerMs = { lingerMs },
            cachedFace = cachedFace,
            hasPermission = { it in granted },
            touchExploration = touchExploration,
            locked = locked,
        )
    }

    private val peer = CallPeer("500", "Negar")
    private fun link(answer: Boolean = false, callId: String = "9001", kind: CallKind = CallKind.Audio) =
        IncomingCallLink(callId, "500", kind, "Negar", null, answer, at(45_000))

    @Test
    fun theCallButtonWaitsForThePermissionsThenPlaces() = runTest {
        val app = App(this)
        assertTrue(app.controller.requestCall(peer, CallKind.Video))
        assertEquals(CallRequest.Place(peer, CallKind.Video), app.controller.pending.value)
        assertNull("nothing rings before the permissions are answered", app.controller.session.value)
        app.controller.place(peer, CallKind.Video, microphone = true, camera = false)
        runCurrent()
        assertNull(app.controller.pending.value)
        val session = app.controller.session.value!!
        assertFalse("a refused camera places the video call with it off", session.cameraOn.value)
        assertEquals(listOf("place"), app.api.log)
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun withoutTheMicrophoneTheScreenSaysWhyAndNothingIsPlaced() = runTest {
        val app = App(this)
        app.controller.requestCall(peer, CallKind.Audio)
        app.controller.place(peer, CallKind.Audio, microphone = false, camera = false)
        runCurrent()
        assertEquals(CallPhase.Ended(CallEnd.NO_MICROPHONE), app.controller.session.value!!.phase.value)
        assertTrue(app.api.log.isEmpty())
        advanceTimeBy(10_000)
        runCurrent()
        assertTrue("it stays until closed: the person has something to do", app.controller.session.value != null)
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun aSecondCallWhileOneIsOnBringsTheFirstBack() = runTest {
        val app = App(this)
        app.controller.place(peer, CallKind.Audio, microphone = true, camera = false)
        runCurrent()
        app.controller.minimise()
        assertTrue(app.controller.minimised.value)
        assertFalse(app.controller.requestCall(CallPeer("501", "Elif"), CallKind.Audio))
        assertFalse(app.controller.minimised.value)
        assertNull(app.controller.pending.value)
        assertFalse("and a ring for another call is not opened over it", app.controller.openRing(link(callId = "9002")))
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun theRingsTapOpensOneRingScreenAndItsEndTakesTheRingDown() = runTest {
        val app = App(this)
        assertTrue(app.controller.openRing(link()))
        runCurrent()
        val session = app.controller.session.value!!
        assertTrue(app.controller.openRing(link()))
        assertSame("the same call: the same screen", session, app.controller.session.value)
        app.signals.onRealtimeCall(testCall(role = CallRole.Callee, state = CallState.Missed))
        runCurrent()
        assertEquals(listOf("9001" to CallEnd.MISSED), app.ringsEnded)
        advanceTimeBy(CallController.END_LINGER_MS + 100)
        runCurrent()
        assertNull("a missed call closes by itself", app.controller.session.value)
    }

    @Test
    fun aRingTakesTheFaceTheChatStoredForItsConversation() = runTest {
        val stored = Photo(id = "1", w = 640, h = 800, blurhash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj", url = "https://cdn.example.test/p/1/1/320.webp?sig=a")
        val asked = mutableListOf<Id>()
        val app = App(this, cachedFace = { id -> asked += id; ConversationPeer("bnegar2kq7xm4", "Negar", stored, verified = true).takeIf { id == "500" } })
        // The ring brought a name and no photo.
        assertTrue(app.controller.openRing(link()))
        runCurrent()
        val peer = app.controller.session.value!!.peer.value
        assertEquals(listOf("500"), asked)
        assertEquals(stored.url, peer.photoUrl)
        assertEquals("the blurhash, drawn while the photo loads", stored.blurhash, peer.blurhash)
        assertEquals("Negar", peer.name)
        assertTrue("the verified mark the chat stored", peer.verified)
        assertEquals("the person, for a report from the call", "bnegar2kq7xm4", peer.peerId)
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun aReportBeingAskedHoldsTheEndedScreenUntilItIsDone() = runTest {
        val app = App(this)
        assertTrue(app.controller.openRing(link()))
        runCurrent()
        // The report sheet opens on the ring; the call ends under it.
        app.controller.holdEnded()
        app.signals.onRealtimeCall(testCall(role = CallRole.Callee, state = CallState.Missed))
        runCurrent()
        advanceTimeBy(CallController.END_LINGER_MS * 3)
        runCurrent()
        assertTrue("held while the report is asked", app.controller.session.value != null)
        // Sent or dismissed: it closes by itself after the usual moment.
        app.controller.releaseEnded()
        advanceTimeBy(CallController.END_LINGER_MS + 100)
        runCurrent()
        assertNull(app.controller.session.value)
    }

    @Test
    fun aHoldOnAnEndedCallStopsItClosingAndOnlyThatCall() = runTest {
        val app = App(this)
        assertTrue(app.controller.openRing(link()))
        runCurrent()
        app.signals.onRealtimeCall(testCall(role = CallRole.Callee, state = CallState.Missed))
        runCurrent()
        // Report pressed on the ended screen, before it closed.
        app.controller.holdEnded()
        advanceTimeBy(CallController.END_LINGER_MS * 3)
        runCurrent()
        val held = app.controller.session.value
        assertTrue(held != null)
        // Closed by the person: the hold goes with the call, and the next call closes by itself again.
        app.controller.dismiss()
        runCurrent()
        assertTrue(app.controller.openRing(link(callId = "9002")))
        runCurrent()
        app.signals.onRealtimeCall(testCall(id = "9002", role = CallRole.Callee, state = CallState.Missed))
        runCurrent()
        advanceTimeBy(CallController.END_LINGER_MS + 100)
        runCurrent()
        assertNull(app.controller.session.value)
    }

    @Test
    fun aRingWhoseConversationIsNotStoredKeepsWhatItBrought() = runTest {
        val app = App(this, cachedFace = { error("the cache is closed") })
        val withPhoto = IncomingCallLink("9001", "500", CallKind.Audio, "Negar", "https://cdn.example.test/p/2/1/320.webp?sig=b", false, at(45_000))
        assertTrue(app.controller.openRing(withPhoto))
        runCurrent()
        val peer = app.controller.session.value!!.peer.value
        assertEquals(withPhoto.peerPhotoUrl, peer.photoUrl)
        assertNull(peer.blurhash)
        assertEquals("the ring still rings", CallPhase.Ringing, app.controller.session.value!!.phase.value)
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun aRingCannotBeMinimisedButAnAnsweredCallCan() = runTest {
        val app = App(this)
        app.controller.openRing(link())
        runCurrent()
        app.controller.minimise()
        assertFalse(app.controller.minimised.value)
        app.controller.requestAnswer(withVideo = true)
        runCurrent()
        app.controller.minimise()
        assertTrue(app.controller.minimised.value)
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun endOnTheNotificationHangsUpTheCallOnScreen() = runTest {
        val app = App(this)
        app.controller.place(peer, CallKind.Audio, microphone = true, camera = false)
        runCurrent()
        assertFalse(app.controller.hangUpFromNotification("1234"))
        assertTrue(app.controller.hangUpFromNotification("9001"))
        runCurrent()
        assertEquals(CallPhase.Ended(CallEnd.HUNG_UP), app.controller.session.value?.phase?.value)
        assertEquals(listOf("place", "end"), app.api.log)
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun callAgainAfterNoAnswerAsksAfresh() = runTest {
        val app = App(this)
        app.controller.place(peer, CallKind.Audio, microphone = true, camera = false)
        runCurrent()
        app.signals.onRealtimeCall(testCall(state = CallState.Missed))
        runCurrent()
        assertEquals(CallEnd.NO_ANSWER, (app.controller.session.value!!.phase.value as CallPhase.Ended).end)
        app.controller.retry()
        assertNull(app.controller.session.value)
        assertEquals(CallRequest.Place(peer, CallKind.Audio), app.controller.pending.value)
    }

    @Test
    fun callAgainWithNothingLeftToAskTakesTheOldCallsPlaceAtOnce() = runTest {
        val app = App(this)
        app.granted += CallPermissions.MICROPHONE
        app.controller.place(peer, CallKind.Audio, microphone = true, camera = false)
        runCurrent()
        app.signals.onRealtimeCall(testCall(state = CallState.Missed))
        runCurrent()
        val old = app.controller.session.value!!
        app.controller.retry()
        val new = app.controller.session.value
        assertTrue("there is a call on screen all along", new != null && new !== old)
        assertEquals(CallPhase.Placing, new?.phase?.value)
        assertNull("the phone is not asked again", app.controller.pending.value)
        runCurrent()
        assertTrue("the old call let go of its room", app.rooms.first().released)
        assertEquals(listOf("place", "place"), app.api.log)
        app.controller.dismiss()
        runCurrent()
    }

    // MARK: - Who the call is with, and how long its ended screen stays

    private val stored: suspend (Id) -> ConversationPeer? = { id -> ConversationPeer("bcached0000001", "Negar", null).takeIf { id == "500" } }

    @Test
    fun theCallsOwnPeerIdComesBeforeTheCaches() = runTest {
        val app = App(this, cachedFace = stored)
        app.controller.openRing(link())
        runCurrent()
        val session = app.controller.session.value!!
        assertEquals("the cache, while the call has not said", "bcached0000001", session.peer.value.peerId)
        app.signals.onRealtimeCall(testCall(role = CallRole.Callee, state = CallState.Ringing, peerId = "bnegar2kq7xm4"))
        runCurrent()
        assertEquals("bnegar2kq7xm4", session.peer.value.peerId)
        assertTrue(session.peer.value.reportable)
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun aCallFromSomeoneNotStoredLearnsWhoTheyAreFromTheAnswer() = runTest {
        val app = App(this)
        app.granted += CallPermissions.MICROPHONE
        app.api.accept = { id -> CallAcceptance(testCall(id = id, role = CallRole.Callee, state = CallState.Connecting, peerId = "bnegar2kq7xm4"), testToken()) }
        app.controller.openRing(link())
        runCurrent()
        val session = app.controller.session.value!!
        assertNull(session.peer.value.peerId)
        assertFalse("nobody to report yet: no report or block offered", session.peer.value.reportable)
        app.controller.requestAnswer(withVideo = false)
        runCurrent()
        assertEquals("bnegar2kq7xm4", session.peer.value.peerId)
        assertTrue(session.peer.value.reportable)
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun aPlacedCallLearnsWhoItIsWithFromItsCreate() = runTest {
        val app = App(this)
        app.api.place = { conversation, kind -> testCall(conversationId = conversation, kind = kind, peerId = "bnegar2kq7xm4") }
        app.controller.place(peer, CallKind.Audio, microphone = true, camera = false)
        runCurrent()
        assertEquals("bnegar2kq7xm4", app.controller.session.value!!.peer.value.peerId)
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun theCallNamesItsPeerOnTheWireAndAnOlderServerDoesNot() {
        val call = """{"id":"9001","conversationId":"500","kind":"audio","role":"callee","state":"ringing","placedAt":"2026-11-06T09:15:00.000Z"}"""
        assertNull(Wire.json.decodeFromString(Call.serializer(), call).peerId)
        val named = call.replace("\"conversationId\":\"500\",", "\"conversationId\":\"500\",\"peerId\":\"bnegar2kq7xm4\",")
        assertEquals("bnegar2kq7xm4", Wire.json.decodeFromString(Call.serializer(), named).peerId)
    }

    @Test
    fun anEndedScreenStaysForAMomentAndAsLongAsAFingerIsOnIt() = runTest {
        val app = App(this, cachedFace = stored)
        app.controller.openRing(link())
        runCurrent()
        app.signals.onRealtimeCall(testCall(role = CallRole.Callee, state = CallState.Missed))
        runCurrent()
        assertTrue("report and block are offered there", app.controller.session.value!!.peer.value.reportable)
        advanceTimeBy(CallController.END_LINGER_MS - 200)
        // A finger comes down on the way to report.
        app.controller.holdEnded()
        advanceTimeBy(CallController.END_LINGER_MS * 5)
        runCurrent()
        assertTrue("nothing leaves from under a finger", app.controller.session.value != null)
        app.controller.releaseEnded()
        advanceTimeBy(CallController.END_LINGER_MS - 100)
        runCurrent()
        assertTrue("a whole moment again once it is up", app.controller.session.value != null)
        advanceTimeBy(200)
        runCurrent()
        assertNull(app.controller.session.value)
    }

    @Test
    fun anEndedScreenStaysAsLongAsTheAccessibilitySettingsAsk() = runTest {
        val app = App(this, cachedFace = stored, lingerMs = 30_000)
        app.controller.openRing(link())
        runCurrent()
        app.signals.onRealtimeCall(testCall(role = CallRole.Callee, state = CallState.Missed))
        runCurrent()
        advanceTimeBy(29_000)
        runCurrent()
        assertTrue(app.controller.session.value != null)
        advanceTimeBy(1_100)
        runCurrent()
        assertNull(app.controller.session.value)
    }

    @Test
    fun underTalkBackAnEndedScreenOfferingReportAndBlockClosesOnlyWhenClosed() = runTest {
        val app = App(this, cachedFace = stored, touchExploration = { true })
        app.controller.openRing(link())
        runCurrent()
        app.signals.onRealtimeCall(testCall(role = CallRole.Callee, state = CallState.Missed))
        runCurrent()
        advanceTimeBy(60_000)
        runCurrent()
        assertTrue(app.controller.session.value != null)
        app.controller.dismiss()
        assertNull(app.controller.session.value)

        // Nothing to report there: it closes by itself as before.
        val other = App(this, touchExploration = { true })
        other.controller.openRing(link())
        runCurrent()
        other.signals.onRealtimeCall(testCall(role = CallRole.Callee, state = CallState.Missed))
        runCurrent()
        advanceTimeBy(CallController.END_LINGER_MS + 100)
        runCurrent()
        assertNull(other.controller.session.value)
    }

    @Test
    fun aCallEndingOnALockedPhoneClosesAsBeforeWhateverItOffers() = runTest {
        // A known person and TalkBack on, but the keyguard is up: report and block need an unlock first.
        val app = App(this, cachedFace = stored, touchExploration = { true }, locked = { true })
        app.controller.openRing(link())
        runCurrent()
        assertTrue(app.controller.session.value!!.peer.value.reportable)
        app.signals.onRealtimeCall(testCall(role = CallRole.Callee, state = CallState.Missed))
        runCurrent()
        advanceTimeBy(CallController.END_LINGER_MS + 100)
        runCurrent()
        assertNull(app.controller.session.value)
    }

    @Test
    fun aBlockedPersonsEndedScreenOffersNothingAndClosesAsBefore() = runTest {
        val app = App(this, cachedFace = stored, touchExploration = { true })
        app.controller.openRing(link())
        runCurrent()
        val session = app.controller.session.value!!
        // Blocked from the call's menu: the block ends the ring, the result is said, then the hold goes.
        app.controller.holdEnded()
        session.peerBlocked()
        assertFalse(session.peer.value.reportable)
        app.signals.onRealtimeCall(testCall(role = CallRole.Callee, state = CallState.Missed))
        runCurrent()
        app.controller.releaseEnded()
        advanceTimeBy(CallController.END_LINGER_MS + 100)
        runCurrent()
        assertNull("no new wait for a person already blocked", app.controller.session.value)
    }

    @Test
    fun theBubbleDropsAHoldAndClosesAsBefore() = runTest {
        val app = App(this, cachedFace = stored)
        app.granted += CallPermissions.MICROPHONE
        app.controller.openRing(link())
        runCurrent()
        app.controller.requestAnswer(withVideo = false)
        runCurrent()
        // A report was being asked when the call went to the bubble.
        app.controller.holdEnded()
        app.controller.minimise()
        assertTrue(app.controller.minimised.value)
        app.signals.onRealtimeCall(testCall(role = CallRole.Callee, state = CallState.Ended, outcome = CallOutcome.Completed))
        runCurrent()
        assertTrue(app.controller.session.value!!.phase.value.isOver)
        advanceTimeBy(CallController.END_LINGER_MS + 100)
        runCurrent()
        assertNull(app.controller.session.value)
    }

    // MARK: - Answering before the permissions

    @Test
    fun answerSendsTheAcceptAtOnceThenAsksForTheMicrophone() = runTest {
        val app = App(this)
        app.controller.openRing(link())
        runCurrent()
        val grant = app.controller.requestAnswer(withVideo = false)
        runCurrent()
        assertEquals("the accept goes before any dialog", listOf("accept"), app.api.log)
        assertEquals(CallRequest.Grant("9001", listOf(CallPermissions.MICROPHONE)), grant)
        assertEquals(grant, app.controller.pending.value)
        val session = app.controller.session.value!!
        assertTrue("joined muted until the microphone is allowed", session.muted.value)
        assertEquals(MicrophoneAccess.ASKING, session.microphone.value)
        assertEquals("nothing is published that may not record", false, app.rooms.last().wantedMicrophone)
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun aDialogLeftOpenPastTheRingsEndDoesNotMissAnAnsweredCall() = runTest {
        val app = App(this)
        app.controller.openRing(link())
        runCurrent()
        advanceTimeBy(40_000)
        runCurrent()
        val grant = app.controller.requestAnswer(withVideo = false)!!
        runCurrent()
        app.signals.onRealtimeCall(testCall(role = CallRole.Callee, state = CallState.Active))
        runCurrent()
        // Past the ring's own end and the server's expiry, with the dialog still up.
        advanceTimeBy(30_000)
        runCurrent()
        val session = app.controller.session.value!!
        assertTrue("${session.phase.value}", session.phase.value is CallPhase.Live)
        assertTrue(app.ringsEnded.none { it.second == CallEnd.MISSED })

        app.controller.permissionsAnswered(grant, mapOf(CallPermissions.MICROPHONE to true))
        runCurrent()
        assertNull(app.controller.pending.value)
        assertFalse("allowed: the call unmutes", session.muted.value)
        assertEquals(MicrophoneAccess.GRANTED, session.microphone.value)
        assertEquals(true, app.rooms.last().microphone)
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun everythingAllowedAsksNothing() = runTest {
        val app = App(this)
        app.granted += CallPermissions.MICROPHONE
        app.controller.openRing(link())
        runCurrent()
        assertNull(app.controller.requestAnswer(withVideo = false))
        runCurrent()
        assertNull(app.controller.pending.value)
        assertEquals(listOf("accept"), app.api.log)
        assertFalse(app.controller.session.value!!.muted.value)
        assertEquals(true, app.rooms.last().wantedMicrophone)
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun voiceOnlyOnAVideoCallNeverAsksForTheCamera() = runTest {
        val nothing = App(this)
        nothing.controller.openRing(link(kind = CallKind.Video))
        runCurrent()
        assertEquals(CallRequest.Grant("9001", listOf(CallPermissions.MICROPHONE)), nothing.controller.requestAnswer(withVideo = false))
        runCurrent()
        nothing.controller.dismiss()
        runCurrent()

        val microphone = App(this)
        microphone.granted += CallPermissions.MICROPHONE
        microphone.controller.openRing(link(kind = CallKind.Video))
        runCurrent()
        assertNull(microphone.controller.requestAnswer(withVideo = false))
        runCurrent()
        assertEquals(false, microphone.rooms.last().wantedVideo)
        microphone.controller.dismiss()
        runCurrent()
    }

    @Test
    fun aVideoAnswerAsksForTheCameraWhileItConnects() = runTest {
        val app = App(this)
        app.granted += CallPermissions.MICROPHONE
        app.controller.openRing(link(kind = CallKind.Video))
        runCurrent()
        val grant = app.controller.requestAnswer(withVideo = true)!!
        runCurrent()
        assertEquals(CallRequest.Grant("9001", listOf(CallPermissions.CAMERA)), grant)
        assertEquals(listOf("accept"), app.api.log)
        val session = app.controller.session.value!!
        assertFalse("the camera waits for its permission", session.cameraOn.value)
        assertEquals(false, app.rooms.last().wantedVideo)

        app.controller.permissionsAnswered(grant, mapOf(CallPermissions.CAMERA to true))
        runCurrent()
        assertTrue(session.cameraOn.value)
        assertTrue(app.rooms.last().log.contains("camera:true"))
        app.controller.dismiss()
        runCurrent()
    }

    @Test
    fun aRefusedMicrophoneKeepsTheCallUpAndSaysSo() = runTest {
        val app = App(this)
        app.controller.openRing(link())
        runCurrent()
        val grant = app.controller.requestAnswer(withVideo = false)!!
        runCurrent()
        app.controller.permissionsAnswered(grant, mapOf(CallPermissions.MICROPHONE to false))
        runCurrent()
        val session = app.controller.session.value!!
        assertFalse(session.phase.value.isOver)
        assertEquals(CallDegradation.MICROPHONE_REFUSED, session.degraded.value)
        assertEquals(MicrophoneAccess.REFUSED, session.microphone.value)
        // The picture-in-picture window's mute cannot ask: it changes nothing rather than show a silent live microphone.
        session.toggleMute()
        runCurrent()
        assertTrue(session.muted.value)
        assertFalse(app.rooms.last().log.contains("mic:true"))
        app.controller.dismiss()
        runCurrent()
    }
}
