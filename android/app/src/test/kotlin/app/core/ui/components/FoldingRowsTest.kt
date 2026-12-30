package app.core.ui.components

import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The rows of a list that one leaves while it is read. */
@RunWith(AndroidJUnit4::class)
class FoldingRowsTest {

    @get:Rule val compose = createComposeRule()

    private var items by mutableStateOf(listOf("A", "B", "C"))

    private fun rows() = compose.setContent {
        AppTheme(template = Templates.White) {
            FoldingRows(items, id = { it }) { item, first, going -> Text(item + (if (first) " first" else "") + if (going) " going" else "") }
        }
    }

    private fun top(text: String) = compose.onNodeWithText(text).getUnclippedBoundsInRoot().top

    /** The list becomes [next] and a few frames go by, with its rows on their way: from here the clock stands still. */
    private fun onTheWayTo(next: List<String>) {
        compose.waitForIdle()
        compose.mainClock.autoAdvance = false
        items = next
        repeat(4) {
            // What changed is told to the composition first (the clock does not move), then a frame draws it.
            compose.waitForIdle()
            compose.mainClock.advanceTimeByFrame()
        }
    }

    private fun arrive() {
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
    }

    @Test
    fun theOneThatLeavesFoldsAwayWhereItStood() {
        rows()
        onTheWayTo(listOf("B", "C"))
        // Still there, over the one that is the first already.
        assertTrue(top("A first going") < top("B first"))
        arrive()
        compose.onAllNodesWithText("A", substring = true).assertCountEquals(0)
        assertTrue(top("B first") < top("C"))
    }

    @Test
    fun theLastOneFoldsAwayToo() {
        rows()
        items = emptyList()
        compose.waitForIdle()
        for (item in listOf("A", "B", "C")) compose.onAllNodesWithText(item, substring = true).assertCountEquals(0)
    }

    @Test
    fun oneThatComesStandsInItsPlace() {
        items = listOf("A", "C")
        rows()
        items = listOf("A", "B", "C")
        compose.waitForIdle()
        assertEquals(listOf("A first", "B", "C"), listOf("B", "C", "A first").sortedBy { top(it) })
    }

    @Test
    fun oneThatComesBackWhileItGoesStays() {
        rows()
        onTheWayTo(listOf("A", "C"))
        compose.onNodeWithText("B going").assertExists()
        onTheWayTo(listOf("A", "B", "C"))
        arrive()
        assertTrue(top("A first") < top("B") && top("B") < top("C"))
    }
}
