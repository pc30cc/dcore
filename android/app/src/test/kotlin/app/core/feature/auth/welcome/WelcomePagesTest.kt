package app.core.feature.auth.welcome

import android.graphics.Bitmap
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The welcome's first-run pages: their order, how they are turned, and a heart that beats once on each. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp-mdpi")
class WelcomePagesTest {

    @get:Rule val compose = createComposeRule()

    private var pages by mutableStateOf(IntroPage.entries.toList())

    private fun show(still: Boolean = false) = compose.setContent {
        AppTheme(template = Templates.White) {
            CompositionLocalProvider(LocalReducedMotion provides still) {
                WelcomeScreen(WelcomeSources(), onSignUp = {}, onSignIn = {}, enabled = true, intro = true, pages = pages) {}
            }
        }
    }

    /** The page in view: the only one a screen reader finds. */
    private fun page() = compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading)).assertIsDisplayed()

    private fun turns(): List<CustomAccessibilityAction> = page().fetchSemanticsNode().config.getOrNull(SemanticsActions.CustomActions).orEmpty()

    private fun turn(label: String) {
        compose.runOnUiThread { turns().single { it.label == label }.action() }
        compose.waitForIdle()
    }

    private fun picture(): Bitmap = compose.onRoot().captureToImage().asAndroidBitmap()

    private fun Bitmap.count(where: Rect = Rect(0f, 0f, width.toFloat(), height.toFloat()), what: (r: Int, g: Int, b: Int) -> Boolean): Int {
        var found = 0
        for (y in where.top.toInt() until where.bottom.toInt()) for (x in where.left.toInt() until where.right.toInt()) {
            val c = getPixel(x, y)
            if (what(c shr 16 and 0xFF, c shr 8 and 0xFF, c and 0xFF)) found++
        }
        return found
    }

    @Test
    fun thePagesComeInTheOrderTheyAreGiven() {
        pages = listOf(IntroPage.Safe, IntroPage.Near, IntroPage.Intentions)
        show()
        page().assert(SAFE)
        assertEquals("the first has none before it", listOf(NEXT), turns().map { it.label })
        turn(NEXT)
        page().assert(NEAR)
        assertEquals(listOf(NEXT, PREVIOUS), turns().map { it.label })
        turn(NEXT)
        page().assert(INTENTIONS)
        assertEquals("the last has none after it", listOf(PREVIOUS), turns().map { it.label })
        turn(PREVIOUS)
        page().assert(NEAR)
    }

    @Test
    fun aNewOrderLeavesThePageInViewInView() {
        show()
        turn(NEXT)
        page().assert(INTENTIONS)
        pages = listOf(IntroPage.Intentions, IntroPage.Near)
        compose.waitForIdle()
        page().assert(INTENTIONS)
        assertEquals(listOf(NEXT), turns().map { it.label })
    }

    @Test
    fun onePageAloneHasNeitherDotsNorAnythingToTurnTo() {
        show()
        assertTrue("three have dots", accentUnderTheWords() > 0)
        pages = listOf(IntroPage.Intentions)
        compose.waitForIdle()
        page().assert(INTENTIONS)
        assertEquals(emptyList<String>(), turns().map { it.label })
        assertEquals(0, accentUnderTheWords())
    }

    /** What there is in the accent's own colour between the words and the first button. */
    private fun accentUnderTheWords(): Int {
        val words = page().fetchSemanticsNode().boundsInRoot
        val button = compose.onNodeWithText("ثبت‌نام").fetchSemanticsNode().boundsInRoot
        val accent = Templates.White.colors.primary.toArgb()
        val (ar, ag, ab) = Triple(accent shr 16 and 0xFF, accent shr 8 and 0xFF, accent and 0xFF)
        return picture().count(Rect(0f, words.bottom, words.right, button.top - 24f)) { r, g, b -> r == ar && g == ag && b == ab }
    }

    @Test
    fun aPagesHeartBeatsOnceAndThenNothingMoves() {
        compose.mainClock.autoAdvance = false
        show()
        // Everything but the badge after it has come in by now.
        compose.mainClock.advanceTimeBy(1_050)
        val sizes = (1..60).map {
            compose.mainClock.advanceTimeBy(16)
            picture().count { r, g, b -> r > 170 && g < 110 && b in 70..200 }
        }
        val rest = sizes.last()
        val peaks = (1 until sizes.lastIndex).filter { sizes[it] > rest * 1.06 && sizes[it] >= sizes[it - 1] && sizes[it] > sizes[it + 1] }
        assertEquals("one beat is a large and a small swell: $sizes", 2, peaks.size)
        assertTrue("the second is the smaller one: $sizes", sizes[peaks[0]] > sizes[peaks[1]])
        // What breathes for ever stands in a test: only a second beat could change the page.
        val after = picture()
        repeat(20) {
            compose.mainClock.advanceTimeBy(160)
            assertTrue("it moved again", picture().sameAs(after))
        }
    }

    @Test
    fun withLessMotionThePageIsThereAtOnceAndStands() {
        compose.mainClock.autoAdvance = false
        show(still = true)
        compose.mainClock.advanceTimeBy(48)
        val first = picture()
        compose.mainClock.advanceTimeBy(3_000)
        assertTrue(picture().sameAs(first))
    }

    @Test
    fun aPageThatIsTurnedToHasItsPeopleOnItBeforeTheFingerLetsGo() {
        compose.mainClock.autoAdvance = false
        show()
        compose.mainClock.advanceTimeBy(3_000)
        // Right to left: the next page comes in from the left with a finger that goes to the right.
        compose.onRoot().performTouchInput {
            down(Offset(width * 0.2f, height * 0.3f))
            repeat(10) { moveBy(Offset(width * 0.065f, 0f)) }
        }
        compose.mainClock.advanceTimeBy(64)
        val half = Rect(0f, 100f, 180f, 420f)
        val dark = picture().count(half) { r, g, b -> r + g + b < 260 }
        assertTrue("only light there: $dark", dark > 1_500)
        compose.onRoot().performTouchInput { up() }
        compose.mainClock.advanceTimeBy(1_500)
        page().assert(INTENTIONS)
    }

    private companion object {
        val NEAR = hasText("همین دور و برن", substring = true)
        val INTENTIONS = hasText("از اول معلومه کی دنبال چیه")
        val SAFE = hasText("با خیال راحت حرف بزن")
        const val NEXT = "صفحه‌ی بعد"
        const val PREVIOUS = "صفحه‌ی قبل"
    }
}
