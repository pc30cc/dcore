package app.core.feature.verify

import app.core.common.Diag
import app.core.common.FakeClock
import app.core.feature.verify.FaceApi.Companion.offline
import app.core.feature.verify.FaceApi.Companion.refusal
import app.core.feature.verify.FaceApi.Companion.storageRefusal
import app.core.model.ProblemCodes
import app.core.model.VerificationStatus
import app.core.model.VerificationUpload
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import kotlin.coroutines.EmptyCoroutineContext

/**
 * One tap, three requests: the link for exactly the film's size, the PUT and
 * the submit. What each refusal makes of it, what is repaired without the
 * person, and that sending again goes on from where it stopped.
 */
class FaceSenderTest {

    @get:Rule val folder = TemporaryFolder()

    private val clock = FakeClock()
    private val api = FaceApi(clock)
    private val storage = FaceStorage()
    private val diag = Diag.Recording()
    private val sender = FaceSender(api, storage, clock, diag, io = EmptyCoroutineContext)
    private val way = FaceSender.Way()
    private val shares = mutableListOf<Float>()

    private fun film(bytes: Int = 1_000): File = folder.newFile().apply { writeBytes(ByteArray(bytes)) }

    private suspend fun send(film: File) = sender.send("c1", film, way) { shares += it }

    @Test
    fun theLinkIsForExactlyThisSizeAndThenTheFileAndTheWordThatItIsThere() = runTest {
        val sent = send(film(1_234))
        assertEquals(VerificationStatus.Pending, (sent as Sent.Arrived).said.state)
        assertEquals(listOf("link c1 1234", "submit c1"), api.log)
        assertEquals(listOf("c1/1 1234 video/mp4"), storage.puts)
        assertEquals("the share only grows, to the whole", listOf(0.5f, 1f), shares)
    }

    @Test
    fun anEmptyFilmAndOneOverTheLimitAskTheServerNothing() = runTest {
        assertEquals(Sent.FilmAgain(FaceTrouble.Unreadable), send(film(0)))
        assertEquals(Sent.FilmAgain(FaceTrouble.TooHeavy), send(film(VerificationUpload.MAX_BYTES.toInt() + 1)))
        assertEquals(emptyList<String>(), api.log)
        assertEquals(emptyList<String>(), storage.puts)
    }

    @Test
    fun storageThatRefusesTheLinkGetsANewOneOnce() = runTest {
        storage.failures += storageRefusal()
        assertTrue(send(film()) is Sent.Arrived)
        assertEquals(listOf("link c1 1000", "link c1 1000", "submit c1"), api.log)
        assertEquals(listOf("c1/1", "c1/2"), storage.puts.map { it.substringBefore(' ') })
    }

    @Test
    fun storageThatRefusesTheNewLinkTooIsLeftForAnotherTap() = runTest {
        storage.failures += listOf(storageRefusal(), storageRefusal())
        assertEquals(Sent.Held(FaceTrouble.Busy), send(film()))
        assertFalse("nothing is submitted that is not there", api.log.any { it.startsWith("submit") })
    }

    @Test
    fun aLostNetworkIsTriedThreeTimesAndTheNextTapUsesTheSameLink() = runTest {
        val film = film()
        repeat(3) { storage.failures += offline() }
        assertEquals(Sent.Held(FaceTrouble.Offline), send(film))
        assertEquals(3, storage.puts.size)
        assertTrue("the film stays for another try", film.exists())

        assertTrue(send(film) is Sent.Arrived)
        assertEquals(listOf("link c1 1000", "submit c1"), api.log)
        assertEquals(listOf("c1/1"), storage.puts.map { it.substringBefore(' ') }.distinct())
    }

    @Test
    fun aLinkThatRanOutMeanwhileIsNotTried() = runTest {
        val film = film()
        repeat(3) { storage.failures += offline() }
        send(film)
        clock.advance(15 * 60_000L)
        assertTrue(send(film) is Sent.Arrived)
        assertEquals(listOf("link c1 1000", "link c1 1000", "submit c1"), api.log)
        assertEquals("c1/2", storage.puts.last().substringBefore(' '))
    }

    @Test
    fun aFileThatNeverCameIsSentOnceMoreByItself() = runTest {
        api.refuse("submit", refusal(422, ProblemCodes.UPLOAD_MISSING))
        assertTrue(send(film()) is Sent.Arrived)
        assertEquals(listOf("link c1 1000", "submit c1", "submit c1"), api.log)
        assertEquals(2, storage.puts.size)
    }

    @Test
    fun aFileThatNeverComesIsSaidAndTheNextTapSendsItAgain() = runTest {
        val film = film()
        api.refuse("submit", refusal(422, ProblemCodes.UPLOAD_MISSING), refusal(422, ProblemCodes.UPLOAD_MISSING))
        assertEquals(Sent.Held(FaceTrouble.NotArrived), send(film))
        assertEquals("repaired once and no more", 2, storage.puts.size)
        assertTrue(send(film) is Sent.Arrived)
        assertEquals(3, storage.puts.size)
    }

    @Test
    fun aLostAnswerToTheSubmitDoesNotSendTheFileAgain() = runTest {
        val film = film()
        api.refuse("submit", offline())
        assertEquals(Sent.Held(FaceTrouble.Offline), send(film))
        assertTrue(send(film) is Sent.Arrived)
        assertEquals("the file went up once", 1, storage.puts.size)
        assertEquals(listOf("link c1 1000", "submit c1", "submit c1"), api.log)
    }

    @Test
    fun everyRefusalHasItsOwnEnd() = runTest {
        val ends = mapOf(
            refusal(422, ProblemCodes.MAIN_PHOTO_REQUIRED) to Sent.NoPhoto,
            refusal(404, ProblemCodes.NOT_FOUND) to Sent.Over,
            refusal(413, ProblemCodes.PAYLOAD_TOO_LARGE) to Sent.FilmAgain(FaceTrouble.TooHeavy),
            refusal(415, ProblemCodes.UNSUPPORTED_MEDIA_TYPE) to Sent.FilmAgain(FaceTrouble.Unreadable),
            refusal(400, ProblemCodes.VALIDATION_FAILED) to Sent.FilmAgain(FaceTrouble.Unreadable),
            refusal(429, ProblemCodes.RATE_LIMITED) to Sent.Held(FaceTrouble.TooFast),
            refusal(503, "service_unavailable") to Sent.Held(FaceTrouble.Busy),
            refusal(500, "internal") to Sent.Held(FaceTrouble.Busy),
            offline() to Sent.Held(FaceTrouble.Offline),
        )
        for ((error, end) in ends) {
            for (question in listOf("link", "submit")) {
                api.refuse(question, error)
                assertEquals("$question: ${error.message}", end, sender.send("c1", film(), FaceSender.Way()) {})
            }
        }
    }

    @Test
    fun nothingThatCouldNameThePersonIsWrittenToTheLog() = runTest {
        val film = film()
        api.refuse("submit", refusal(422, ProblemCodes.UPLOAD_MISSING), refusal(503, "service_unavailable"))
        send(film)
        assertTrue(diag.lines.isNotEmpty())
        for (line in diag.lines) {
            assertFalse(line, line.contains("c1") || line.contains(film.name) || line.contains("uploads.test"))
        }
    }
}
