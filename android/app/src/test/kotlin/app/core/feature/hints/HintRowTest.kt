package app.core.feature.hints

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The row the first words stand in: how much of a narrow page each may take. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w320dp-h640dp")
class HintRowTest {

    @get:Rule val compose = createComposeRule()

    private var type by mutableFloatStateOf(1f)
    private var long = ""

    /** A first word a little too long for one line beside the next one's edge, at any size of type, and a short one after it. */
    private fun show() {
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, type)) {
                AppTheme(template = Templates.of(Templates.WHITE)) {
                    long = rememberTextMeasurer().wordsOver(LocalDensity.current, AppTheme.template.type.labelSm)
                    Box { HintRow(listOf(long, SHORT), HintTones.onPage(Color.White, emptyList()), onChoose = {}) }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun TextMeasurer.wordsOver(density: Density, style: TextStyle): String =
        (1..99).map { List(it) { "a" }.joinToString(" ") }.first { with(density) { measure(it, style).size.width.toDp() } > ONE_LINE_BESIDE }

    private fun place(words: String): DpRect = compose.onNodeWithText(words).getBoundsInRoot()

    @Test
    fun `the edge of the next one stays in sight, and in large type the words have that room`() {
        show()
        val oneLine = place(SHORT).height
        assertTrue("two lines: ${place(long)}", place(long).width < BESIDE && place(long).height > 48.dp)
        assertEquals("each as tall as the tallest", place(long).height, oneLine)
        assertTrue("in sight: ${place(SHORT)}", place(SHORT).left < 320.dp - 28.dp)

        type = 1.5f
        compose.waitForIdle()
        assertTrue("one line: ${place(long)}", place(long).width > BESIDE && place(long).height < 60.dp)
        assertTrue("within the page: ${place(long)}", place(long).left >= 16.dp && place(long).right <= 304.dp)
    }

    private companion object {
        const val SHORT = "Tea or coffee?"

        /** What the page leaves for a card with the next one's edge beside it, and for the words on that card. */
        val BESIDE = 260.dp
        val ONE_LINE_BESIDE = 230.dp
    }
}
