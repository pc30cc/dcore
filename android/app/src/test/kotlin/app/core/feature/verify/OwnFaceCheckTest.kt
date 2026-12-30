package app.core.feature.verify

import app.core.common.FakeClock
import app.core.feature.verify.FaceApi.Companion.offline
import app.core.feature.verify.FaceApi.Companion.refusal
import app.core.model.ProblemCodes
import app.core.model.ProfileEvent
import app.core.model.RealtimeEvent
import app.core.model.Verification
import app.core.model.VerificationStatus
import app.core.net.ServerApi
import app.core.storage.MemorySecretStore
import app.core.storage.SecretStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.time.Duration

/**
 * What the whole app knows of the face check: asked for only when there is a
 * reason, a waiting film and a yes nobody saw remembered over a start of the
 * app, and nothing left after the sign-out.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class OwnFaceCheckTest {

    private val clock = FakeClock()
    private val api = FaceApi(clock)
    private val store = MemorySecretStore()

    /** The app after a start: only what it wrote down is still there. */
    private fun started() = OwnFaceCheck(api, FaceMarks(store), clock)

    private fun pending() = Verification(VerificationStatus.Pending, checkId = "c1", sentAt = clock.now())

    private fun yes() = Verification(VerificationStatus.Verified, decidedAt = clock.now())

    private fun reads() = api.log.count { it == "read" }

    @Test
    fun whileNothingWaitsHomeAsksNothing() = runTest {
        val own = started()
        own.wonder()
        assertEquals(emptyList<String>(), api.log)
        assertNull(own.said.value)
    }

    @Test
    fun aWaitingFilmIsAskedAboutAfterARestartAndAtMostEveryTenMinutes() = runTest {
        api.stands = pending()
        started().took(api.stands)
        val own = started()
        own.wonder()
        own.wonder()
        assertEquals("a start of the app and one look", 1, reads())
        clock.advance(OwnFaceCheck.ASK_EVERY_MS)
        own.wonder()
        assertEquals(2, reads())
        clock.advance(OwnFaceCheck.WAIT_MS)
        own.wonder()
        assertEquals("one the server gave up long ago is not waited for", 2, reads())
    }

    @Test
    fun aQuestionThatGotNoAnswerIsPutAgainTheNextTime() = runTest {
        started().took(pending())
        val own = started()
        api.refuse("read", offline())
        own.wonder()
        own.wonder()
        assertEquals(2, reads())
    }

    @Test
    fun aServerThatHasNoFaceCheckIsAskedWhatElseChangedWhoeverFindsOut() = runTest {
        var told = 0
        val own = OwnFaceCheck(api, FaceMarks(store), clock) { told++ }
        own.took(pending())
        api.refuse("read", refusal(404, ProblemCodes.NOT_FOUND))
        own.wonder()
        assertEquals("Home, which only asked about a film that waits", 1, told)
        api.refuse("read", refusal(404, ProblemCodes.NOT_FOUND))
        assertTrue("the card in the editor", runCatching { own.read() }.isFailure)
        assertEquals(2, told)
        api.refuse("read", offline())
        own.wonder()
        assertEquals("a lost network says nothing of the switch", 2, told)
    }

    @Test
    fun aYesNobodySawIsStillNewsAfterARestart() = runTest {
        started().took(pending())
        val own = started()
        api.stands = yes()
        own.wonder()
        assertTrue(own.remember().news)

        // The app was closed before they saw it.
        val next = started()
        assertFalse("not known without asking", next.remember().news)
        next.wonder()
        assertTrue(next.remember().news)
        assertEquals(OwnFaceCheck.Joy(superLike = false), next.celebrate(next.said.value!!))
        assertFalse(next.remember().news)
        assertNull("celebrated once", next.celebrate(next.said.value!!))

        val last = started()
        clock.advance(OwnFaceCheck.ASK_EVERY_MS)
        last.wonder()
        assertFalse("and nothing is asked any more", last.remember().waits(clock.nowMillis()))
        assertNull(last.said.value)
    }

    @Test
    fun aBadgeFromLongAgoIsNoNews() = runTest {
        val own = started()
        api.stands = Verification(VerificationStatus.Verified, decidedAt = clock.now().minus(Duration.ofDays(20)))
        assertNull(own.celebrate(own.read()))
        api.stands = Verification(VerificationStatus.Verified)
        assertNull("nor is one without a time", own.celebrate(own.read()))
        assertFalse(own.remember().news)
    }

    @Test
    fun theGiftIsNamedOnlyWhenItWasPromised() = runTest {
        val own = started()
        api.stands = Verification(VerificationStatus.None, superLike = true)
        own.read()
        own.took(pending().copy(superLike = true))
        // The yes itself says nothing of a gift: what was promised before it counts.
        api.stands = yes()
        assertEquals(OwnFaceCheck.Joy(superLike = true), started().run { celebrate(read()) })
    }

    @Test
    fun oneYesSeenFromTwoSidesAtOnceIsOneCelebrationWithItsGift() = runTest {
        val slow = object : SecretStore by store {
            override suspend fun read(name: String): String? {
                delay(5)
                return store.read(name)
            }

            override suspend fun write(name: String, value: String) {
                delay(5)
                store.write(name, value)
            }
        }
        val own = OwnFaceCheck(api, FaceMarks(slow), clock)
        own.took(Verification(VerificationStatus.None, superLike = true))
        own.took(yes())
        val seen = listOf(async { own.celebrate(yes()) }, async { own.celebrate(yes()) }).awaitAll()
        assertEquals(listOf(OwnFaceCheck.Joy(superLike = true)), seen.filterNotNull())
    }

    @Test
    fun puttingItOffLastsItsDaysAndOverARestart() = runTest {
        val own = started()
        assertFalse(own.remember().putOff(clock.nowMillis(), days = 7))
        own.later()
        assertTrue(own.remember().putOff(clock.nowMillis(), days = 7))
        val next = started()
        clock.advance(Duration.ofDays(6).toMillis())
        assertTrue(next.remember().putOff(clock.nowMillis(), days = 7))
        assertFalse("a shorter wait from the panel counts at once", next.remember().putOff(clock.nowMillis(), days = 5))
        clock.advance(Duration.ofDays(1).toMillis())
        assertFalse(next.remember().putOff(clock.nowMillis(), days = 7))
    }

    @Test
    fun aPhoneWhoseClockWasSetBackIsNotQuietForEver() = runTest {
        val own = started()
        own.later()
        clock.advance(-Duration.ofDays(400).toMillis())
        assertFalse(own.remember().putOff(clock.nowMillis(), days = 7))
    }

    @Test
    fun theAccountIsReadAgainWhenItsBadgeSaysSomethingElse() = runTest {
        val own = started()
        api.stored = FaceApi.ownProfile(verified = false)
        api.stands = yes()
        own.read()
        assertEquals(listOf("read", "me"), api.log)
        api.log.clear()
        api.stored = FaceApi.ownProfile(verified = true)
        own.read()
        assertEquals("they agree", listOf("read"), api.log)
        api.log.clear()
        api.stands = Verification(VerificationStatus.Lapsed)
        own.read()
        assertEquals("a badge that lapsed goes from the profile too", listOf("read", "me"), api.log)
    }

    @Test
    fun aDecisionThatRealtimeTellsIsRead() = runTest(UnconfinedTestDispatcher()) {
        val own = started()
        val events = MutableSharedFlow<RealtimeEvent>()
        own.follow(events, backgroundScope)
        events.emit(RealtimeEvent.ProfileModerated("e1", clock.now(), ProfileEvent()))
        assertEquals("a photo's moderation is not about this", 0, reads())
        api.stands = Verification(VerificationStatus.Refused, reasonText = "blurred")
        events.emit(RealtimeEvent.ProfileModerated("e2", clock.now(), ProfileEvent(verification = VerificationStatus.Refused)))
        assertEquals(1, reads())
        assertEquals("blurred", own.said.value?.reasonText)
    }

    @Test
    fun signingOutLeavesNothingOnThePhone() = runTest {
        val own = started()
        own.took(pending())
        own.later()
        own.ticket = HeldTicket("c1", emptyList(), 1)
        own.clear()
        assertNull(own.said.value)
        assertNull(own.ticket)
        assertEquals(OwnFaceCheck.Kept(), own.remember())
        assertEquals(OwnFaceCheck.Kept(), started().remember())
    }

    @Test
    fun aStartThatIsAnsweredAfterTheSignOutIsNotTheNextAccounts() = runTest {
        api.slowStart = CompletableDeferred()
        val own = started()
        val start = async { own.begin() }
        testScheduler.runCurrent()
        own.clear()
        api.slowStart?.complete(Unit)
        assertEquals("c1", start.await()?.checkId)
        assertNull(own.ticket)
    }

    @Test
    fun anAnswerThatArrivesAfterTheSignOutIsNotTheNextAccounts() = runTest {
        val slow = CompletableDeferred<Unit>()
        api.stands = pending()
        val far = object : ServerApi by api {
            override suspend fun verification(): Verification = api.verification().also { slow.await() }
        }
        val own = OwnFaceCheck(far, FaceMarks(store), clock)
        val read = async { own.read() }
        testScheduler.runCurrent()
        own.clear()
        slow.complete(Unit)
        read.await()
        assertNull(own.said.value)
        assertEquals("nor does the next start of the app wait for a film", OwnFaceCheck.Kept(), started().remember())
    }

    @Test
    fun aFilmThatIsSentWhileThePhoneStillReadsItsMarksWaitsAllTheSame() = runTest {
        val slow = CompletableDeferred<Unit>()
        val busy = object : SecretStore by store {
            private var asked = false
            override suspend fun read(name: String): String? {
                val first = !asked
                asked = true
                return store.read(name).also { if (first) slow.await() }
            }
        }
        val own = OwnFaceCheck(api, FaceMarks(busy), clock)
        val reading = async { own.remember() }
        testScheduler.runCurrent()
        own.took(pending())
        slow.complete(Unit)
        reading.await()
        assertTrue("or Home offers another one", own.kept.value!!.waits(clock.nowMillis()))
    }

    @Test
    fun aPhoneWithoutRoomForgetsItsMarksAndNothingElse() = runTest {
        val full = object : SecretStore by store {
            override suspend fun write(name: String, value: String): Unit = throw IOException("no space left")
            override suspend fun remove(name: String): Unit = throw IOException("no space left")
        }
        val own = OwnFaceCheck(api, FaceMarks(full), clock)
        own.later()
        assertTrue("for as long as the app lives", own.kept.value!!.putOff(clock.nowMillis(), days = 7))
        api.stands = pending()
        assertEquals(VerificationStatus.Pending, own.read().state)
        api.stands = yes()
        assertEquals(VerificationStatus.Verified, own.read().state)
        assertEquals(OwnFaceCheck.Joy(superLike = false), own.celebrate(api.stands))
        own.clear()
        assertNull(own.said.value)
    }
}
