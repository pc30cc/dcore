package app.core.feature.hints

import app.core.common.FakeClock
import app.core.model.Config
import app.core.model.Controls
import app.core.storage.MemorySecretStore
import app.core.storage.SecretStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.time.Duration

/** A match nobody has written in: the words it was offered wait on the phone, and after a day the best of them come once more. */
class QuietMatchesTest {
    private val store = MemorySecretStore()
    private val quiet = QuietMatches(store)
    private val clock = FakeClock()
    private var controls = Controls.Own
    private fun beginnings(from: QuietMatches = quiet) = Beginnings(OpeningQuestions(ask = { null }, config = MutableStateFlow(Config())), from, { controls }, clock)

    private fun ago(hours: Long) = clock.now().minus(Duration.ofHours(hours))

    @Test
    fun `the words wait for the evening, sealed`() = runTest {
        quiet.keep("1", listOf("Tea?", "Coffee?"))
        assertEquals("another launch of the app", listOf("Tea?", "Coffee?"), QuietMatches(store).words("1"))
        assertEquals(emptyList<String>(), quiet.words("2"))
        assertTrue("among the credentials, not the settings", store.storedSecrets.values.any { "Tea?" in it })
    }

    @Test
    fun `they go when somebody writes, and with the account`() = runTest {
        quiet.keep("1", listOf("Tea?"))
        quiet.keep("2", listOf("Coffee?"))
        quiet.forget("1")
        assertEquals(emptyList<String>(), quiet.words("1"))
        assertEquals(listOf("Coffee?"), quiet.words("2"))
        quiet.clear()
        assertEquals(emptyList<String>(), quiet.words("2"))
        assertTrue("nothing stays behind", store.storedSecrets.isEmpty())
    }

    @Test
    fun `only the latest matches are kept`() = runTest {
        repeat(QuietMatches.MOST + 5) { quiet.keep("$it", listOf("Tea?")) }
        assertEquals(emptyList<String>(), quiet.words("4"))
        assertEquals(listOf("Tea?"), quiet.words("5"))
    }

    @Test
    fun `what cannot be read is as if it never was`() = runTest {
        store.writeSecret("hints.quiet", "{not a list")
        assertEquals(emptyList<String>(), quiet.words("1"))
        quiet.keep("1", listOf("Tea?"))
        assertEquals(listOf("Tea?"), quiet.words("1"))
    }

    /** A phone with no room left loses what it was offered, and nothing else: the chat it belongs to goes on. */
    @Test
    fun `a full phone stops nobody`() = runTest {
        val full = object : SecretStore by store {
            override suspend fun writeSecret(name: String, value: String?) = throw IOException("no space left on device")
        }
        quiet.keep("1", listOf("Tea?"))
        val quiet = QuietMatches(full)
        quiet.keep("2", listOf("Coffee?"))
        assertTrue("offered as if for the first time", quiet.again("1"))
        quiet.forget("1")
        quiet.clear()
        assertEquals(emptyList<String>(), quiet.words("2"))
    }

    @Test
    fun `a new match is offered everything, a silent one the best once more`() = runTest {
        assertEquals(FirstWords.All, beginnings().words("1", ago(hours = 1)))
        assertEquals("as often as it is opened", FirstWords.All, beginnings().words("1", ago(hours = 23)))
        assertEquals("a day later", FirstWords.Best, beginnings().words("1", ago(hours = 24)))
        assertEquals("this once", FirstWords.None, beginnings().words("1", ago(hours = 30)))
        assertEquals("also after a restart", FirstWords.None, beginnings(QuietMatches(store)).words("1", ago(hours = 80)))
        assertEquals("each match has its own", FirstWords.Best, beginnings().words("2", ago(hours = 80)))
    }

    @Test
    fun `the panel says after how long`() = runTest {
        controls = Controls(JsonObject(mapOf("chat.hints_again_hours" to JsonPrimitive(6))))
        assertEquals(FirstWords.All, beginnings().words("1", ago(hours = 5)))
        assertEquals(FirstWords.Best, beginnings().words("1", ago(hours = 6)))
    }

    /** While the panel keeps the first words off nothing is offered, so the one time is not used up either. */
    @Test
    fun `off does not use up the one time`() = runTest {
        controls = Controls(JsonObject(mapOf("chat.hints" to JsonPrimitive(false))))
        beginnings().words("1", ago(hours = 30))
        controls = Controls.Own
        assertEquals(FirstWords.Best, beginnings().words("1", ago(hours = 31)))
    }

    @Test
    fun `remembering the words does not bring the one time back`() = runTest {
        assertTrue(quiet.again("1"))
        quiet.keep("1", listOf("Tea?"))
        assertFalse(quiet.again("1"))
        assertEquals(listOf("Tea?"), quiet.words("1"))
    }
}
