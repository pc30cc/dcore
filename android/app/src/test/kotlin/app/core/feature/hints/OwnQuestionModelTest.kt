package app.core.feature.hints

import app.core.model.Config
import app.core.model.OpenerConfig
import app.core.model.OwnOpener
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.TextState
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException

/**
 * The person's own opening question while the profile is edited: nothing
 * while the panel has it off, what may be saved, each way the server can
 * answer, and the switch turned off in the middle.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class OwnQuestionModelTest {

    @Before fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After fun tearDown() = Dispatchers.resetMain()

    /** What the account has, and what the server says to the next change. */
    private class Api : ServerApi by unsupportedApi() {
        val log = mutableListOf<String>()
        var question: OwnOpener? = null
        var reading: suspend () -> OwnOpener? = { question }
        var saving: suspend (String) -> OwnOpener? = { OwnOpener(it, TextState.Approved) }
        var removing: suspend () -> Unit = {}

        override suspend fun ownOpener(): OwnOpener? {
            log += "read"
            return reading()
        }

        override suspend fun setOpener(text: String): OwnOpener? {
            log += "save $text"
            return saving(text).also { question = it }
        }

        override suspend fun deleteOpener() {
            log += "remove"
            removing()
            question = null
        }
    }

    private val api = Api()
    private val config = MutableStateFlow<Config?>(on(true))
    private var refreshed = 0
    private val model by lazy { OwnQuestionModel(api, config) { refreshed++ } }
    private val ui get() = model.state.value

    private fun on(enabled: Boolean) = Config(opener = OpenerConfig(enabled = enabled, ideas = listOf(TEA, "Early mornings or late nights?")))
    private fun refusal(status: Int, code: String?, reason: String? = null) = ApiError.Http(status, Problem(status, code, members = JsonObject(reason?.let { mapOf("reason" to JsonPrimitive(it)) }.orEmpty())))

    @Test
    fun `off and an older server ask nothing and show nothing`() {
        for (said in listOf(null, Config(), on(false))) {
            config.value = said
            val model = OwnQuestionModel(api, config)
            model.read()
            model.resumed()
            model.save(TEA)
            model.takeOff()
            assertFalse(model.state.value.on)
            assertEquals(emptyList<String>(), api.log)
        }
    }

    @Test
    fun `it is read when the editor opens and the ideas are the panel's`() {
        assertTrue(ui.on && ui.read)
        assertNull(ui.question)
        assertEquals(listOf(TEA, "Early mornings or late nights?"), ui.ideas)
        assertEquals(listOf("read"), api.log)
        model.resumed()
        assertEquals("nothing is waited for", listOf("read"), api.log)
    }

    @Test
    fun `a read that failed says so and is made again in front`() {
        api.reading = { throw ApiError.Network(IOException("no network")) }
        assertTrue(ui.failed && !ui.read)
        api.reading = { OwnOpener(TEA, TextState.Checking) }
        model.resumed()
        assertTrue(ui.read && !ui.failed)
        assertEquals(TEA, ui.question?.text)
        // Still with the team: asked again each time the page comes back, until it is decided.
        api.reading = { OwnOpener(TEA, TextState.Approved) }
        model.resumed()
        model.resumed()
        assertEquals(TextState.Approved, ui.question?.status)
        assertEquals(3, api.log.size)
        // A later read that fails leaves what is known.
        api.reading = { throw ApiError.Network(IOException("no network")) }
        model.read()
        assertTrue(ui.read && !ui.failed)
    }

    @Test
    fun `what is counted is what is sent`() {
        val most = "a".repeat(59) + "  \n " + "b".repeat(60)
        assertEquals(120, lengthOf(asQuestion("  $most ")))
        assertTrue(ui.takes(most))
        model.save("  $most ")
        assertEquals("save " + "a".repeat(59) + " " + "b".repeat(60), api.log.last())
        assertFalse("121", ui.takes(most + "b"))
        model.save(most + "b")
        assertEquals("nothing more was sent", 2, api.log.size)
    }

    @Test
    fun `a question has a letter in it`() {
        for (none in listOf("", "   ", "؟؟؟", "123 !?", "\u200c", "🙂🙂")) assertFalse(none, ui.takes(none))
        for (some in listOf("چی؟", "?a", "Çay?", "🙂 و؟")) assertTrue(some, ui.takes(some))
        assertEquals("a half space counts, a face is one", 8, lengthOf(asQuestion("می\u200cری؟ 🙂 ")))
        assertEquals("the spaces a phone's keyboard knows", "یه سؤال ساده", asQuestion("یه\u00a0سؤال\u2028\u3000ساده\t"))
        assertEquals("what a paste brings along unseen, and the server refuses", "چای یا قهوه؟", asQuestion("\u0000چای \u0001\u000Bیا قهوه\u007F؟\u001B"))
    }

    @Test
    fun `it is saved, or read by the team first`() {
        model.save(" $TEA")
        assertEquals(Done.Saved, ui.done)
        assertEquals(OwnOpener(TEA, TextState.Approved), ui.question)
        model.heard()
        assertNull(ui.done)
        for (state in listOf(TextState.Checking, TextState.Unknown)) {
            api.saving = { OwnOpener(it, state) }
            model.save("$state?")
            assertEquals(Done.Reading, ui.done)
            assertEquals("$state?", ui.question?.text)
        }
    }

    @Test
    fun `the same words again ask nothing`() {
        api.question = OwnOpener(TEA, TextState.Checking)
        model.save("  $TEA  ")
        assertEquals(Done.Kept, ui.done)
        assertNull("the page has nothing to say about it", Done.Kept.words)
        assertEquals(listOf("read"), api.log)
    }

    @Test
    fun `one the team declined becomes another one first`() {
        api.question = OwnOpener("Buy my phone?", TextState.Rejected, "No selling here.")
        assertFalse(ui.takes("Buy my phone?"))
        assertFalse(ui.takes(" Buy  my phone? "))
        assertTrue(ui.takes("Buy my phone? No?"))
        // Declined on the spot: the sheet stays, for its reason is said at the field.
        api.saving = { OwnOpener(it, TextState.Rejected, "No selling here.") }
        model.save("And my car?")
        assertNull(ui.done)
        assertEquals("No selling here.", ui.question?.rejectReason)
        assertFalse(ui.busy)
    }

    @Test
    fun `each refusal has its words and the question there was stays`() {
        api.question = OwnOpener(TEA, TextState.Approved)
        val refusals = listOf(
            refusal(422, ProblemCodes.TEXT_REFUSED, "contact") to Refusal.Contact,
            refusal(422, ProblemCodes.TEXT_REFUSED) to Refusal.Words,
            refusal(400, ProblemCodes.VALIDATION_FAILED) to Refusal.Length,
            refusal(422, ProblemCodes.FIELD_INVALID) to Refusal.Name,
            refusal(429, ProblemCodes.RATE_LIMITED) to Refusal.Often,
            refusal(503, null) to Refusal.Failed,
            ApiError.Network(IOException("no network")) to Refusal.Offline,
        )
        for ((e, refusal) in refusals) {
            api.saving = { throw e }
            model.save("Coffee?")
            assertEquals(refusal, ui.refusal)
            assertNull(ui.done)
            assertFalse(ui.busy)
            assertEquals(TEA, ui.question?.text)
            model.written()
            assertNull("old once it is written again", ui.refusal)
        }
        assertEquals("each has words of its own", Refusal.entries.size, Refusal.entries.map { it.words }.toSet().size)
    }

    @Test
    fun `what was being written when the sheet closed is there again`() {
        api.question = OwnOpener(TEA, TextState.Approved)
        assertEquals(TEA, model.state.value.first)
        model.left("Coffee, or rather")
        assertEquals("Coffee, or rather", ui.first)
        assertEquals("the question is still the one the account has", TEA, ui.question?.text)
        // Nothing is kept that is the question already, or nothing at all.
        model.left(" $TEA ")
        assertNull(ui.unsent)
        model.left("  ")
        assertNull(ui.unsent)
        // Saved, or taken off, it is no longer waiting.
        model.left("Coffee, or rather")
        model.save("Coffee?")
        assertNull(ui.unsent)
        assertEquals("Coffee?", ui.first)
        model.left("Or tea?")
        model.takeOff()
        assertEquals("Coffee?", ui.first)
    }

    @Test
    fun `an answer that never came is asked for once the sheet is closed`() {
        api.question = OwnOpener(TEA, TextState.Approved)
        api.saving = {
            // The server has it; the way back is gone.
            api.question = OwnOpener(it, TextState.Approved)
            throw ApiError.Network(IOException("no answer"))
        }
        model.save("Coffee?")
        assertEquals(Refusal.Offline, ui.refusal)
        assertEquals(TEA, ui.question?.text)
        model.left("Coffee?")
        assertEquals("Coffee?", ui.question?.text)
        assertNull("it is saved: nothing waits", ui.unsent)
        assertEquals(listOf("read", "save Coffee?", "read"), api.log)
        // It holds now, so nobody asks again.
        model.resumed()
        assertEquals(3, api.log.size)
    }

    @Test
    fun `while it is on its way nothing else goes out`() {
        val slow = CompletableDeferred<Unit>()
        api.saving = { slow.await(); OwnOpener(it, TextState.Approved) }
        model.save(TEA)
        assertTrue(ui.busy)
        assertFalse(ui.takes("Coffee?"))
        model.save("Coffee?")
        model.takeOff()
        assertEquals(listOf("read", "save $TEA"), api.log)
        slow.complete(Unit)
        assertEquals(Done.Saved, ui.done)
    }

    @Test
    fun `taken off, it can be put back`() {
        api.question = OwnOpener(TEA, TextState.Approved)
        model.takeOff()
        assertNull(ui.question)
        assertEquals(Done.TakenOff, ui.done)
        assertEquals("the sheet opens with it again", TEA, ui.taken)
        model.heard()
        assertTrue(ui.takes(ui.taken))
        model.save(ui.taken)
        assertEquals("", ui.taken)
        // Not taken off without a network: it is still there, and the sheet says why.
        api.removing = { throw ApiError.Network(IOException("no network")) }
        model.takeOff()
        assertEquals(TEA, ui.question?.text)
        assertEquals(Refusal.Offline, ui.refusal)
    }

    @Test
    fun `switched off in the middle, nothing of it is left`() {
        api.question = OwnOpener(TEA, TextState.Approved)
        assertTrue(ui.read)
        api.saving = { throw refusal(403, ProblemCodes.OPENER_OFF) }
        model.save("Coffee?")
        assertEquals(OwnQuestionUi(done = Done.Off), ui)
        assertEquals("the configuration is read again", 1, refreshed)
        config.value = on(false)
        model.read()
        model.save("Coffee?")
        assertEquals(listOf("read", "save Coffee?"), api.log)
        // And on again: read anew, with nothing said about before.
        config.value = on(true)
        assertEquals(TEA, ui.question?.text)
        assertNull(ui.done)
    }

    @Test
    fun `the panel's switch is heard at once`() {
        assertTrue(ui.on)
        val slow = CompletableDeferred<OwnOpener?>()
        api.reading = { slow.await() }
        model.read()
        config.value = on(false)
        assertEquals(OwnQuestionUi(done = Done.Off), ui)
        slow.complete(OwnOpener(TEA, TextState.Approved))
        assertEquals("an answer that comes later changes nothing", OwnQuestionUi(done = Done.Off), ui)
        assertEquals(0, refreshed)
    }

    /** The switch goes off while a save, or taking it off, is on its way: whatever the server says to that then, the part is gone and stays gone. */
    @Test
    fun `off while it is on its way, the answer changes nothing`() {
        val answers = listOf<suspend () -> Unit>({}, { throw refusal(422, ProblemCodes.TEXT_REFUSED, "contact") }, { throw ApiError.Network(IOException("no network")) })
        for (act in listOf<(OwnQuestionModel) -> Unit>({ it.save("Coffee?") }, { it.takeOff() })) {
            for (answer in answers) {
                config.value = on(true)
                api.question = OwnOpener(TEA, TextState.Approved)
                val slow = CompletableDeferred<Unit>()
                api.saving = { slow.await(); answer(); OwnOpener(it, TextState.Approved) }
                api.removing = { slow.await(); answer() }
                val model = OwnQuestionModel(api, config)
                act(model)
                assertTrue(model.state.value.busy)
                config.value = on(false)
                assertEquals(OwnQuestionUi(done = Done.Off), model.state.value)
                slow.complete(Unit)
                assertEquals(OwnQuestionUi(done = Done.Off), model.state.value)
            }
        }
    }

    @Test
    fun `off and on again while it is on its way, what holds is read`() {
        config.value = on(true)
        api.question = OwnOpener(TEA, TextState.Approved)
        val slow = CompletableDeferred<Unit>()
        api.saving = { slow.await(); OwnOpener(it, TextState.Approved).also { saved -> api.question = saved } }
        val model = OwnQuestionModel(api, config)
        model.save("Coffee?")
        config.value = on(false)
        config.value = on(true)
        assertEquals("what the account has as long as it is on its way", TEA, model.state.value.question?.text)
        slow.complete(Unit)
        assertEquals("Coffee?", model.state.value.question?.text)
        assertNull("nobody waits to hear how it ended", model.state.value.done)
        assertFalse(model.state.value.busy)
    }

    /** Saved once more before the first answer is back: that one belongs to what was turned off, and the sheet waits for its own. */
    @Test
    fun `off and on and saved again, only the answer to the last one ends the waiting`() {
        config.value = on(true)
        api.question = OwnOpener(TEA, TextState.Approved)
        val first = CompletableDeferred<Unit>()
        val second = CompletableDeferred<Unit>()
        api.saving = { text ->
            (if (text == "Coffee?") first else second).await()
            OwnOpener(text, TextState.Approved).also { api.question = it }
        }
        val model = OwnQuestionModel(api, config)
        model.save("Coffee?")
        config.value = on(false)
        config.value = on(true)
        model.save("Cocoa?")
        first.complete(Unit)
        assertTrue("its own answer is still on its way", model.state.value.busy)
        second.complete(Unit)
        assertFalse("nothing is waited for any more", model.state.value.busy)
        assertEquals(Done.Saved, model.state.value.done)
        assertEquals("Cocoa?", model.state.value.question?.text)
    }

    @Test
    fun `a slow read does not bring back what was changed meanwhile`() {
        api.question = OwnOpener(TEA, TextState.Checking)
        assertTrue(ui.read)
        val slow = CompletableDeferred<OwnOpener?>()
        api.reading = { slow.await() }
        model.read()
        model.save("Coffee?")
        slow.complete(OwnOpener(TEA, TextState.Checking))
        assertEquals("Coffee?", ui.question?.text)
    }

    private companion object {
        const val TEA = "Where did you have the best tea of your life?"
    }
}
