package app.core.ui.components

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.requestFocus
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.abs

/**
 * The edges of what scrolls, read back from the pixels (2 px a dp): black
 * rows on white go pale where more of them lies beyond the edge, and only
 * there; what has the focus is scrolled clear of them, by as much as there is
 * to scroll and no more, and over the keyboard when that takes its room.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class SoftEdgesTest {

    @get:Rule val compose = createComposeRule()

    private val scroll = ScrollState(0)

    private fun show(height: Dp) {
        compose.setContent {
            Box(Modifier.testTag("list").size(100.dp).background(Color.White).softEdges(scroll, Color.White).verticalScroll(scroll)) {
                Box(Modifier.size(100.dp, height).background(Color.Black))
            }
        }
        compose.waitForIdle()
    }

    private fun scrollBy(pixels: Float) {
        compose.runOnUiThread { scroll.dispatchRawDelta(pixels) }
        compose.waitForIdle()
    }

    /** How pale the list is at its first, its middle and its last pixel: 0 as it is, 1 gone. */
    private fun paleness(): List<Float> {
        val px = compose.onNodeWithTag("list").captureToImage().toPixelMap()
        return listOf(0, px.height / 2, px.height - 1).map { px[px.width / 2, it].red }
    }

    @Test
    fun aListThatGoesOnPalesAtItsEndUntilItIsReached() {
        show(300.dp)
        var (top, middle, bottom) = paleness()
        assertEquals("nothing is over it yet", 0f, top, 0.02f)
        assertEquals("the middle is as it is", 0f, middle, 0.02f)
        assertTrue("more is under it: $bottom", bottom > 0.9f)

        scrollBy(200f)
        paleness().let { (over, between, under) -> top = over; middle = between; bottom = under }
        assertTrue("some went over it: $top", top > 0.9f)
        assertEquals("the middle is still as it is", 0f, middle, 0.02f)
        assertTrue("some is still under it: $bottom", bottom > 0.9f)

        scrollBy(1_000f)
        assertEquals("that was the end of it", 0f, paleness().last(), 0.02f)
    }

    @Test
    fun aListThatFitsIsLeftAsItIs() {
        show(100.dp)
        assertEquals(listOf(0f, 0f, 0f), paleness())
    }

    @Test
    fun whatIsWrittenInStopsShortOfTheSoftEdges() {
        val field = FocusRequester()
        compose.setContent {
            SoftScroll(Color.White, Modifier.size(200.dp)) {
                Spacer(Modifier.height(400.dp))
                Box(Modifier.testTag("field").focusRequester(field).focusable().size(100.dp, 40.dp))
                Spacer(Modifier.height(400.dp))
            }
        }
        compose.runOnIdle { field.requestFocus() }
        compose.waitForIdle()
        val seen = compose.onNodeWithTag("field").getUnclippedBoundsInRoot()
        assertEquals("above the soft edge at the bottom", 176f, seen.bottom.value, 1f)
    }

    @Test
    fun writingAtTheTopNeverPullsAtTheSheetAround() {
        val left = mutableListOf<Float>()
        val sheet = object : NestedScrollConnection {
            override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                left += available.y
                return available
            }
        }
        compose.setContent {
            var text by remember { mutableStateOf("") }
            Box(Modifier.nestedScroll(sheet)) {
                SoftScroll(Color.White, Modifier.size(200.dp)) {
                    BasicTextField(text, { text = it }, Modifier.testTag("field").size(200.dp, 80.dp))
                    Spacer(Modifier.height(400.dp))
                }
            }
        }
        compose.onNodeWithTag("field").performTextInput("the first line")
        compose.waitForIdle()
        assertEquals("nothing is left for the sheet", 0f, left.sumOf { abs(it).toDouble() }.toFloat(), 0f)
        assertEquals(0f, compose.onNodeWithTag("field").getUnclippedBoundsInRoot().top.value, 0f)
    }

    @Test
    fun aFieldLowInTheSheetComesUpWithTheKeyboard() {
        var height by mutableStateOf(200.dp)
        compose.setContent {
            SoftScroll(Color.White, Modifier.size(200.dp, height)) {
                Spacer(Modifier.height(110.dp))
                BasicTextField("", {}, Modifier.testTag("field").size(200.dp, 80.dp))
                Spacer(Modifier.height(400.dp))
            }
        }
        compose.onNodeWithTag("field").requestFocus()
        compose.waitForIdle()
        height = 120.dp
        compose.waitForIdle()
        val seen = compose.onNodeWithTag("field").getUnclippedBoundsInRoot()
        assertTrue("whole over the keyboard: $seen", seen.top.value >= 0f && seen.bottom.value <= 120.5f)
    }
}
