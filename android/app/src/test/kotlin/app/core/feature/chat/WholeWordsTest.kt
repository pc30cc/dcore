package app.core.feature.chat

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A chat's last line ends with a whole word where it does not fit: cut inside one, Persian letters push the dots out of it. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp")
class WholeWordsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val style = TextStyle(fontSize = 16.sp)
    private lateinit var measurer: TextMeasurer

    private fun measurer() = compose.setContent { measurer = rememberTextMeasurer() }

    @Test
    fun whatFitsIsLeftAsItIs() {
        measurer()
        val line = measurer.wholeWords("فردا عصر می‌بینمت", style, width = 2_000)
        assertEquals("فردا عصر می‌بینمت", line.layoutInput.text.text)
    }

    @Test
    fun whatDoesNotEndsWithAWholeWord() {
        measurer()
        val words = "راستی، اون کافه‌ای که گفتی کجاست؟"
        val whole = measurer.wholeWords(words, style, width = 2_000).size.width
        for (width in whole / 3 until whole step 3) {
            val line = measurer.wholeWords(words, style, width)
            val shown = line.layoutInput.text.text
            assertTrue("$shown in $width", shown.endsWith("…") && words.startsWith(shown.dropLast(1)) && words[shown.length - 1] in " ،")
            assertFalse("all of it is in the line", line.hasVisualOverflow)
            assertTrue(line.size.width <= width)
        }
    }

    /** Also where lines are evened out: such a paragraph would take more of them than it may, and each would end early. */
    @Test
    fun severalLinesEndWithAWholeWordToo() {
        measurer()
        val words = "اگه همین الان یه بلیت یه‌طرفه به هر جای دنیا که دلت بخواد تو دستت بود، کجا می‌رفتی و اولین کاری که اونجا می‌کردی چی بود؟"
        val whole = measurer.wholeWords(words, style, width = 5_000).size.width
        for (lines in 2..3) for (even in listOf(LineBreak.Simple, LineBreak.Heading)) for (width in whole / 8 until whole step 17) {
            val some = measurer.wholeWords(words, style.copy(lineBreak = even), width, lines)
            val shown = some.layoutInput.text.text
            val at = "$shown on $lines of $width"
            assertTrue(at, some.lineCount <= lines && some.size.width <= width)
            assertFalse(at, some.hasVisualOverflow)
            if (shown != words) {
                assertTrue(at, shown.endsWith("…") && words.startsWith(shown.dropLast(1)) && words[shown.length - 1] in " ،")
                assertEquals("$at: as many lines as it may take", lines, some.lineCount)
            }
        }
    }

    /** What stands beside them is as tall as they are, and they take no more of the room than their longest line. */
    @Test
    fun whatIsLaidOutIsAsLargeAsItsLines() {
        val words = "بهترین چای زندگیت کجا بود و با کی خوردیش؟"
        compose.setContent {
            CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
                Row(Modifier.width(200.dp).height(IntrinsicSize.Min)) {
                    Box(Modifier.width(4.dp).fillMaxHeight().testTag("bar"))
                    WholeWords(words, style.copy(lineBreak = LineBreak.Heading), Color.Black, Modifier.testTag("words"), lines = 3)
                }
            }
        }
        val bar = compose.onNodeWithTag("bar").getBoundsInRoot()
        val block = compose.onNodeWithTag("words").getBoundsInRoot()
        assertEquals((bar.bottom - bar.top).value, (block.bottom - block.top).value, 0.5f)
        assertTrue("more than one line: $block", (block.bottom - block.top) > 30.dp)
        assertTrue("as wide as its longest line: $block", (block.right - block.left) < 190.dp)
        compose.onNodeWithTag("words").assertTextEquals(words)
    }

    @Test
    fun oneLongWordIsCutWhereItMustBe() {
        measurer()
        val word = "Donaudampfschifffahrtsgesellschaft"
        val line = measurer.wholeWords(word, style, width = measurer.wholeWords(word, style, 2_000).size.width / 2)
        assertEquals(word, line.layoutInput.text.text)
        assertTrue(line.hasVisualOverflow)
    }
}
