package app.core.feature.hints

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.isolate
import app.core.model.Config
import app.core.model.OpenerConfig
import app.core.model.OwnOpener
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.model.TextState
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import app.core.ui.season.LocalSeason
import app.core.ui.season.Season
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config as Phone
import java.io.IOException

/**
 * «سؤال شروع من» as a person meets it: the card in each of its states, and
 * the sheet from the first word to the saved question, through a refusal, a
 * question that is too long, an idea taken and given back, the app ended by
 * the system and the switch turned off while it is open.
 */
@RunWith(AndroidJUnit4::class)
@Phone(qualifiers = "w411dp-h891dp")
class OwnQuestionSheetTest {

    @get:Rule val compose = createComposeRule()

    private class Api : ServerApi by unsupportedApi() {
        val log = mutableListOf<String>()
        var question: OwnOpener? = null
        var trouble: ApiError? = null
        var saving: suspend (String) -> OwnOpener? = { OwnOpener(it, TextState.Approved) }

        override suspend fun ownOpener(): OwnOpener? {
            log += "read"
            trouble?.let { throw it }
            return question
        }

        override suspend fun setOpener(text: String): OwnOpener? {
            log += "save $text"
            return saving(text).also { question = it }
        }

        override suspend fun deleteOpener() {
            log += "remove"
            question = null
        }
    }

    private val api = Api()
    private val config = MutableStateFlow<Config?>(on(true))
    private var model: OwnQuestionModel? = null
    private var open by mutableStateOf(false)
    private var season by mutableStateOf<Season?>(null)
    private val ended = mutableListOf<Done>()

    private fun on(enabled: Boolean) = Config(opener = OpenerConfig(enabled = enabled, ideas = listOf(TEA, NIGHT)))

    /** The card with its sheet, as the editor holds them. */
    @Composable
    private fun Editor() {
        val model = model ?: OwnQuestionModel(api, config).also { model = it }
        val ui by model.state.collectAsState()
        AppTheme(template = Templates.of(Templates.WHITE)) {
            CompositionLocalProvider(LocalSeason provides season) {
                OwnQuestionPart(ui, "Sam", onOpen = { open = true }, onRetry = model::read)
                if (open) {
                    OwnQuestionSheet(model, onDismiss = { open = false }) {
                        model.heard()
                        ended += it
                    }
                }
            }
        }
    }

    private fun show() {
        compose.setContent { Editor() }
        compose.waitForIdle()
    }

    private val field get() = compose.onNode(hasSetTextAction())
    private fun written(words: String) = field.assert(SemanticsMatcher("holds «$words»") { it.config[SemanticsProperties.EditableText].text == words })
    private fun idea(words: String) = compose.onNode(hasText(words) and hasClickAction() and !hasSetTextAction())

    @Test
    fun `the first question, from the card to the page`() {
        show()
        compose.onNodeWithText("Everyone who writes to you sees this first.").assertIsDisplayed()
        compose.onNodeWithText("Write a question").performClick()
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithText("0 of 120").assertExists()
        compose.onNodeWithText("Take it off").assertDoesNotExist()
        field.performTextInput("Tea or\ncoffee?")
        written("Tea or coffee?")
        compose.onNodeWithText("14 of 120").assertExists()
        // The keyboard's own key saves.
        field.performImeAction()
        compose.waitUntil(5_000) { ended.isNotEmpty() }
        compose.waitForIdle()
        assertEquals(listOf(Done.Saved), ended)
        assertEquals(listOf("read", "save Tea or coffee?"), api.log)
        compose.onAllNodes(isDialog()).assertCountEquals(0)
        compose.onNodeWithText("${isolate("Sam")}’s question", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Tea or coffee?", substring = true).assertIsDisplayed()
    }

    @Test
    fun `an idea is put in the question and given back`() {
        season = Season("yalda", questions = listOf("Who do you spend the longest night with?"))
        show()
        compose.onNodeWithText("Write a question").performClick()
        idea("Who do you spend the longest night with?").assertIsDisplayed()
        field.performTextInput("My own")
        idea(TEA).performClick()
        written(TEA)
        idea(TEA).assert(SemanticsMatcher.expectValue(SemanticsProperties.Selected, true))
        idea("Who do you spend the longest night with?").performClick()
        written("Who do you spend the longest night with?")
        // A second tap: what stood there before the first of them.
        idea("Who do you spend the longest night with?").performClick()
        written("My own")
        assertEquals("nothing is saved by looking", listOf("read"), api.log)
    }

    @Test
    fun `a question that is too long says so and waits to be shorter`() {
        show()
        compose.onNodeWithText("Write a question").performClick()
        val long = "Where would you go? ".repeat(6) + "Now"
        assertEquals(123, long.length)
        field.performTextReplacement(long)
        compose.onNodeWithText("123 of 120").assertExists()
        compose.onNodeWithText("Make it a little shorter: up to 120 characters fit.").assertIsDisplayed()
        compose.onNodeWithText("Save").assertIsNotEnabled()
        field.performImeAction()
        field.performTextReplacement(long.take(119) + "?")
        compose.onNodeWithText("120 of 120").assertExists()
        compose.onNodeWithText("Make it a little shorter: up to 120 characters fit.").assertDoesNotExist()
        compose.onNodeWithText("Save").assertIsEnabled()
        assertEquals(listOf("read"), api.log)
        // A page that is pasted is no question: only its beginning comes in.
        field.performTextReplacement("word ".repeat(400))
        assertEquals(400, field.fetchSemanticsNode().config[SemanticsProperties.EditableText].length)
    }

    @Test
    fun `a refusal is said at the field, which keeps what was written`() {
        api.saving = { throw ApiError.Http(422, Problem(422, ProblemCodes.TEXT_REFUSED, members = JsonObject(mapOf("reason" to JsonPrimitive("contact"))))) }
        show()
        compose.onNodeWithText("Write a question").performClick()
        field.performTextInput("Will you write to @sam_67?")
        compose.onNodeWithText("Save").performClick()
        val why = "No numbers, usernames or links here. Just a question."
        compose.waitUntil(5_000) { compose.onAllNodes(hasText(why)).fetchSemanticsNodes().isNotEmpty() }
        written("Will you write to @sam_67?")
        field.assert(SemanticsMatcher.expectValue(SemanticsProperties.Error, why))
        assertEquals(emptyList<Done>(), ended)
        // Written again, the old reason goes.
        field.performTextReplacement("Will you write to me?")
        compose.onNodeWithText(why).assertDoesNotExist()
        api.saving = { OwnOpener(it, TextState.Checking) }
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(5_000) { ended.isNotEmpty() }
        assertEquals(listOf(Done.Reading), ended)
        compose.onNodeWithText("We’re reading it. Others see it once it’s approved.", substring = true).assertIsDisplayed()
    }

    /** What was refused went with the sheet: the next time it is about the question that is there, and nothing is wrong with that. */
    @Test
    fun `an old refusal is not said about the question that is there`() {
        api.question = OwnOpener(TEA, TextState.Approved)
        api.saving = { throw ApiError.Http(422, Problem(422, ProblemCodes.TEXT_REFUSED, members = JsonObject(mapOf("reason" to JsonPrimitive("contact"))))) }
        show()
        compose.onNodeWithText(TEA, substring = true).performClick()
        field.performTextReplacement("Will you write to @sam_67?")
        compose.onNodeWithText("Save").performClick()
        val why = "No numbers, usernames or links here. Just a question."
        compose.waitUntil(5_000) { compose.onAllNodes(hasText(why)).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasContentDescription("Close") and hasClickAction()).performClick()
        compose.waitUntil(5_000) { !open }
        compose.onAllNodes(isDialog()).assertCountEquals(0)

        compose.onNodeWithText(TEA, substring = true).performClick()
        written(TEA)
        compose.onNodeWithText(why).assertDoesNotExist()
        field.assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.Error))
    }

    @Test
    fun `one that was declined says why and can be another one`() {
        api.question = OwnOpener("Want to buy my phone?", TextState.Rejected, "No selling here.")
        show()
        compose.onNodeWithText("No selling here. Write another one.", substring = true).assertIsDisplayed().performClick()
        written("Want to buy my phone?")
        compose.onNodeWithText("Save").assertIsNotEnabled()
        field.performTextReplacement("What did you buy last?")
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(5_000) { ended.isNotEmpty() }
        assertEquals(TextState.Approved, model?.state?.value?.question?.status)
        compose.onNodeWithText("No selling here. Write another one.", substring = true).assertDoesNotExist()
    }

    @Test
    fun `taken off without a question back, and there again if they want it`() {
        api.question = OwnOpener(TEA, TextState.Approved)
        show()
        compose.onNodeWithText(TEA, substring = true).performClick()
        compose.onNodeWithText("Take it off").performScrollTo().performClick()
        compose.waitUntil(5_000) { ended.isNotEmpty() }
        compose.waitForIdle()
        assertEquals(listOf(Done.TakenOff), ended)
        compose.onNodeWithText("Write a question").performClick()
        written(TEA)
        compose.onNodeWithText("Save").assertIsEnabled()
    }

    @Test
    fun `turned off while the sheet is open, it closes and nothing is left`() {
        api.saving = { throw ApiError.Http(403, Problem(403, ProblemCodes.OPENER_OFF)) }
        show()
        compose.onNodeWithText("Write a question").performClick()
        field.performTextInput("Tea or coffee?")
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(5_000) { ended.isNotEmpty() }
        compose.waitForIdle()
        assertEquals(listOf(Done.Off), ended)
        compose.onAllNodes(isDialog()).assertCountEquals(0)
        compose.onNodeWithText("My opening question").assertDoesNotExist()
        compose.onNodeWithText("Write a question").assertDoesNotExist()
    }

    @Test
    fun `what was typed is there again after the system ended the app`() {
        val system = StateRestorationTester(compose)
        val ui = OwnQuestionUi(on = true, read = true, question = OwnOpener("Tea or coffee?", TextState.Approved), ideas = listOf(TEA))
        system.setContent { AppTheme(template = Templates.of(Templates.WHITE)) { OwnQuestionForm(ui, onSave = {}, onTakeOff = {}, onWritten = {}) } }
        written("Tea or coffee?")
        field.performTextReplacement("Mountains or")
        idea(TEA).performClick()
        system.emulateSavedInstanceStateRestore()
        written(TEA)
        // Also what the idea took the place of.
        idea(TEA).performClick()
        written("Mountains or")
    }

    @Test
    fun `the sheet comes back once the question is read again`() {
        val system = StateRestorationTester(compose)
        open = true
        system.setContent { Editor() }
        compose.waitForIdle()
        compose.onAllNodes(isDialog()).assertCountEquals(1)
        // A new process: a new model, which has read nothing yet, and no network.
        model = null
        api.trouble = ApiError.Http(503, Problem(503, null))
        system.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        compose.onAllNodes(isDialog()).assertCountEquals(0)
        api.trouble = null
        api.question = OwnOpener(TEA, TextState.Approved)
        compose.runOnIdle { model!!.resumed() }
        compose.waitForIdle()
        compose.onAllNodes(isDialog()).assertCountEquals(1)
        written(TEA)
    }

    @Test
    fun `turned off while the app was away, the sheet does not come back`() {
        val system = StateRestorationTester(compose)
        open = true
        system.setContent { Editor() }
        compose.waitForIdle()
        model = null
        config.value = on(false)
        system.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        compose.onAllNodes(isDialog()).assertCountEquals(0)
        assertEquals(false, open)
        assertEquals(listOf(Done.Off), ended)
    }

    @Test
    fun `one that could not be read is asked for again, and the missing network has its own words`() {
        api.trouble = ApiError.Http(503, Problem(503, null))
        show()
        compose.onNodeWithText("Write a question").assertDoesNotExist()
        compose.onNodeWithText("Something went wrong. Try again.").assertIsDisplayed()
        api.trouble = ApiError.Network(IOException("no network"))
        compose.onNodeWithText("Try again").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("You’re offline.").assertIsDisplayed()
        compose.onNodeWithText("Something went wrong. Try again.").assertDoesNotExist()
        api.trouble = null
        api.question = OwnOpener(TEA, TextState.Approved)
        compose.onNodeWithText("Try again").performClick()
        compose.waitForIdle()
        compose.onNodeWithText(TEA, substring = true).assertIsDisplayed()
    }

    @Test
    fun `off, there is no card, and it comes as soon as it is on`() {
        config.value = on(false)
        show()
        compose.onNodeWithText("My opening question").assertDoesNotExist()
        assertEquals(emptyList<String>(), api.log)
        config.value = on(true)
        compose.waitForIdle()
        compose.onNodeWithText("Write a question").assertIsDisplayed()
        assertNull(model?.state?.value?.done)
    }

    private companion object {
        const val TEA = "Where did you have the best tea of your life?"
        const val NIGHT = "Early mornings or late nights?"
    }
}
