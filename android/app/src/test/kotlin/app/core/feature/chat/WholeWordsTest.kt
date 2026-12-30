package app.core.feature.chat

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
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

    @Test
    fun oneLongWordIsCutWhereItMustBe() {
        measurer()
        val word = "Donaudampfschifffahrtsgesellschaft"
        val line = measurer.wholeWords(word, style, width = measurer.wholeWords(word, style, 2_000).size.width / 2)
        assertEquals(word, line.layoutInput.text.text)
        assertTrue(line.hasVisualOverflow)
    }
}
