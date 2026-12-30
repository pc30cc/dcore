package app.core.feature.card

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.controls.AppControls
import app.core.controls.ControlsHere
import app.core.controls.LocalControls
import app.core.model.Controls
import app.core.model.ProfileCard
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The line under a name on a photo: what the panel has on it, in its order, on as few lines as it needs. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class QuietLineTest {

    @get:Rule val compose = createComposeRule()

    private var opened by mutableIntStateOf(0)
    private var said = Controls.Own
    private var room = 371.dp
    private var card = ScreenTestData.negar

    private fun show(order: List<NamePart> = NamePart.entries, off: List<NamePart> = emptyList(), room: Dp = 371.dp, card: ProfileCard = ScreenTestData.negar) {
        fun names(parts: List<NamePart>) = JsonArray(parts.map { JsonPrimitive(it.wire) })
        said = Controls(JsonObject(mapOf(AppControls.CardLine.id to JsonObject(mapOf("order" to names(order), "off" to names(off))))))
        this.room = room
        this.card = card
        if (opened++ == 0) {
            compose.setContent {
                key(opened) {
                    AppTheme(template = Templates.White) {
                        CompositionLocalProvider(LocalControls provides ControlsHere(said)) {
                            Box(Modifier.width(this@QuietLineTest.room)) { QuietLine(this@QuietLineTest.card, Int::toString) }
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun at(text: String) = compose.onNodeWithText(text).assertIsDisplayed().getBoundsInRoot()
    private fun gone(text: String) = compose.onNodeWithText(text).assertDoesNotExist()

    @Test
    fun thePartsStandInThePanelsOrder() {
        show()
        assertTrue(at(ONLINE).right < at(JOB).left && at(JOB).right < at(PLACE).left)
        show(order = listOf(NamePart.Place, NamePart.Online, NamePart.Job))
        assertTrue(at(PLACE).right < at(ONLINE).left && at(ONLINE).right < at(JOB).left)
        assertEquals("on one line", at(PLACE).top, at(JOB).top)
    }

    @Test
    fun whatThePanelLeavesOutIsGoneAndNoDotStaysForIt() {
        show()
        val whole = at(PLACE).right
        show(off = listOf(NamePart.Job))
        gone(JOB)
        assertTrue("the line closes up", at(PLACE).right < whole)
        show(off = listOf(NamePart.Online, NamePart.Place))
        gone(ONLINE)
        gone(PLACE)
        // Alone, it starts where the line does.
        assertEquals(0f, at(JOB).left.value, 0.5f)
    }

    @Test
    fun whatIsNotKnownOfThePersonIsPassedOver() {
        show(order = listOf(NamePart.Job, NamePart.Online, NamePart.Place), card = ScreenTestData.negar.copy(job = " ", activeRecently = false))
        gone(ONLINE)
        assertEquals(0f, at(PLACE).left.value, 0.5f)
    }

    @Test
    fun whatHasNoRoomBesideAShortJobGoesToTheNextLine() {
        show(room = 200.dp)
        assertEquals(at(ONLINE).top.value, at(JOB).top.value, 4f)
        assertTrue("the city is under them", at(PLACE).top >= at(JOB).bottom - 1.dp)
        assertEquals(0f, at(PLACE).left.value, 0.5f)
    }

    @Test
    fun eachPartGoesOnTheLineBeforeItWhereItFits() {
        assertEquals(listOf(listOf(0, 1, 2)), nameLines(listOf(60, 72, 100), room = 260, between = 14))
        assertEquals(listOf(listOf(0, 1), listOf(2)), nameLines(listOf(60, 72, 100), room = 259, between = 14))
        assertEquals(listOf(listOf(0), listOf(1), listOf(2)), nameLines(listOf(200, 72, 180), room = 210, between = 14))
        // A single part wider than the line keeps its own.
        assertEquals(listOf(listOf(0)), nameLines(listOf(400), room = 210, between = 14))
        assertEquals(emptyList<List<Int>>(), nameLines(emptyList(), room = 210, between = 14))
    }

    private companion object {
        const val ONLINE = "Online"
        const val JOB = "\u2068Architect\u2069"
        const val PLACE = "\u2068Tehran\u2069, 4 km"
    }
}
