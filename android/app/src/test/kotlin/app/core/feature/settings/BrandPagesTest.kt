package app.core.feature.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** The brand's own pages at the foot of Settings: only those the panel names, each a button that opens its own address. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "fa-w411dp-h891dp")
class BrandPagesTest {

    @get:Rule val compose = createComposeRule()

    private var pages by mutableStateOf(emptyMap<BrandPage, String>())
    private val opened = mutableListOf<String>()
    private val buttons = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button) and hasClickAction()

    private fun show() {
        compose.setContent { AppTheme(template = Templates.White) { BrandPages(pages, onOpen = { opened += it }) } }
        compose.waitForIdle()
    }

    private fun button(name: String) = compose.onNode(buttons and hasText(name))

    @Test
    fun nothingIsSaidOfThemUntilThereIsOne() {
        show()
        compose.onNodeWithText("ما رو دنبال کن").assertDoesNotExist()
        compose.onAllNodes(buttons).assertCountEquals(0)
        pages = mapOf(BrandPage.Bale to "https://ble.ir/app")
        compose.waitForIdle()
        compose.onNodeWithText("ما رو دنبال کن").assertExists()
        compose.onAllNodes(buttons).assertCountEquals(1)
    }

    @Test
    fun eachOpensItsOwnAddress() {
        pages = mapOf(BrandPage.Telegram to "https://t.me/app", BrandPage.Website to "https://app.example")
        show()
        for ((name, address) in listOf("سایت ما" to "https://app.example", "تلگرام" to "https://t.me/app")) {
            button(name).assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp).performClick()
            assertEquals(address, opened.last())
        }
        assertEquals(2, opened.size)
    }

    @Test
    fun theyStandInTheAppsOwnOrderFourInALine() {
        // Given the other way round: the order is the app's.
        pages = BrandPage.entries.reversed().associateWith { "https://app.example/${it.wire}" }
        show()
        val places = listOf("اینستاگرام", "تلگرام", "بله", "ایتا", "روبیکا", "ایکس", "آپارات", "سایت ما").map { button(it).getBoundsInRoot() }
        compose.onAllNodes(buttons).assertCountEquals(8)
        val (first, second) = places.take(4) to places.drop(4)
        for (line in listOf(first, second)) {
            assertEquals("one line", 1, line.map { it.top }.distinct().size)
            assertTrue("from right to left", line.zipWithNext().all { (a, b) -> b.right <= a.left })
        }
        assertTrue("the second line under the first", second.first().top >= first.first().bottom)
        // In the middle of the page.
        val width = compose.onRoot().getBoundsInRoot().right
        assertEquals(((width - first.first().right) - first.last().left).value, 0f, 1.5f)
    }
}
