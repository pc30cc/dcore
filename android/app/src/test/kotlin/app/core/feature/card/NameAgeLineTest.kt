package app.core.feature.card

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertWidthIsEqualTo
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.ProfileCard
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** One line of name and age where a long name is cut and the age stays (the grids, the requests, the profile's bar). */
@RunWith(AndroidJUnit4::class)
class NameAgeLineTest {

    @get:Rule val compose = createComposeRule()

    private val style = TextStyle(fontSize = 16.sp)

    /** What [ageAround] gives for each age, in one composition. */
    private fun around(vararg ages: Int?): List<Pair<String, String>> {
        val out = MutableList(ages.size) { "?" to "?" }
        compose.setContent {
            val number = rememberNumbers()
            ages.forEachIndexed { index, age -> out[index] = ageAround(age, number) }
        }
        compose.waitForIdle()
        return out
    }

    @Test
    fun theAgeComesAfterTheNameInEnglish() {
        assertEquals(listOf("" to ", 30", "" to ""), around(30, null))
    }

    @Test
    @Config(qualifiers = "+fa-ldrtl")
    fun theAgeComesAfterTheNameInPersianWithPersianDigits() {
        assertEquals(listOf("" to "، ۳۰"), around(30))
    }

    @Test
    fun itReadsAsTheSameTextAsNameAndAge() {
        val card = ProfileCard(id = "d1", name = "Bahar Example-Longname", age = 30)
        var whole = ""
        compose.setContent {
            val number = rememberNumbers()
            whole = nameAndAge(card, number)
            Box(Modifier.width(90.dp)) {
                NameAgeLine(card.name, card.age, number, style = style, color = Color.White, modifier = Modifier.testTag("line"))
            }
        }
        compose.onNodeWithText(whole).assertExists()
        assertTrue(whole.endsWith(", 30"))
    }

    /** Real text measuring: the default shadow counts one pixel a character. */
    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun aLongNameFillsTheRoomAndAShortOneDoesNot() {
        compose.setContent {
            val number = rememberNumbers()
            Box(Modifier.width(90.dp)) {
                NameAgeLine("Bahar Example-Longname The Third", 30, number, style = style, color = Color.White, modifier = Modifier.testTag("long"))
            }
            Box(Modifier.width(400.dp)) {
                NameAgeLine("Ali", 30, number, style = style, color = Color.White, modifier = Modifier.testTag("short"))
            }
        }
        compose.onNodeWithTag("long").assertWidthIsEqualTo(90.dp)
        val short = compose.onNodeWithTag("short").getUnclippedBoundsInRoot()
        assertTrue("a short name takes only its own width", short.right - short.left < 400.dp)
    }
}
