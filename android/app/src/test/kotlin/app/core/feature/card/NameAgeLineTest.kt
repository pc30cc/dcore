package app.core.feature.card

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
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
import kotlin.math.abs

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
    fun aLongNameTakesTheRoomUpToItsCutAndAShortOneOnlyItsOwn() {
        compose.setContent {
            val number = rememberNumbers()
            Box(Modifier.width(90.dp)) {
                NameAgeLine("Bahar Example-Longname The Third", 30, number, style = style, color = Color.White, modifier = Modifier.testTag("long"))
            }
            Box(Modifier.width(400.dp)) {
                NameAgeLine("Ali", 30, number, style = style, color = Color.White, modifier = Modifier.testTag("short"))
            }
        }
        // Up to the cut: the room less what was left after the last letter that fits.
        val long = compose.onNodeWithTag("long").getUnclippedBoundsInRoot()
        assertTrue("a long name takes the room up to its cut: $long", long.right - long.left <= 90.dp && long.right - long.left > 75.dp)
        val short = compose.onNodeWithTag("short").getUnclippedBoundsInRoot()
        assertTrue("a short name takes only its own width", short.right - short.left < 400.dp)
    }

    @Test
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun aCutNameIsGivenJustItsGlyphsSoTheAgeFollowsTheEllipsis() {
        val names = listOf(
            "Bahar Example-Longname The Third",
            "G\u00fcl\u015fen Karamano\u011flu B\u00fcy\u00fckkarao\u011flan",
            "\u0633\u06cc\u062f\u0647 \u0645\u0647\u0633\u0627 \u062d\u0633\u06cc\u0646\u200c\u0632\u0627\u062f\u0647 \u0637\u0628\u0627\u0637\u0628\u0627\u06cc\u06cc",
        )
        val problems = mutableListOf<String>()
        var cut = 0
        var whole = 0
        var kept = 0
        compose.setContent {
            val measurer = rememberTextMeasurer()
            SideEffect {
                for (name in names) {
                    for (room in 60..420 step 7) {
                        val given = drawnWidth(measurer, name, style, room)
                        val inRoom = measurer.measure(name, style, overflow = TextOverflow.Ellipsis, maxLines = 1, constraints = Constraints(maxWidth = room))
                        if (!inRoom.isLineEllipsized(0)) {
                            whole += 1
                            if (given != room) problems += "$room: a name that fits got $given"
                            continue
                        }
                        cut += 1
                        val inGiven = measurer.measure(name, style, overflow = TextOverflow.Ellipsis, maxLines = 1, constraints = Constraints(maxWidth = given))
                        val drawn = inRoom.getLineRight(0) - inRoom.getLineLeft(0)
                        val drawnInGiven = inGiven.getLineRight(0) - inGiven.getLineLeft(0)
                        if (given > room) problems += "$room: given $given, more than the room"
                        // Never cut elsewhere than the room cuts it.
                        if (abs(drawnInGiven - drawn) > 0.01f) problems += "$room: cut elsewhere in $given ($drawn, then $drawnInGiven)"
                        // Just the glyphs, or the whole room where less would cut it elsewhere.
                        if (given == room) kept += 1 else if (given - drawnInGiven >= 1f) problems += "$room: $given for glyphs $drawnInGiven"
                    }
                }
            }
        }
        compose.waitForIdle()
        assertTrue("cut $cut times, whole $whole times, the room kept $kept times", cut > 30 && whole > 0 && kept * 3 < cut)
        assertEquals(emptyList<String>(), problems)
    }
}
