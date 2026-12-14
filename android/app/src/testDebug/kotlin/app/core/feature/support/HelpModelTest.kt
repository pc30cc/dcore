package app.core.feature.support

import androidx.lifecycle.viewModelScope
import app.core.common.FakeClock
import app.core.model.HelpDocument
import app.core.model.HelpTopicKind
import app.core.net.ApiError
import app.core.net.Fetched
import app.core.net.SampleApi
import app.core.net.ServerApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException

/**
 * The help page against the sample backend: the document in the page's
 * language, a question the panel published shows on the next visit, and
 * offline the document read last stays (or the page says it is offline).
 */
@OptIn(ExperimentalCoroutinesApi::class)
class HelpModelTest {

    private val clock = FakeClock()
    private val dispatcher = StandardTestDispatcher()

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private class Flaky(val sample: SampleApi) : ServerApi by sample {
        var offline = false

        override suspend fun help(locale: String): Fetched<HelpDocument> =
            if (offline) throw ApiError.Network(IOException("down")) else sample.help(locale)
    }

    @Test
    fun theDocumentComesInThePagesLanguageAndFollowsThePanel() = runTest(dispatcher) {
        val api = Flaky(SampleApi(clock = clock))
        val model = HelpModel(api, "fa")
        model.refresh()
        advanceUntilIdle()
        val first = model.state.value.document!!
        assertTrue(first.topics.isNotEmpty())
        assertEquals("حسابم رو چطور حذف کنم؟", first.topics.first { it.topic == HelpTopicKind.Account }.articles.last().question)

        api.sample.publishHelp(HelpTopicKind.Privacy, "Who sees my job?", "Everyone who sees your profile.")
        model.refresh()
        advanceUntilIdle()
        val after = model.state.value.document!!
        assertTrue(after.v > first.v)
        assertEquals("Who sees my job?", after.topics.single { it.topic == HelpTopicKind.Privacy }.articles.single().question)
        model.viewModelScope.cancel()
    }

    @Test
    fun offlineTheLastDocumentStays() = runTest(dispatcher) {
        val api = Flaky(SampleApi(clock = clock))
        HelpModel(api, "en").apply {
            refresh()
            advanceUntilIdle()
            viewModelScope.cancel()
        }
        api.offline = true
        val model = HelpModel(api, "en")
        model.refresh()
        advanceUntilIdle()
        assertFalse(model.state.value.document!!.topics.isEmpty())
        model.viewModelScope.cancel()
    }

    @Test
    fun offlineWithNothingStoredSaysSo() = runTest(dispatcher) {
        val api = Flaky(SampleApi(clock = clock))
        api.offline = true
        val model = HelpModel(api, "tr")
        model.refresh()
        advanceUntilIdle()
        assertNull(model.state.value.document)
        assertTrue(model.state.value.failed)
        assertTrue(model.state.value.offline)
        model.viewModelScope.cancel()
    }
}
