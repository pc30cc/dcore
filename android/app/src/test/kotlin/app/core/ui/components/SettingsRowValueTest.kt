package app.core.ui.components

import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.TextLayoutResult
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.abs

@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h800dp", fontScale = 1.3f)
class SettingsRowValueTest {
    @get:Rule
    val compose = createComposeRule()

    private fun layoutOf(text: String): TextLayoutResult {
        val out = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode()
            .config[SemanticsActions.GetTextLayoutResult].action?.invoke(out)
        return out.single()
    }

    private fun boundsOf(text: String): Rect =
        compose.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot

    private fun widthOf(text: String): Float = boundsOf(text).width

    @Test
    fun aShortValueStaysWholeWhileTheTitleWraps() {
        val title = "Super likes and boosts"
        val value = "1 super like"
        compose.setContent {
            AppTheme(template = Templates.Neon) {
                SettingsGroup { SettingsRow(title, value = value, onClick = {}) }
            }
        }
        compose.waitForIdle()
        // The two do not fit on one line here, so the title is the one that wraps.
        assertTrue(layoutOf(title).lineCount > 1)
        assertFalse(layoutOf(value).isLineEllipsized(0))
    }

    @Test
    fun aLongValueBesideALongTitleKeepsHalfTheRow() {
        val title = "Notifications about new matches and messages"
        val value = "someone.with.a.rather.long.address@example.com"
        compose.setContent {
            AppTheme(template = Templates.Neon) {
                SettingsGroup { SettingsRow(title, value = value, onClick = {}) }
            }
        }
        compose.waitForIdle()
        assertTrue(layoutOf(value).isLineEllipsized(0))
        val titleWidth = widthOf(title)
        val valueWidth = widthOf(value)
        val density = compose.density.density
        assertTrue("title $titleWidth, value $valueWidth", abs(titleWidth - valueWidth) <= 2 * density)
    }

    @Test
    fun anAddressIsReadWholeUnderItsTitleWhereItDoesNotFitBesideIt() {
        val near = "Phone"
        val number = "0912 345 6789"
        val title = "Email the support team"
        val address = "someone.at.support@example.com"
        compose.setContent {
            AppTheme(template = Templates.Neon) {
                SettingsGroup {
                    SettingsRow(near, value = number, wholeValue = true, onClick = {})
                    SettingsRow(title, value = address, wholeValue = true, onClick = {})
                }
            }
        }
        compose.waitForIdle()
        assertEquals("beside its title while it fits", 1, layoutOf(near).lineCount)
        assertTrue(boundsOf(number).top < boundsOf(near).bottom)
        assertEquals(1, layoutOf(title).lineCount)
        assertFalse(layoutOf(address).isLineEllipsized(0))
        assertTrue("under it where it does not", boundsOf(address).top >= boundsOf(title).bottom)
        assertEquals(boundsOf(title).left, boundsOf(address).left, 1f)
    }
}
