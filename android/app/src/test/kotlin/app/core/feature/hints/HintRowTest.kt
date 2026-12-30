package app.core.feature.hints

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import androidx.test.ext.junit.runners.AndroidJUnit4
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

/** The row the first words stand in: how much of a narrow page each may take. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w320dp-h640dp")
class HintRowTest {

    @get:Rule val compose = createComposeRule()

    private var type by mutableFloatStateOf(1f)
    private var long = ""

    /** A first word a little too long for one line beside the next one's edge, at any size of type, and a short one after it. */
    private fun show() {
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, type)) {
                AppTheme(template = Templates.of(Templates.WHITE)) {
                    long = rememberTextMeasurer().wordsOver(LocalDensity.current, AppTheme.template.type.labelSm)
                    Box { HintRow(listOf(long, SHORT), HintTones.onPage(Color.White, emptyList()), onChoose = {}) }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun TextMeasurer.wordsOver(density: Density, style: TextStyle): String =
        (1..99).map { List(it) { "a" }.joinToString(" ") }.first { with(density) { measure(it, style).size.width.toDp() } > ONE_LINE_BESIDE }

    private fun place(words: String): DpRect = compose.onNodeWithText(words).getBoundsInRoot()

    @Test
    fun `the edge of the next one stays in sight, and in large type the words have that room`() {
        show()
        val oneLine = place(SHORT).height
        assertTrue("two lines: ${place(long)}", place(long).width < BESIDE && place(long).height > 48.dp)
        assertEquals("each as tall as the tallest", place(long).height, oneLine)
        assertTrue("in sight: ${place(SHORT)}", place(SHORT).left < 320.dp - 28.dp)

        type = 1.5f
        compose.waitForIdle()
        assertTrue("one line: ${place(long)}", place(long).width > BESIDE && place(long).height < 60.dp)
        assertTrue("within the page: ${place(long)}", place(long).left >= 16.dp && place(long).right <= 304.dp)
    }

    /** What comes waits while the field holds one of the row's words, or a finger lies on it. What the panel takes away does not wait: it is gone from every page at once. */
    @Test
    fun `switched off, the question and the words go though the field holds one of them`() {
        var question by mutableStateOf<String?>("Where was the best tea of your life?")
        var hints by mutableStateOf(listOf("Mountains or sea?", SHORT))
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                HintRow(hints, HintTones.onPage(Color.White, emptyList()), onChoose = {}, chosen = SHORT, question = question, name = "Negar")
            }
        }
        compose.onNodeWithText("best tea", substring = true).assertExists()
        question = null
        compose.waitForIdle()
        compose.onNodeWithText("best tea", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Mountains or sea?").assertExists()
        compose.onNodeWithText(SHORT).assertExists()

        hints = emptyList()
        compose.waitForIdle()
        compose.onNodeWithText("Mountains or sea?").assertDoesNotExist()
        compose.onNodeWithText(SHORT).assertDoesNotExist()

        // On again: they come back, and what the field holds is among them.
        hints = listOf("Mountains or sea?", SHORT)
        compose.waitForIdle()
        compose.onNodeWithText(SHORT).assertExists()
    }

    /** A question that comes while the field holds one of the words leaves them alone until the field is empty again. */
    @Test
    fun `what comes waits for the field`() {
        var question by mutableStateOf<String?>(null)
        var chosen by mutableStateOf("Mountains or sea?")
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                HintRow(listOf("Mountains or sea?", SHORT), HintTones.onPage(Color.White, emptyList()), onChoose = {}, chosen = chosen, question = question, name = "Negar")
            }
        }
        question = "Where was the best tea of your life?"
        compose.waitForIdle()
        compose.onNodeWithText("best tea", substring = true).assertDoesNotExist()
        compose.onNodeWithText("Mountains or sea?").assertExists()
        chosen = ""
        compose.waitForIdle()
        compose.onNodeWithText("best tea", substring = true).assertExists()
        compose.onNodeWithText("Mountains or sea?").assertDoesNotExist()
        compose.onNodeWithText(SHORT).assertExists()
    }

    /**
     * Two questions of one size, so nothing moves and only the fade is seen:
     * from frame to frame the row goes from the one's picture to the other's.
     * The first gone for a frame before it fades, or back for one when the
     * second is there, would be a flash: a frame unlike both its neighbours.
     * And on the clear glass over the photos, where one card does not cover
     * the other, the first leaves sooner than the second comes, or two texts
     * would lie over each other.
     */
    @Test
    fun `what takes the first place comes without a flash`() {
        var question by mutableStateOf("Where was the best tea of your whole life, and with whom?")
        compose.mainClock.autoAdvance = false
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                Box(Modifier.testTag("page").size(320.dp, 120.dp).background(Color.Black)) {
                    HintRow(listOf("Mountains or sea?", SHORT), HintTones.onPhoto(), onChoose = {}, question = question, name = "Negar")
                }
            }
        }
        compose.mainClock.advanceTimeBy(1_000)
        val frames = mutableListOf(light())
        question = "Which film would you see again tonight, and in which room?"
        repeat(45) {
            compose.mainClock.advanceTimeByFrame()
            frames += light()
        }
        val all = frames.first().from(frames.last())
        assertTrue("another picture at the end: $all", all > 100f)
        val steps = frames.zipWithNext { one, next -> one.from(next) }
        assertTrue("many frames on the way: $steps", steps.count { it > all / 200 } > 8)
        val detours = frames.windowed(3) { (one, next, then) -> one.from(next) + next.from(then) - one.from(then) }
        assertTrue("a flash of $all: $detours", detours.all { it < all / 20 })

        // How much of the words only the one has is there in each frame, and of those only the other has.
        fun share(own: FloatArray, other: FloatArray): List<Float> {
            val words = own.indices.filter { own[it] - other[it] > 0.5f }
            assertTrue("words of its own: ${words.size}", words.size > 100)
            return frames.map { frame -> words.map { (frame[it] - other[it]) / (own[it] - other[it]) }.average().toFloat().coerceAtLeast(0f) }
        }
        val both = share(frames.first(), frames.last()).zip(share(frames.last(), frames.first())) { first, second -> first * second }
        assertTrue("one over the other: $both", both.max() < 0.12f)
    }

    /** One wider than the one it takes the place of, and as tall: the row keeps its height all the way, and what stands over it its place. */
    @Test
    @Config(qualifiers = "w411dp-h891dp")
    fun `what is as tall as the one before it makes nothing hop`() {
        val before = "We both love tea! Which?"
        val after = "Which film would you watch again?"
        var question by mutableStateOf<String?>(null)
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                HintRow(listOf(before, SHORT), HintTones.onPage(Color.White, emptyList()), onChoose = {}, question = question, name = "Negar")
            }
        }
        compose.waitForIdle()
        val rest = place(before)
        val tall = mutableListOf<Dp>()
        compose.mainClock.autoAdvance = false
        for (next in listOf(after, null)) {
            question = next
            repeat(45) {
                compose.mainClock.advanceTimeByFrame()
                tall += place(SHORT).height
            }
            if (next != null) compose.onNodeWithText(after, substring = true).getBoundsInRoot().let { assertTrue("wider: $it after $rest", it.width > rest.width + 40.dp) }
        }
        assertTrue("in some frame: $tall", tall.all { abs((it - rest.height).value) < 1f })
    }

    /** How bright each pixel of the page is. */
    private fun light(): FloatArray {
        val px = compose.onNodeWithTag("page").captureToImage().toPixelMap()
        return FloatArray(px.width * px.height) { px[it % px.width, it / px.width].run { (red + green + blue) / 3f } }
    }

    /** How far this picture is from [other], in whole pixels: what no eye sees (the glass rounded to the next shade) does not count. */
    private fun FloatArray.from(other: FloatArray): Float {
        var all = 0f
        for (at in indices) abs(this[at] - other[at]).let { if (it > 0.02f) all += it }
        return all
    }

    private companion object {
        const val SHORT = "Tea or coffee?"

        /** What the page leaves for a card with the next one's edge beside it, and for the words on that card. */
        val BESIDE = 260.dp
        val ONE_LINE_BESIDE = 230.dp
    }
}
