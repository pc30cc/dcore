package app.core.feature.poem

import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import app.core.R
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Templates
import androidx.compose.runtime.CompositionLocalProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fa-w411dp-h891dp-xhdpi")
class PoemScreenTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val ghazal = Ghazal(184, listOf(Couplet("یک", "دو"), Couplet("سه", "چهار"), Couplet("پنج", "شش")))
    private var today by mutableStateOf<DailyPoem.Today?>(DailyPoem.Today(1, ghazal, opened = false))
    private var opened = 0
    private val sent = mutableListOf<Pair<Couplet, String>>()

    private fun text(id: Int, vararg args: Any) = rule.activity.getString(id, *args)

    /** What a touch changed is seen first, then [ms] go by. */
    private fun pass(ms: Long) {
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(ms)
    }

    private fun show(still: Boolean = false) = rule.setContent {
        AppTheme(template = Templates.White) {
            CompositionLocalProvider(LocalReducedMotion provides still) {
                PoemScreen(
                    today,
                    onBack = {},
                    onOpen = {
                        opened++
                        today = today?.copy(opened = true)
                    },
                    onSend = { couplet, from -> sent += couplet to from },
                )
            }
        }
    }

    @Test
    fun `a finger let go early opens nothing, one held to the end does`() {
        rule.mainClock.autoAdvance = false
        show()
        rule.onNodeWithTag(SUN_TAG).performTouchInput { down(center) }
        pass(700)
        rule.onNodeWithTag(SUN_TAG).performTouchInput { up() }
        pass(1_500)
        assertEquals(0, opened)

        rule.onNodeWithTag(SUN_TAG).performTouchInput { down(center) }
        pass(2_000)
        assertEquals(1, opened)
        rule.mainClock.advanceTimeBy(2_000)
        rule.onNodeWithText(text(R.string.poem_number, "۱۸۴")).assertIsDisplayed()
    }

    @Test
    fun `a screen reader opens it with a click`() {
        rule.mainClock.autoAdvance = false
        show()
        rule.onNodeWithTag(SUN_TAG).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(1, opened)
    }

    @Test
    fun `with reduced motion a button opens it`() {
        show(still = true)
        rule.onNodeWithText(text(R.string.poem_open)).performClick()
        rule.waitForIdle()
        assertEquals(1, opened)
        rule.onNodeWithText("یک", substring = true).assertIsDisplayed()
    }

    @Test
    fun `the first couplet is the one that is sent until another is touched`() {
        today = today?.copy(opened = true)
        show(still = true)
        rule.onNodeWithText(text(R.string.poem_share)).performClick()
        rule.onNode(isSelectable() and hasText("چهار")).performScrollTo().performClick()
        rule.onNode(isSelectable() and hasText("چهار")).assertIsSelected()
        rule.onNodeWithText(text(R.string.poem_share)).performClick()
        assertEquals(listOf(ghazal.couplets[0], ghazal.couplets[1]), sent.map { it.first })
        assertTrue(sent.first().second, sent.first().second.contains("حافظ") && sent.first().second.contains("۱۸۴"))
    }

    @Test
    fun `the page says it is a poem and promises nothing`() {
        today = today?.copy(opened = true)
        show(still = true)
        rule.onNodeWithText(text(R.string.poem_honest)).performScrollTo().assertIsDisplayed()
        assertFalse(text(R.string.poem_honest).isBlank())
        rule.onAllNodesWithText(text(R.string.poem_wish_title)).assertCountEquals(0)
    }

    @Test
    fun `nothing is drawn before the poem is read`() {
        today = null
        show(still = true)
        rule.onAllNodesWithText(text(R.string.poem_wish_title)).assertCountEquals(0)
        rule.onAllNodesWithText(text(R.string.poem_share)).assertCountEquals(0)
    }
}
