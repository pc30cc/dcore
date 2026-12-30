package app.core.feature.hints

import app.core.model.Config
import app.core.model.OpenerConfig
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.net.ApiError
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.IOException

/** The other's opening question: asked for once, kept while the app runs, never an error, and nothing at all while it is off. */
@OptIn(ExperimentalCoroutinesApi::class)
class OpeningQuestionsTest {
    private val config = MutableStateFlow<Config?>(on(true))
    private val asked = mutableListOf<String>()
    private var answer: suspend (String) -> String? = { "Tea or coffee?" }
    private var refreshed = 0
    private val questions = OpeningQuestions(ask = { asked += it; answer(it) }, config = config, turnedOff = { refreshed++; config.value = on(false) }, most = 3)

    private fun on(enabled: Boolean) = Config(opener = OpenerConfig(enabled = enabled))

    /** What a page that is open sees, from the first moment on. */
    private fun TestScope.page(person: String, asking: Boolean = true): List<String?> {
        val seen = mutableListOf<String?>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { questions.of(person, asking).toList(seen) }
        return seen
    }

    @Test
    fun `it is asked for once and kept`() = runTest {
        assertNull(questions.known("a"))
        assertEquals(listOf(null, "Tea or coffee?"), page("a"))
        assertEquals("the next page starts with it", listOf<String?>("Tea or coffee?"), page("a"))
        assertEquals("Tea or coffee?", questions.known("a"))
        assertEquals(listOf("a"), asked)
    }

    @Test
    fun `nothing waits for it`() = runTest {
        val slow = CompletableDeferred<String?>()
        answer = { slow.await() }
        val seen = page("a")
        assertEquals("the page is there at once", listOf<String?>(null), seen)
        slow.complete("  Where was the best tea of your life?  ")
        testScheduler.runCurrent()
        assertEquals(listOf(null, "Where was the best tea of your life?"), seen)
    }

    @Test
    fun `none and a profile that is gone are answers`() = runTest {
        answer = { null }
        assertEquals(listOf<String?>(null), page("none"))
        answer = { throw ApiError.Http(404, Problem(404, "not_found")) }
        assertEquals(listOf<String?>(null), page("gone"))
        page("none")
        page("gone")
        assertEquals(listOf("none", "gone"), asked)
    }

    @Test
    fun `a refusal or no network says nothing and is asked again another time`() = runTest {
        for (trouble in listOf(ApiError.Http(429, Problem(429, "rate_limited")), ApiError.Http(503, Problem(503, null)), IOException("no network"))) {
            answer = { throw trouble }
            assertEquals(listOf<String?>(null), page("a"))
        }
        answer = { "Tea or coffee?" }
        assertEquals("the page opened again", listOf(null, "Tea or coffee?"), page("a"))
        assertEquals(4, asked.size)
    }

    @Test
    fun `off is no question and no request`() = runTest {
        config.value = on(false)
        val seen = page("a")
        assertEquals(listOf<String?>(null), seen)
        assertEquals(emptyList<String>(), asked)
        config.value = null
        assertEquals("a server that does not know it", listOf<String?>(null), page("a"))
        assertEquals(emptyList<String>(), asked)
        config.value = on(true)
        testScheduler.runCurrent()
        assertEquals("turned on while the page is open", listOf(null, "Tea or coffee?"), seen)
        config.value = on(false)
        testScheduler.runCurrent()
        assertEquals("and off again", listOf(null, "Tea or coffee?", null), seen)
        assertNull("the next page starts without it", questions.known("a"))
    }

    /** The server says so before the phone's configuration does: that is read again, and the question is off from then on. */
    @Test
    fun `the server's own off is heard`() = runTest {
        answer = { throw ApiError.Http(403, Problem(403, ProblemCodes.OPENER_OFF)) }
        assertEquals(listOf<String?>(null), page("a"))
        assertEquals(1, refreshed)
        page("b")
        assertEquals(listOf("a"), asked)
    }

    @Test
    fun `a thread that is under way asks for nothing`() = runTest {
        assertEquals(listOf<String?>(null), page("a", asking = false))
        assertEquals(emptyList<String>(), asked)
        page("a")
        assertEquals(listOf<String?>("Tea or coffee?"), page("a", asking = false))
        assertEquals(listOf("a"), asked)
    }

    @Test
    fun `two pages at once ask once`() = runTest {
        val slow = CompletableDeferred<String?>()
        answer = { slow.await() }
        val one = page("a")
        val two = page("a")
        slow.complete("Tea or coffee?")
        testScheduler.runCurrent()
        assertEquals(listOf(null, "Tea or coffee?"), one)
        assertEquals(listOf(null, "Tea or coffee?"), two)
        assertEquals(listOf("a"), asked)
    }

    @Test
    fun `only the latest are kept, and none for the next account`() = runTest {
        for (person in listOf("a", "b", "c", "d")) page(person)
        assertNull(questions.known("a"))
        assertEquals("Tea or coffee?", questions.known("d"))
        questions.clear()
        assertNull(questions.known("d"))
    }
}
