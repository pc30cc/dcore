package app.core.feature.call

import android.content.pm.ServiceInfo
import app.core.model.CallKind
import app.core.model.CallOutcome
import app.core.model.CallRole
import app.core.model.CallState
import app.core.model.CallSwitches
import app.core.model.Photo
import app.core.push.RingStopReason
import app.core.ui.theme.Touch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

/** How the server's call states read on each side, the permissions a call asks for, and the service's types. */
class CallRulesTest {

    @Test
    fun theServersStatesReadForEachSide() {
        fun end(state: CallState, role: CallRole, outcome: CallOutcome? = null, answeredHere: Boolean = false) =
            CallEnd.resolve(testCall(role = role, state = state, outcome = outcome), answeredHere)
        assertNull(end(CallState.Ringing, CallRole.Caller))
        assertNull(end(CallState.Active, CallRole.Caller))
        assertNull(end(CallState.Connecting, CallRole.Callee, answeredHere = true))
        assertEquals(CallEnd.ANSWERED_ELSEWHERE, end(CallState.Connecting, CallRole.Callee))
        assertEquals(CallEnd.NO_ANSWER, end(CallState.Missed, CallRole.Caller))
        assertEquals(CallEnd.MISSED, end(CallState.Missed, CallRole.Callee))
        assertEquals(CallEnd.CANCELLED, end(CallState.Cancelled, CallRole.Callee))
        assertEquals(CallEnd.DECLINED, end(CallState.Ended, CallRole.Caller, CallOutcome.Declined))
        assertEquals(CallEnd.DECLINED_ELSEWHERE, end(CallState.Ended, CallRole.Callee, CallOutcome.Declined))
        assertEquals(CallEnd.PEER_ENDED, end(CallState.Ended, CallRole.Callee, CallOutcome.Completed))
        assertEquals(CallEnd.FAILED, end(CallState.Ended, CallRole.Caller, CallOutcome.Failed))
        assertNull("a state this build does not know degrades to 'still on'", end(CallState.Unknown, CallRole.Caller))
    }

    @Test
    fun ringStopsReadAsEnds() {
        assertEquals(CallEnd.CANCELLED, CallEnd.of(RingStopReason.CANCELLED))
        assertEquals(CallEnd.MISSED, CallEnd.of(RingStopReason.MISSED))
        assertEquals(CallEnd.ANSWERED_ELSEWHERE, CallEnd.of(RingStopReason.ANSWERED_ELSEWHERE))
        assertEquals(CallEnd.DECLINED_ELSEWHERE, CallEnd.of(RingStopReason.DECLINED))
        assertEquals(CallEnd.PEER_ENDED, CallEnd.of(RingStopReason.ENDED))
    }

    @Test
    fun aCallAsksForTheMicrophoneAndTheCameraOnlyWhenItWillBeUsedAndNeverBluetooth() {
        assertEquals(listOf(CallPermissions.MICROPHONE), CallPermissions.needed(CallKind.Audio, withVideo = true))
        assertEquals(listOf(CallPermissions.MICROPHONE, CallPermissions.CAMERA), CallPermissions.needed(CallKind.Video, withVideo = true))
        assertEquals("voice only asks for no camera", listOf(CallPermissions.MICROPHONE), CallPermissions.needed(CallKind.Video, withVideo = false))
        for (kind in CallKind.entries) {
            for (video in listOf(true, false)) {
                assertFalse("$kind video=$video", "android.permission.BLUETOOTH_CONNECT" in CallPermissions.needed(kind, video))
            }
        }
    }

    @Test
    fun whatIsAlreadyGrantedIsNotAskedAndTheDialogsAnswersWin() {
        val granted = setOf(CallPermissions.MICROPHONE)
        val needed = CallPermissions.needed(CallKind.Video, withVideo = true)
        assertEquals(listOf(CallPermissions.CAMERA), CallPermissions.missing(needed) { it in granted })
        val got = CallPermissions.outcome(mapOf(CallPermissions.CAMERA to false)) { it in granted }
        assertTrue(got.microphone)
        assertFalse(got.camera)
    }

    @Test
    fun theServiceIsTypedForWhatIsGranted() {
        val mic = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        val camera = ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
        assertEquals(0, OngoingCallTypes.of(sdk = 28, video = true, microphoneGranted = true, cameraGranted = true))
        assertEquals(mic, OngoingCallTypes.of(sdk = 34, video = false, microphoneGranted = true, cameraGranted = true))
        assertEquals(mic or camera, OngoingCallTypes.of(sdk = 34, video = true, microphoneGranted = true, cameraGranted = true))
        assertEquals("a refused camera leaves a voice-only service", mic, OngoingCallTypes.of(sdk = 34, video = true, microphoneGranted = true, cameraGranted = false))
        assertEquals(OngoingCallTypes.NONE, OngoingCallTypes.of(sdk = 34, video = false, microphoneGranted = false, cameraGranted = false))
    }

    @Test
    fun durationsAreWrittenInTheReadersDigits() {
        assertEquals("0:05", callDuration(5, app.core.i18n.AppLanguage.EN))
        assertEquals("4:05", callDuration(245, app.core.i18n.AppLanguage.TR))
        assertEquals("1:02:03", callDuration(3723, app.core.i18n.AppLanguage.EN))
        assertEquals("۱۲:۳۴", callDuration(754, app.core.i18n.AppLanguage.FA))
    }

    @Test
    fun theTimerIsMinutesAndSecondsBothTwoDigitsUnderAnHour() {
        assertEquals("00:05", callTimer(5, app.core.i18n.AppLanguage.EN))
        assertEquals("04:12", callTimer(252, app.core.i18n.AppLanguage.TR))
        assertEquals("۰۴:۱۲", callTimer(252, app.core.i18n.AppLanguage.FA))
        assertEquals("59:59", callTimer(3599, app.core.i18n.AppLanguage.EN))
        assertEquals("1:02:03", callTimer(3723, app.core.i18n.AppLanguage.EN))
    }

    @Test
    fun theCallLineReadsForEachSide() {
        fun line(outcome: CallOutcome, kind: CallKind = CallKind.Audio) =
            app.core.model.CallLine(callId = "1", kind = kind, outcome = outcome, placedAt = at(0), durationSeconds = 245, caller = "me")
        assertEquals(CallLineTitle.VOICE, line(CallOutcome.Completed).title(viewerIsCaller = true))
        assertEquals(CallLineTitle.VIDEO, line(CallOutcome.Completed, CallKind.Video).title(viewerIsCaller = false))
        assertEquals(CallLineTitle.NO_ANSWER, line(CallOutcome.Missed).title(viewerIsCaller = true))
        assertEquals(CallLineTitle.MISSED_VOICE, line(CallOutcome.Missed).title(viewerIsCaller = false))
        assertEquals(CallLineTitle.CANCELLED, line(CallOutcome.Cancelled).title(viewerIsCaller = true))
        assertEquals(CallLineTitle.MISSED_VIDEO, line(CallOutcome.Cancelled, CallKind.Video).title(viewerIsCaller = false))
        // Red only for the person a call rang and did not reach: never for the caller's own call.
        assertTrue(line(CallOutcome.Missed).isMissedFor(viewerIsCaller = false))
        assertTrue(line(CallOutcome.Cancelled).isMissedFor(viewerIsCaller = false))
        assertFalse(line(CallOutcome.Missed).isMissedFor(viewerIsCaller = true))
        assertFalse(line(CallOutcome.Cancelled).isMissedFor(viewerIsCaller = true))
        assertFalse(line(CallOutcome.Declined).isMissedFor(viewerIsCaller = false))
        assertFalse(line(CallOutcome.Completed).isMissedFor(viewerIsCaller = false))
        assertEquals(245L, line(CallOutcome.Completed).lengthSeconds())
        assertNull(line(CallOutcome.Declined).lengthSeconds())
        assertNull("no length is written for an unknown one", line(CallOutcome.Completed).copy(durationSeconds = 0).lengthSeconds())
    }

    @Test
    fun outsideTheThreadEveryCallSaysItsKind() {
        fun line(outcome: CallOutcome, kind: CallKind = CallKind.Audio) =
            app.core.model.CallLine(callId = "1", kind = kind, outcome = outcome, placedAt = at(0), durationSeconds = 245, caller = "me")
        val voice = app.core.R.string.call_line_audio
        val video = app.core.R.string.call_line_video
        // Titles that name the kind stand alone.
        assertEquals(listOf(voice), line(CallOutcome.Completed).words(viewerIsCaller = true))
        assertEquals(listOf(app.core.R.string.call_line_missed_video), line(CallOutcome.Missed, CallKind.Video).words(viewerIsCaller = false))
        // The four that do not come after it.
        assertEquals(listOf(voice, app.core.R.string.call_line_no_answer), line(CallOutcome.Missed).words(viewerIsCaller = true))
        assertEquals(listOf(video, app.core.R.string.call_line_declined), line(CallOutcome.Declined, CallKind.Video).words(viewerIsCaller = true))
        assertEquals(listOf(voice, app.core.R.string.call_line_cancelled), line(CallOutcome.Cancelled).words(viewerIsCaller = true))
        assertEquals(listOf(video, app.core.R.string.call_line_failed_after_kind), line(CallOutcome.Failed, CallKind.Video).words(viewerIsCaller = false))
        // Every title either names the kind or says what follows it.
        val namesKind = setOf(CallLineTitle.VOICE, CallLineTitle.VIDEO, CallLineTitle.MISSED_VOICE, CallLineTitle.MISSED_VIDEO)
        for (title in CallLineTitle.entries) assertEquals(title.name, title !in namesKind, title.afterKind != null)
    }

    @Test
    fun callingBackFollowsWhatThePanelHasOn() {
        assertEquals(CallKind.Video, CallSwitches(audio = true, video = true).callBack(CallKind.Video))
        assertEquals("video was turned off since", CallKind.Audio, CallSwitches(audio = true, video = false).callBack(CallKind.Video))
        assertEquals(CallKind.Audio, CallSwitches(audio = true, video = false).callBack(CallKind.Audio))
        assertNull(CallSwitches(audio = false, video = false).callBack(CallKind.Audio))
        assertEquals(CallKind.Video, CallSwitches(audio = false, video = true).callBack(CallKind.Video))
        assertNull("voice was turned off since: nobody asked for a camera", CallSwitches(audio = false, video = true).callBack(CallKind.Audio))
    }

    @Test
    fun whatBecomesOfACallWithoutATouchIsFeltOnce() {
        val live = CallPhase.Live(at(0))
        fun over(end: CallEnd) = CallPhase.Ended(end)
        assertEquals("the two are connected", Touch.Success, feltAs(CallPhase.Connecting, live, placedHere = true))
        assertNull("a second of bad network and back is no new call", feltAs(live.copy(reconnecting = true), live, placedHere = true))
        assertEquals("they hung up", Touch.Refuse, feltAs(live, over(CallEnd.PEER_ENDED), placedHere = false))
        assertEquals(Touch.Refuse, feltAs(live, over(CallEnd.CONNECTION_LOST), placedHere = true))
        assertEquals("nobody picked up", Touch.Refuse, feltAs(CallPhase.Ringing, over(CallEnd.NO_ANSWER), placedHere = true))
        assertNull("their own press was felt on the button", feltAs(live, over(CallEnd.HUNG_UP), placedHere = true))
        assertNull("a ring that stops shook the phone enough", feltAs(CallPhase.Ringing, over(CallEnd.MISSED), placedHere = false))
        assertNull(feltAs(CallPhase.Placing, CallPhase.Ringing, placedHere = true))
        assertNull(feltAs(over(CallEnd.NO_ANSWER), over(CallEnd.NO_ANSWER), placedHere = true))
    }

    @Test
    fun aRingsFaceIsFilledInFromTheStoredConversation() {
        val blur = "LEHV6nWB2yk8pyo0adR*.7kCMdnj"
        val url = "https://cdn.example.test/p/1/1/320.webp?sig=old"
        // A server that names one size only.
        val stored = Photo("1", blurhash = blur, url = url)
        val bare = CallPeer("500", "Negar")
        // Nothing in the ring: the stored photo and its blurhash.
        assertEquals(CallPeer("500", "Negar", url, blur), bare.withCachedFace(stored))
        // The same photo, signed again: the ring's fresher address, the stored blurhash.
        val fresh = bare.copy(photoUrl = "https://cdn.example.test/p/1/1/320.webp?sig=new")
        assertEquals(fresh.copy(blurhash = blur), fresh.withCachedFace(stored))
        // Another photo (changed since): no blurhash of the old face.
        val other = bare.copy(photoUrl = "https://cdn.example.test/p/9/1/320.webp?sig=new")
        assertEquals(other, other.withCachedFace(stored))
        // Nothing stored: nothing changes, and the screen keeps its silhouette.
        assertEquals(bare, bare.withCachedFace(null))
        assertEquals(bare, bare.withCachedFace(stored.copy(url = "")))
        // What the peer already has wins.
        val full = fresh.copy(blurhash = "L00000fQfQfQfQfQfQfQfQfQfQfQ")
        assertEquals(full, full.withCachedFace(stored))
    }

    @Test
    fun theRingsSmallCopyAndTheChatsLargeOneAreOneFace() {
        fun size(width: Int, sig: String) = "https://cdn.example.test/p/1/1/$width.webp?sig=$sig"
        val stored = Photo("1", w = 1080, h = 1350, blurhash = "LEHV6nWB2yk8pyo0adR*.7kCMdnj", url = size(1080, "a"), small = size(640, "b"), thumb = size(320, "c"))
        // The ring brought the small copy: it is on the phone and drawn at once, the sharp one comes over it.
        val rung = CallPeer("500", "Negar", photoUrl = size(320, "new"))
        assertEquals(rung.copy(blurhash = stored.blurhash, sharpUrl = size(640, "b")), rung.withCachedFace(stored))
        // A ring without a photo, and a call placed from the chat: the copy the chat's list has fetched.
        val bare = CallPeer("500", "Negar")
        assertEquals(bare.copy(photoUrl = size(320, "c"), blurhash = stored.blurhash, sharpUrl = size(640, "b")), bare.withCachedFace(stored))
        // Rung with the sharp copy: nothing sharper to fetch.
        val sharp = CallPeer("500", "Negar", photoUrl = size(640, "new"))
        assertEquals(sharp.copy(blurhash = stored.blurhash), sharp.withCachedFace(stored))
        // Another photo's folder is another face.
        val other = bare.copy(photoUrl = "https://cdn.example.test/p/2/1/320.webp?sig=new")
        assertEquals(other, other.withCachedFace(stored))
    }

    @Test
    fun whatACallStillNeedsIsAskedInOneSheet() {
        val microphone = CallPermissions.MICROPHONE
        val camera = CallPermissions.CAMERA
        assertEquals(CallNeed.Microphone, CallNeed.of(listOf(microphone)))
        assertEquals(CallNeed.Camera, CallNeed.of(listOf(camera)))
        assertEquals(CallNeed.Both, CallNeed.of(listOf(microphone, camera)))
        assertNull("all of it allowed already", CallNeed.of(emptyList()))
        // What each request may ask for: a voice call never the camera.
        val peer = CallPeer("500", "Negar")
        assertEquals(listOf(microphone), CallRequest.Place(peer, CallKind.Audio).needs)
        assertEquals(setOf(microphone, camera), CallRequest.Place(peer, CallKind.Video).needs.toSet())
    }

    @Test
    fun theMostPressingNoticeComesFirst() {
        val live = CallScreenState(CallPhase.Live(at(0)), incoming = false, kind = CallKind.Audio, peer = CallPeer("500", "Negar"))
        assertEquals(emptyList<Notice>(), live.notices())
        val sounds = live.copy(muted = true, relayWarning = true, weakNetwork = true)
        assertEquals(listOf(Notice.Weak, Notice.Muted), sounds.notices())
        assertEquals("another call has the sound: how this one sounds is no news", listOf(Notice.OnHold), sounds.copy(onHold = true).notices())
        // A network that may block calls is news until the two hear each other, and again while the line is lost.
        val blocked = live.copy(relayWarning = true)
        assertEquals(listOf(Notice.Relay), blocked.copy(phase = CallPhase.Connecting).notices())
        assertEquals(emptyList<Notice>(), blocked.notices())
        assertEquals(listOf(Notice.Relay), blocked.copy(phase = CallPhase.Live(at(0), reconnecting = true)).notices())
        assertEquals("the other person dropped out, not this network", emptyList<Notice>(), blocked.copy(phase = CallPhase.Live(at(0), peerAway = true)).notices())
        // The line itself says that it reconnects; a microphone that did not start says so on its own.
        assertEquals(emptyList<Notice>(), live.copy(phase = CallPhase.Live(at(0), reconnecting = true), weakNetwork = true).notices())
        assertEquals(emptyList<Notice>(), live.copy(muted = true, degraded = CallDegradation.MICROPHONE_REFUSED).notices())
        // Muted while it rings is where the call starts, not news; over, nothing holds any more.
        assertEquals(emptyList<Notice>(), live.copy(phase = CallPhase.Ringing, muted = true).notices())
        assertEquals(emptyList<Notice>(), live.copy(phase = CallPhase.Ended(CallEnd.HUNG_UP), muted = true, weakNetwork = true).notices())
    }

    @Test
    fun theRingsRiseWithAVoiceAndSettleAfterIt() {
        val beat = CallBeat()
        repeat(10) { beat.advance(0.033f, level = 0.5f) }
        val loud = beat.voice
        assertTrue("quick to rise: $loud", loud > 0.6f)
        beat.advance(0.033f, level = 0f)
        assertTrue("slow to fall: ${beat.voice}", beat.voice > loud * 0.8f)
        repeat(60) { beat.advance(0.033f, level = 0f) }
        assertEquals("then quite still, and nothing is drawn", 0f, beat.voice)
        // Whatever a media server says stays within the rings' room.
        beat.hear(7f)
        assertEquals(1f, beat.voice)
        beat.hear(-1f)
        assertEquals(0f, beat.voice)
    }

    @Test
    fun theAnswersPhoneSwingsAndRests() {
        assertEquals(0f, swing(0f), 0.01f)
        val lean = (0..240).map { swing(it / 100f) }
        assertTrue("both ways", lean.max() > 5f && lean.min() < -5f)
        assertTrue("never far", lean.all { abs(it) <= 17f })
        assertTrue("still before it begins again", lean.takeLast(30).all { abs(it) < 0.6f })
    }

    @Test
    fun aLengthIsSaidInTheUnitsThatFitIt() {
        fun parts(seconds: Long) = lengthParts(seconds).map { it.unit to it.amount }
        assertEquals(emptyList<Pair<LengthUnit, Long>>(), parts(0))
        assertEquals(listOf(LengthUnit.SECOND to 45L), parts(45))
        assertEquals("a zero part is left out", listOf(LengthUnit.MINUTE to 2L), parts(120))
        assertEquals(listOf(LengthUnit.MINUTE to 2L, LengthUnit.SECOND to 5L), parts(125))
        assertEquals(listOf(LengthUnit.MINUTE to 59L, LengthUnit.SECOND to 59L), parts(3599))
        assertEquals(listOf(LengthUnit.HOUR to 1L), parts(3600))
        assertEquals("from an hour on, no seconds", listOf(LengthUnit.HOUR to 1L, LengthUnit.MINUTE to 2L), parts(3723))
    }
}
