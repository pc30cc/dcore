package app.core.feature.verify

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.feature.card.ScreenTestData
import app.core.feature.card.cardDescription
import app.core.feature.chat.ChatClockText
import app.core.feature.chat.ConversationLine
import app.core.feature.explore.ExploreFilter
import app.core.feature.explore.ListFilters
import app.core.feature.likes.TileName
import app.core.feature.settings.PersonCard
import app.core.model.Conversation
import app.core.model.ConversationPeer
import app.core.model.OwnProfile
import app.core.ui.components.ConversationRow
import app.core.ui.components.LocalVerifiedBadges
import app.core.ui.components.NameLine
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant
import java.time.LocalDate
import java.util.Locale

/**
 * The one rule of the badge, for every line that has room for one: while
 * the face check is off a verified person's line is, to the pixel, that of
 * somebody without it. Nothing keeps the badge's place, nothing says it, and
 * nobody can be filtered by it.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp")
class VerifiedBadgesTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val today = LocalDate.of(2027, 1, 5)
    private val clock = ChatClockText(Locale.US)
    private val number = { n: Int -> n.toString() }

    /** Each line that wears a badge, for somebody who has it or not. */
    private val lines: Map<String, @Composable (Boolean) -> Unit> = mapOf(
        "the name on a photo" to { verified -> NameLine("Negar", "27", verified = verified, online = true) },
        "a long name on a photo" to { verified -> NameLine("Negar Mohammadzadeh Khorasani", "27", verified = verified) },
        "the name on the page" to { verified -> NameLine("Negar", "27", verified = verified, onPhoto = false) },
        "a tile" to { verified -> TileName("Negar", 27, number, verified = verified, online = true) },
        "a chat" to { verified ->
            val talk = Conversation("1", ConversationPeer("bnegar2kq7xm4", "Negar", verified = verified, online = true), createdAt = Instant.parse("2027-01-04T10:00:00Z"))
            ConversationLine(talk, me = "me00000000000", own = null, typing = false, draft = null, clock = clock, today = today, onClick = {}, onMenu = {})
        },
        "a row" to { verified -> ConversationRow("Negar", "See you", "12:30", {}, verified = verified) },
        "one's own row in the settings" to { verified -> PersonCard(OwnProfile(id = "me00000000000", name = "Arash", age = 25, verified = verified), "+98 912 345 6789", "Plus", paid = true, onOpen = {}) },
    )

    private var line by mutableStateOf(lines.keys.first())
    private var verified by mutableStateOf(true)
    private var on by mutableStateOf(true)

    private fun show() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalVerifiedBadges provides on) {
                    key(line, verified) {
                        Box(Modifier.fillMaxWidth().background(AppTheme.template.colors.bg).testTag(LINE)) { lines.getValue(line)(verified) }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    /** The line of the one and of the other, each drawn at the same place: a pixel lower the edges of round things are not the same any more. */
    private fun picture(of: Boolean): Bitmap {
        verified = of
        compose.waitForIdle()
        return compose.onNodeWithTag(LINE).captureToImage().asAndroidBitmap()
    }

    /** Where the two people's lines differ, in pixels; null where they are the same. */
    private fun difference(): String? {
        val (one, other) = picture(true) to picture(false)
        if (one.width != other.width || one.height != other.height) return "${one.width} x ${one.height} and ${other.width} x ${other.height}"
        val at = (0 until one.height).flatMap { y -> (0 until one.width).filter { x -> one.getPixel(x, y) != other.getPixel(x, y) }.map { it to y } }
        if (at.isEmpty()) return null
        return "${at.size} pixels in x ${at.minOf { it.first }}..${at.maxOf { it.first }}, y ${at.minOf { it.second }}..${at.maxOf { it.second }}"
    }

    /** Everything a screen reader is told in a verified person's line. */
    private fun said(): String {
        fun all(node: SemanticsNode): List<String> =
            node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() + node.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } + node.children.flatMap(::all)
        verified = true
        compose.waitForIdle()
        return all(compose.onNodeWithTag(LINE, useUnmergedTree = true).fetchSemanticsNode()).joinToString(" ")
    }

    @Test
    fun whileItIsOffAVerifiedPersonsLineIsAnybodys() {
        show()
        val words = compose.activity.getString(R.string.ui_verified)
        for (name in lines.keys) {
            line = name
            on = true
            compose.waitForIdle()
            assertNotNull("$name wears the badge", difference())
            assertTrue("$name says it", said().contains(words, ignoreCase = true))
            on = false
            compose.waitForIdle()
            assertNull("$name keeps no place for it", difference())
            assertFalse("$name says nothing of it", said().contains(words, ignoreCase = true))
        }
    }

    @Test
    fun aCardIsNotReadOutAsVerifiedWhileItIsOff() {
        lateinit var spoken: String
        compose.setContent { CompositionLocalProvider(LocalVerifiedBadges provides on) { spoken = cardDescription(ScreenTestData.negar, number) } }
        compose.waitForIdle()
        val words = compose.activity.getString(R.string.deck_verified)
        assertTrue(spoken, spoken.contains(words))
        on = false
        compose.waitForIdle()
        assertFalse(spoken, spoken.contains(words))
    }

    @Test
    fun theFilterIsThereOnlyWhileThereAreBadges() {
        var filter by mutableStateOf(ExploreFilter())
        on = false
        compose.setContent { AppTheme(template = Templates.White) { CompositionLocalProvider(LocalVerifiedBadges provides on) { Column { ListFilters(filter) { filter = it } } } } }
        compose.onNodeWithContentDescription("Filters").performClick()
        compose.onNodeWithText("Online now only").assertExists()
        compose.onNodeWithText("Verified only").assertDoesNotExist()
        // The server says so while the menu stands there.
        on = true
        compose.waitForIdle()
        compose.onNodeWithText("Verified only").assertExists().performClick()
        compose.waitForIdle()
        assertEquals(ExploreFilter(verified = true), filter)
    }

    private companion object {
        const val LINE = "line"
    }
}
