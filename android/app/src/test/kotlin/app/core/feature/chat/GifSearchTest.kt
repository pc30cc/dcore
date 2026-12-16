package app.core.feature.chat

import app.core.model.GifItem
import app.core.model.GifPage
import app.core.model.Problem
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/**
 * The GIF picker's search: trending first, one request once typing pauses,
 * pages joined without repeats, ids the server could not have made left out,
 * a provider that is down told apart from a failure, and the still of a
 * GIF message's file for reduced motion.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class GifSearchTest {

    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private fun gif(id: String) = GifItem(id, 200, 150, "https://cdn.example.com/gif/$id/still", "https://cdn.example.com/gif/$id/anim")

    private class Api : ServerApi by unsupportedApi() {
        val calls = mutableListOf<Pair<String?, String?>>()
        var answer: (String?, String?) -> GifPage = { _, _ -> GifPage() }

        override suspend fun gifs(query: String?, cursor: String?, limit: Int): GifPage {
            calls += query to cursor
            return answer(query, cursor)
        }
    }

    @Test
    fun trendingFirstThenOneRequestOnceTypingPauses() = runTest(dispatcher) {
        val api = Api().apply { answer = { q, _ -> GifPage(listOf(gif(if (q == null) "kl:trend" else "kl:hit"))) } }
        val search = GifSearch(api)
        runCurrent()
        assertEquals(listOf<Pair<String?, String?>>(null to null), api.calls)
        assertEquals(listOf("kl:trend"), search.state.value.items.map { it.id })

        search.query("h")
        search.query("he")
        search.query("hello ")
        advanceTimeBy(GifSearch.SETTLE_MS - 1)
        runCurrent()
        assertEquals(1, api.calls.size)
        advanceTimeBy(2)
        runCurrent()
        assertEquals("hello" to null, api.calls.last())
        assertEquals(GifSearchState.Status.Ready, search.state.value.status)
        assertEquals(listOf("kl:hit"), search.state.value.items.map { it.id })

        // Back to an empty field: trending again.
        search.query("")
        advanceUntilIdle()
        assertEquals(null to null, api.calls.last())
    }

    @Test
    fun pagesJoinWithoutRepeatsAndBadItemsAreLeftOut() = runTest(dispatcher) {
        val api = Api().apply {
            answer = { _, cursor ->
                when (cursor) {
                    null -> GifPage(listOf(gif("kl:a"), gif("kl:b"), gif("bad id"), gif("kl:a").copy(anim = "http://insecure/anim")), nextCursor = "p2")
                    "p2" -> GifPage(listOf(gif("kl:b"), gif("kl:c")))
                    else -> error("no such page")
                }
            }
        }
        val search = GifSearch(api)
        advanceUntilIdle()
        assertEquals(listOf("kl:a", "kl:b"), search.state.value.items.map { it.id })
        search.more()
        advanceUntilIdle()
        assertEquals(listOf("kl:a", "kl:b", "kl:c"), search.state.value.items.map { it.id })
        assertEquals(null, search.state.value.nextCursor)
        // No cursor left: nothing more is asked.
        search.more()
        advanceUntilIdle()
        assertEquals(2, api.calls.size)
    }

    @Test
    fun aProviderThatIsDownIsToldApartFromAFailure() = runTest(dispatcher) {
        val api = Api().apply { answer = { _, _ -> throw ApiError.Http(503, Problem.of(503, GifSearch.GIF_UNAVAILABLE)) } }
        val search = GifSearch(api)
        advanceUntilIdle()
        assertEquals(GifSearchState.Status.Unavailable, search.state.value.status)

        api.answer = { _, _ -> throw ApiError.Network(java.io.IOException("offline")) }
        search.retry()
        advanceUntilIdle()
        assertEquals(GifSearchState.Status.Failed, search.state.value.status)

        api.answer = { _, _ -> GifPage(listOf(gif("kl:ok"))) }
        search.retry()
        advanceUntilIdle()
        assertEquals(GifSearchState.Status.Ready, search.state.value.status)
    }

    @Test
    fun aSearchThePlanRefusesIsCountedAndAskedAgainOnlyWhenThePickerReopens() = runTest(dispatcher) {
        val refused = ApiError.Http(403, Problem.of(403, GifSearch.NOT_IN_PLAN, "kind" to "gif", "reason" to "plan"))
        val api = Api().apply { answer = { _, _ -> throw refused } }
        val search = GifSearch(api)
        advanceUntilIdle()
        assertEquals(GifSearchState.Status.NotInPlan, search.state.value.status)
        assertEquals("each refusal moves the count the open picker watches", 1, search.state.value.refusals)
        assertEquals(1, api.calls.size)

        // A picker opened again asks again: the plan may give GIFs now.
        api.answer = { _, _ -> GifPage(listOf(gif("kl:ok")), nextCursor = "p2") }
        search.reopened()
        advanceUntilIdle()
        assertEquals(GifSearchState.Status.Ready, search.state.value.status)
        assertEquals(2, api.calls.size)
        // Reopened while it answers: nothing more is asked.
        search.reopened()
        advanceUntilIdle()
        assertEquals(2, api.calls.size)

        // A next page refused the same way.
        api.answer = { _, _ -> throw refused }
        search.more()
        advanceUntilIdle()
        assertEquals(GifSearchState.Status.NotInPlan, search.state.value.status)
        assertEquals(2, search.state.value.refusals)
        assertEquals(emptyList<GifItem>(), search.state.value.items)
    }

    @Test
    fun aGifMessageStillIsItsAnimatedFilesSibling() {
        assertEquals("https://cdn.example.com/gif/kl:a/still", gifStill("https://cdn.example.com/gif/kl:a/anim"))
        assertEquals("https://cdn.example.com/x.webp", gifStill("https://cdn.example.com/x.webp"))
    }
}
