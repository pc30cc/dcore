package app.core.net

import app.core.common.Diag
import app.core.common.FakeClock
import app.core.i18n.TextOverrides
import app.core.controls.AppControls
import app.core.model.Config
import app.core.model.Controls
import app.core.testing.unsupportedApi
import app.core.feature.main.MainTab
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import java.io.IOException
import kotlin.random.Random

/**
 * The configuration follows the app's language and the panel's changes: the
 * stored copy (with its text overrides) at once, the server's after it, a
 * new read when the language changes, and one when the app comes back to
 * the front after an hour.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ConfigRepositoryTest {

    /** `GET /v1/config` per language: the stored copy and the server's, with each read logged. */
    private class Api : ServerApi by unsupportedApi() {
        val reads = mutableListOf<String>()
        var offline = false

        /** How long an answer of the server's takes. */
        var slow = 0L
        val stored = mutableMapOf<String, Config>()
        var serverStrings: (String) -> Map<String, String> = { emptyMap() }

        override suspend fun cachedConfig(locale: String): Config? = stored[locale]

        override suspend fun config(locale: String): Fetched<Config> {
            reads += locale
            if (offline) throw ApiError.Network(IOException("offline"))
            delay(slow)
            return Fetched(Config(v = reads.size.toLong(), strings = serverStrings(locale)), changed = true)
        }
    }

    private val clock = FakeClock()
    private var language = "en"

    @Before @After fun reset() {
        TextOverrides.current = TextOverrides.Empty
    }

    private fun TestScope.repository(api: Api, arranged: () -> Arranged? = { null }) = ConfigRepository(api, backgroundScope, Diag.Silent, clock, arranged) { language }

    /** What the panel said on the day of the build, as the asset holds it. */
    private val dayOfTheBuild = Arranged.parse(
        """{"controls":{"tabs.first":"discover"},"strings":{"en":{"deck_filters":"Built filters"},"fa":{"deck_filters":"فیلترهای روز ساخت"}}}""",
    )!!

    @Test
    fun aPhoneThatNeverHeardFromTheServerStartsAsThePanelHadItOnTheDayOfTheBuild() = runTest {
        val api = Api().apply { offline = true }
        val config = repository(api) { dayOfTheBuild }
        assertEquals("nothing before the start", Controls.Own, config.builtControls.value)
        config.start()
        runCurrent()
        assertEquals(MainTab.DISCOVER, config.builtControls.value[AppControls.TabsFirst])
        assertEquals("Built filters", config.overrides.value.text("deck_filters"))
        assertEquals("Built filters", TextOverrides.current.text("deck_filters"))
        assertNull("it is no copy of the server's", config.config.value)

        // A language with no copy of its own starts the same way, and the server's words take its place.
        language = "fa"
        config.start()
        runCurrent()
        assertEquals("فیلترهای روز ساخت", config.overrides.value.text("deck_filters"))
        api.offline = false
        api.serverStrings = { mapOf("deck_filters" to "فیلترها") }
        config.refreshIfStale()
        runCurrent()
        assertEquals("فیلترها", config.overrides.value.text("deck_filters"))
        assertEquals(Controls.Own, config.config.value?.controls)
    }

    @Test
    fun aStoredCopySpeaksAndNotTheDayOfTheBuild() = runTest {
        val api = Api().apply {
            offline = true
            stored["en"] = Config(v = 3)
        }
        var read = 0
        val config = repository(api) { dayOfTheBuild.also { read++ } }
        config.start()
        runCurrent()
        assertEquals(3L, config.config.value?.v)
        assertNull(config.overrides.value.text("deck_filters"))
        assertEquals(0, read)
    }

    @Test
    fun aBuildWithoutOneOrWithABrokenOneIsAsItIsWritten() {
        assertNull(Arranged.parse("not json"))
        assertNull(Arranged.parse("[]"))
        val empty = Arranged.parse("{\"of_tomorrow\":1}")!!
        assertEquals(Controls.Own, empty.controls)
        assertEquals(emptyMap<String, Map<String, String>>(), empty.strings)
    }

    @Test
    fun theStoredCopysOverridesApplyAtOnceThenTheServers() = runTest {
        val api = Api().apply {
            offline = true
            stored["en"] = Config(v = 3, strings = mapOf("deck_filters" to "Stored filters"), appName = "Hamdam")
        }
        val config = repository(api)
        config.start()
        runCurrent()
        assertEquals(3L, config.config.value?.v)
        assertEquals("Stored filters", config.overrides.value.text("deck_filters"))
        assertEquals("en", config.overrides.value.locale)
        // Outside composition too, with the brand's name.
        assertEquals("Stored filters", TextOverrides.current.text("deck_filters"))
        assertEquals("Hamdam", TextOverrides.current.appName)
        assertNull("a stored copy is not the server's", config.fresh.value)

        api.offline = false
        api.serverStrings = { mapOf("deck_filters" to "Search filters") }
        config.refreshIfStale()
        runCurrent()
        assertEquals("Search filters", config.overrides.value.text("deck_filters"))
        assertEquals(config.config.value, config.fresh.value)
    }

    @Test
    fun theFirstScreenWaitsForTheStoredCopyAndNotForTheServer() = runTest {
        val api = Api().apply {
            slow = 5_000
            stored["en"] = Config(v = 3)
        }
        val config = repository(api)
        config.start()
        config.awaitFirst()
        assertEquals(0L, currentTime)
        assertEquals(3L, config.config.value?.v)
        // Asked again, it is simply there.
        config.awaitFirst()
        assertEquals(0L, currentTime)
    }

    @Test
    fun theVeryFirstStartWaitsForTheServersFirstAnswerButNotForLong() = runTest {
        val quick = repository(Api().apply { slow = 400 })
        quick.start()
        quick.awaitFirst()
        assertEquals(400L, currentTime)
        assertEquals(1L, quick.config.value?.v)

        val slow = repository(Api().apply { slow = 9_000 })
        slow.start()
        slow.awaitFirst()
        assertEquals(400L + ConfigRepository.FIRST_ANSWER_MS, currentTime)
        assertNull(slow.config.value)

        val offline = repository(Api().apply { offline = true })
        offline.start()
        offline.awaitFirst()
        assertEquals("no use waiting without internet", 400L + ConfigRepository.FIRST_ANSWER_MS, currentTime)
    }

    @Test
    fun aLanguageSwitchReadsTheNewLanguagesDocument() = runTest {
        val api = Api().apply { serverStrings = { mapOf("deck_filters" to "filters in $it") } }
        val config = repository(api)
        config.start()
        runCurrent()
        assertEquals(listOf("en"), api.reads)
        // The activity is created again with the same language: nothing to read.
        config.start()
        runCurrent()
        assertEquals(listOf("en"), api.reads)

        language = "fa"
        config.start()
        runCurrent()
        assertEquals(listOf("en", "fa"), api.reads)
        assertEquals("fa", config.overrides.value.locale)
        assertEquals("filters in fa", config.overrides.value.text("deck_filters"))
    }

    @Test
    fun aSwitchWhoseFirstReadFailsIsReadAgainOnTheNextReturnToTheFront() = runTest {
        val api = Api().apply { serverStrings = { mapOf("deck_filters" to "filters in $it") } }
        val config = repository(api)
        config.start()
        runCurrent()
        assertEquals("en", config.overrides.value.locale)
        // A first switch to Persian (no stored Persian copy) on a network that fails.
        api.offline = true
        language = "fa"
        config.start()
        runCurrent()
        assertEquals(listOf("en", "fa"), api.reads)
        // Minutes later, back in front and online: the Persian document is read, not left for an hour.
        api.offline = false
        clock.advance(5 * 60_000L)
        config.refreshIfStale()
        runCurrent()
        assertEquals(listOf("en", "fa", "fa"), api.reads)
        assertEquals("fa", config.overrides.value.locale)
        assertEquals("filters in fa", config.overrides.value.text("deck_filters"))
    }

    @Test
    fun aCopyOfALanguageNoLongerOnScreenIsDropped() = runTest {
        val api = Api().apply { serverStrings = { mapOf("deck_filters" to "filters in $it") } }
        val config = repository(api)
        config.start()
        // Switched before the first answer came: the English one is not put on a Persian screen.
        language = "fa"
        runCurrent()
        assertNull(config.config.value)
        assertEquals(TextOverrides.Empty, config.overrides.value)
        config.start()
        runCurrent()
        assertEquals("filters in fa", config.overrides.value.text("deck_filters"))
    }

    @Test
    fun backInFrontTheDocumentIsReadAgainOnlyAfterAnHour() = runTest {
        val api = Api()
        val config = repository(api)
        // Before the first start there is nothing to refresh.
        config.refreshIfStale()
        runCurrent()
        assertEquals(emptyList<String>(), api.reads)

        config.start()
        runCurrent()
        assertEquals(1, api.reads.size)
        clock.advance(59 * 60_000L)
        config.refreshIfStale()
        runCurrent()
        assertEquals(1, api.reads.size)
        clock.advance(2 * 60_000L)
        config.refreshIfStale()
        runCurrent()
        assertEquals(2, api.reads.size)
        assertEquals(2L, config.config.value?.v)
        // A failed read leaves the copy, and the next return to the front tries again.
        api.offline = true
        clock.advance(ConfigRepository.STALE_AFTER_MS)
        config.refreshIfStale()
        runCurrent()
        assertEquals(2L, config.config.value?.v)
        config.refreshIfStale()
        runCurrent()
        assertEquals(4, api.reads.size)
    }

    @Test
    fun aConfigEventReadsANewerVersionOnceAfterItsSpread() = runTest {
        val api = Api()
        val config = repository(api)
        // Before the first start there is nothing to refresh.
        config.refreshIfNewer(5)
        advanceTimeBy(ConfigRepository.ANNOUNCED_SPREAD_MS + 1)
        runCurrent()
        assertEquals(emptyList<String>(), api.reads)

        config.start()
        runCurrent()
        assertEquals(1L, config.config.value?.v)
        // The version in hand: nothing to read.
        config.refreshIfNewer(1)
        advanceTimeBy(ConfigRepository.ANNOUNCED_SPREAD_MS + 1)
        runCurrent()
        assertEquals(1, api.reads.size)

        // A newer one: read after a random wait no longer than the spread; a second event folds into it.
        config.refreshIfNewer(2, random = Random(3))
        config.refreshIfNewer(2)
        runCurrent()
        assertEquals(1, api.reads.size)
        advanceTimeBy(ConfigRepository.ANNOUNCED_SPREAD_MS + 1)
        runCurrent()
        assertEquals(2, api.reads.size)
        // Reached: nothing more.
        advanceTimeBy(ConfigRepository.ANNOUNCED_SPREAD_MS + 1)
        runCurrent()
        assertEquals(2, api.reads.size)
    }

    @Test
    fun withoutASpreadTheNewerVersionIsReadAtOnce() = runTest {
        val api = Api()
        val config = repository(api)
        config.start()
        runCurrent()
        config.refreshIfNewer(2, spreadMs = 0)
        runCurrent()
        assertEquals(2, api.reads.size)
    }

    @Test
    fun aReadThatComesBackOlderIsTriedOnceMoreAndNoMore() = runTest {
        val api = Api()
        val config = repository(api)
        config.start()
        runCurrent()
        // The fake's document is at the number of reads so far: the first read after the event is still older.
        config.refreshIfNewer(3, spreadMs = 0)
        runCurrent()
        assertEquals(3, api.reads.size)
        assertEquals(3L, config.config.value?.v)
        // Far ahead: two reads, then it waits for the next event, return to the front or reconnection.
        config.refreshIfNewer(10, spreadMs = 0)
        runCurrent()
        assertEquals(5, api.reads.size)
    }

    @Test
    fun anEventDuringTheWaitRaisesWhatTheReadMustReach() = runTest {
        val api = Api()
        val config = repository(api)
        config.start()
        runCurrent()
        config.refreshIfNewer(2, spreadMs = 1_000, random = Random(1))
        config.refreshIfNewer(3, spreadMs = 1_000, random = Random(1))
        advanceTimeBy(3_000)
        runCurrent()
        // The first read reached 2, short of the 3 named during the wait, so a second read followed.
        assertEquals(3, api.reads.size)
        assertEquals(3L, config.config.value?.v)
    }
}
