package app.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PixelMap
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.abs

/**
 * The photograph behind an empty page, read back from the pixels: it melts
 * into the page without a line, whatever fraction of a pixel the phone's
 * sizes come to; what stands over it has the page's colour behind it and the
 * face under it, on a small phone too; the words follow when more comes to
 * stand over it; and one that leaves dissolves where it lay.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-440dpi")
class PagePhotoTest {

    @get:Rule val compose = createComposeRule()

    private val page = Templates.Neon.colors.bg

    /** How far the page is from its own colour, 0 to 1, at each row of the column [x] of its width across. */
    private fun PixelMap.rows(x: Float): List<Float> = List(height) { y -> far(this[(width * x).toInt(), y]) }

    private fun far(color: Color): Float = maxOf(abs(color.red - page.red), abs(color.green - page.green), abs(color.blue - page.blue))

    private fun picture(): PixelMap = compose.onNodeWithTag("page").captureToImage().toPixelMap()

    private fun top(text: String) = compose.onNode(hasText(text)).fetchSemanticsNode().boundsInRoot.top

    private fun bottomOf(tag: String) = compose.onNodeWithTag(tag).fetchSemanticsNode().boundsInRoot.bottom

    private fun height() = compose.onRoot().fetchSemanticsNode().size.height.toFloat()

    /** An empty page in the dark, where a photograph is brighter than the page, under a row [over] high (none at 0), until it is [left]. */
    private fun show(over: () -> Dp, left: () -> Boolean = { false }) {
        compose.setContent {
            AppTheme(template = Templates.Neon) {
                PagePhotoBox(Modifier.fillMaxSize().testTag("page")) {
                    if (!left()) {
                        Column(Modifier.fillMaxSize()) {
                            if (over() > 0.dp) {
                                // As narrow as a card, so the page shows beside it.
                                Box(Modifier.fillMaxWidth().height(over()).testTag("over").overPagePhoto()) {
                                    Box(Modifier.width(40.dp).height(over()).background(Color.Magenta))
                                }
                            }
                            Box(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
                                EmptyState(title = "Nobody here", body = "Look again later.", photo = R.drawable.empty_explore)
                            }
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    @Test
    fun itMeltsIntoThePageWithoutALine() {
        // Nothing on the page says where words begin, so they would begin at 57 % of it: another part of a pixel at each height.
        var height by mutableStateOf(0.dp)
        compose.setContent {
            AppTheme(template = Templates.Neon) {
                PagePhotoBox(Modifier.fillMaxWidth().height(height).testTag("page")) { PagePhoto(R.drawable.empty_calm) }
            }
        }
        for (px in 1600..1604) {
            height = with(compose.density) { px.toDp() }
            compose.waitForIdle()
            val rows = picture().rows(x = 0.9f)
            val last = rows.indexOfLast { it > 0f }
            assertTrue("the photograph ends a little under the middle", last / rows.size.toFloat() in 0.5f..0.58f)
            // Over its end it only gets darker: a row brighter than the one before it is a line across the page.
            for (y in last - 40..last) assertTrue("a line at row $y of ${rows.size}", rows[y] <= rows[y - 1] + 0.012f)
        }
    }

    @Test
    fun underWhatStandsOverItTheFaceIsFree() {
        show({ 210.dp })
        val rows = picture().rows(x = 0.45f)
        val over = bottomOf("over").toInt()
        assertTrue("the page's colour is behind the title", rows.take(over / 2).all { it == 0f })
        assertTrue("the photograph is there right under it", rows[over + 40] > 0.2f)
        val words = top("Nobody here")
        assertTrue("room for a face between the two", words - over > height() * 0.3f)
        assertTrue("and the words are still on the page", words < height() * 0.7f)
    }

    @Test
    @Config(qualifiers = "fa-w320dp-h640dp-xhdpi")
    fun onASmallPhoneTheWordsMakeRoomForIt() {
        show({ 210.dp })
        val over = bottomOf("over")
        val words = top("Nobody here")
        assertTrue("the words begin lower than without it", words > height() * 0.6f)
        // The eyes, a third of the photograph down, are clear of both.
        val rows = picture().rows(x = 0.45f)
        val eyes = (over + (words - over) * 0.4f).toInt()
        assertTrue("the photograph is clear at the eyes", rows.subList(eyes - 20, eyes + 20).max() > 0.2f)
    }

    @Test
    fun theWordsFindTheirPlaceAgainWhenMoreStandsOverIt() {
        var over by mutableStateOf(0.dp)
        show({ over })
        val before = top("Nobody here")
        assertEquals(0.57f, before / height(), 0.01f)
        over = 300.dp
        compose.waitForIdle()
        val after = top("Nobody here")
        assertTrue("lower, under the face", after > before)
        over = 0.dp
        compose.waitForIdle()
        assertEquals(before, top("Nobody here"), 1f)
    }

    /** On a short page the words under what leads them begin high; the photograph has ended there, and where they begin low it ends where it always does. */
    @Test
    @Config(qualifiers = "fa-w320dp-h640dp-xhdpi")
    fun itEndsOverWordsThatBeginHigh() {
        var rest by mutableStateOf(360.dp)
        compose.setContent {
            AppTheme(template = Templates.Neon) {
                PagePhotoBox(Modifier.fillMaxSize().testTag("page")) {
                    PagePhoto(R.drawable.empty_calm)
                    Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.Bottom, horizontalAlignment = Alignment.CenterHorizontally) {
                        PagePhotoWords()
                        Text("Nobody here", modifier = Modifier.height(rest))
                    }
                }
            }
        }
        compose.waitForIdle()
        val high = top("Nobody here")
        assertTrue("the words begin in the upper half", high < height() / 2f)
        // Beside the words, which stand in the middle.
        var last = picture().rows(x = 0.06f).indexOfLast { it > 0f }
        assertTrue("the photograph ends over the words", last < high)
        assertTrue("and not long before them", last > high * 0.7f)

        rest = 120.dp
        compose.waitForIdle()
        last = picture().rows(x = 0.06f).indexOfLast { it > 0f }
        assertTrue("no further down than on any page", last / height() in 0.5f..0.58f)
    }

    @Test
    fun oneThatLeavesDissolvesWhereItLay() {
        var left by mutableStateOf(false)
        show({ 210.dp }, { left })
        val over = bottomOf("over").toInt()
        val still = picture().rows(x = 0.45f)
        compose.mainClock.autoAdvance = false
        left = true
        repeat(6) {
            // What changed is told to the composition first (the clock does not move), then a frame draws it.
            compose.waitForIdle()
            compose.mainClock.advanceTimeByFrame()
        }
        val going = picture().rows(x = 0.45f)
        assertTrue("it is on its way out", going[over + 200] in 0.01f..still[over + 200] * 0.98f)
        assertTrue("nothing of it over where it began", going.take(over / 2).all { it == 0f })
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        assertTrue("and then it is gone", picture().rows(x = 0.45f).all { it == 0f })
    }
}
