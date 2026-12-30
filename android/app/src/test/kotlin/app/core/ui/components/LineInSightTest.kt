package app.core.ui.components

import android.view.View
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextInputSelection
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.requestFocus
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.CardLayout
import app.core.feature.profile.AnswerField
import app.core.testing.keyboard
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Whoever writes a long text on a small phone, in large words, sees the line
 * they are writing: it does not go on behind the keyboard, in the sheets of
 * the own page and on a page that scrolls.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LineInSightTest {

    @get:Rule val compose = createComposeRule()

    private var text by mutableStateOf("")
    private var view: View? = null
    private val field get() = compose.onNode(hasSetTextAction())

    @Test
    fun `an answer on its card`() {
        sheet { AnswerField("سؤال", text, { text = it }, 300, AppTheme.template.tints.violet) }
        everyLineIsSeen(CardLayout.pad, ::overTheButton)
    }

    @Test
    fun `the text about oneself`() {
        sheet { AppTextArea(text, { text = it }, maxLength = 500) }
        everyLineIsSeen(AREA, ::overTheButton)
    }

    @Test
    fun `a text on a page that scrolls`() {
        compose.setContent {
            view = LocalView.current
            AppTheme(template = Templates.of(Templates.WHITE)) {
                Column(Modifier.imePadding().verticalScroll(rememberScrollState())) {
                    Spacer(Modifier.height(320.dp))
                    AppTextArea(text, { text = it }, maxLength = 500)
                    Spacer(Modifier.height(320.dp))
                }
            }
        }
        everyLineIsSeen(AREA) { 0.dp to compose.onRoot().getUnclippedBoundsInRoot().bottom - KEYBOARD.dp }
    }

    /** What the field is given back is what it shows, also when that is less than was typed, and the caret stays where it was. */
    @Test
    fun `no more than there is room for`() {
        sheet { AppTextArea(text, { text = it }, maxLength = 10) }
        field.performTextInput("سلام")
        field.performTextInput(" به همه‌ی شما")
        assertEquals("سلام به همه‌ی شما".take(10), text)
        written("سلام به همه‌ی شما".take(10))
        field.performTextInput("دوباره")
        written("سلام به همه‌ی شما".take(10))
        field.performTextReplacement("نه")
        assertEquals("نه", text)
        written("نه")
        // Changed from outside, as by a suggestion that is tapped.
        text = "یک چیز دیگه"
        compose.waitForIdle()
        written("یک چیز دیگه")
    }

    private fun written(words: String) {
        compose.waitForIdle()
        assertEquals(words, field.fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
    }

    @OptIn(ExperimentalMaterial3Api::class)
    private fun sheet(content: @Composable () -> Unit) {
        compose.setContent {
            view = LocalView.current
            AppTheme(template = Templates.of(Templates.WHITE)) {
                AppBottomSheet(onDismissRequest = {}) { SheetBody(title = TITLE, action = SAVE, onAction = {}) { content() } }
            }
        }
        compose.waitForIdle()
    }

    /** What can be read of a sheet: under its title, and over its button, short of the edge where what goes on turns pale. */
    private fun overTheButton(): Pair<Dp, Dp> {
        val end = compose.onNodeWithText(SAVE).getUnclippedBoundsInRoot().top - ACTION_TOP
        val goesOn = field.getUnclippedBoundsInRoot().bottom > end + 1.dp
        return compose.onNodeWithText(TITLE).getUnclippedBoundsInRoot().bottom to if (goesOn) end - PALE else end
    }

    @OptIn(ExperimentalTestApi::class)
    private fun everyLineIsSeen(over: Dp, seen: () -> Pair<Dp, Dp>) {
        field.requestFocus()
        compose.keyboard(view!!, KEYBOARD)
        for ((n, word) in LONG.split(" ").withIndex()) {
            field.performTextInput(if (n == 0) word else " $word")
            lineIsSeen("after «$word»", over, seen())
        }
        // Back to the first line, as by a finger on it, and once more to the end.
        field.performTextInputSelection(TextRange(0))
        lineIsSeen("at the beginning", over, seen())
        field.performTextInputSelection(TextRange(text.length))
        lineIsSeen("at the end again", over, seen())
        // The keyboard goes and comes over a long text.
        compose.keyboard(view!!, 0)
        compose.keyboard(view!!, KEYBOARD)
        lineIsSeen("under the keyboard that came", over, seen())
    }

    private fun lineIsSeen(moment: String, over: Dp, seen: Pair<Dp, Dp>) {
        compose.waitForIdle()
        val node = field.fetchSemanticsNode()
        val laid = mutableListOf<TextLayoutResult>()
        node.config[SemanticsActions.GetTextLayoutResult].action!!.invoke(laid)
        val line = laid.single().getCursorRect(node.config[SemanticsProperties.TextSelectionRange].end)
        val top = field.getUnclippedBoundsInRoot().top + over
        with(compose.density) {
            val (from, to) = seen
            assertTrue("$moment the line starts at ${top + line.top.toDp()}, above $from", top + line.top.toDp() >= from - 1.dp)
            assertTrue("$moment the line ends at ${top + line.bottom.toDp()}, below $to", top + line.bottom.toDp() <= to + 1.dp)
        }
    }

    private companion object {
        const val TITLE = "درباره‌ی من"
        const val SAVE = "ذخیره"
        const val KEYBOARD = 230
        const val LONG =
            "صبح‌ها قبل از همه بیدار می‌شم و چای می‌ذارم، بعد تا سر کوچه پیاده می‌رم و نون تازه می‌گیرم. آخر هفته‌ها اگه هوا خوب باشه می‌زنم به کوه، " +
                "اگه نباشه یه فیلم قدیمی و یه کاسه تخمه. از آدم‌هایی خوشم میاد که وسط حرفشون می‌خندن و برای پیدا کردن یه کافه‌ی خوب نیم ساعت راه می‌رن."

        /** Over the first line of a text area (`AppTextArea`). */
        val AREA = 14.dp

        /** Between what scrolls and the button, and the pale edge of what scrolls (`SheetBody`, `SoftScroll`). */
        val ACTION_TOP = 16.dp
        val PALE = 24.dp
    }
}
