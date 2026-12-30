package app.core.feature.card

import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.media.LocalRemoteImages
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The ways out of someone's page besides its close: pulled down from its
 * top, far enough or fast enough, and Back's gesture. Each draws the page
 * along with the finger and lets it go back when it was not meant.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class ProfileDoorTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private var closed = 0

    private val page get() = compose.onNode(hasScrollAction())
    private val back get() = compose.activity.onBackPressedDispatcher

    private fun show(source: DetailsSource = DetailsSource.Match) {
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    ProfileDetails(
                        ScreenTestData.negar,
                        ScreenTestData.catalog,
                        source,
                        onDismiss = { closed++ },
                        onPass = {},
                        onLike = {},
                        onSuperlike = if (source == DetailsSource.Deck) ({ }) else null,
                        onLikeItem = {},
                    )
                }
            }
        }
        compose.waitForIdle()
        assertEquals("in its place", WHOLE, bounds())
    }

    private fun bounds(): DpRect = page.getBoundsInRoot()

    /** A finger down on the photo that goes [by] down in [millis], and stays. */
    private fun pull(by: Dp, millis: Long) {
        page.performTouchInput {
            down(Offset(centerX, height * 0.4f))
            val steps = (millis / 16).toInt()
            repeat(steps) { moveBy(Offset(0f, by.toPx() / steps), delayMillis = 16) }
        }
        compose.waitForIdle()
    }

    private fun letGo() {
        page.performTouchInput { up() }
        compose.waitForIdle()
    }

    @Test
    fun aShortPullDrawsItAlongAndLetsItGoBack() {
        show()
        pull(90.dp, millis = 640)
        val drawn = bounds()
        assertTrue("a little smaller: $drawn", drawn.width < WHOLE.width && drawn.height < WHOLE.height)
        assertTrue("under the finger: $drawn", drawn.top > 20.dp)
        letGo()
        assertEquals("closed", 0, closed)
        assertEquals("back in its place", WHOLE, bounds())
    }

    @Test
    fun aLongPullClosesIt() {
        show()
        pull(170.dp, millis = 960)
        letGo()
        assertEquals("closed", 1, closed)
    }

    @Test
    fun aQuickFlickClosesItToo() {
        show()
        pull(100.dp, millis = 64)
        letGo()
        assertEquals("closed", 1, closed)
    }

    /** What was pulled is given back before the page scrolls. */
    @Test
    fun aFingerThatThinksBetterOfItPutsItBack() {
        show()
        pull(100.dp, millis = 640)
        page.performTouchInput { repeat(20) { moveBy(Offset(0f, -5.dp.toPx()), delayMillis = 16) } }
        letGo()
        assertEquals("closed", 0, closed)
        assertEquals("back in its place", WHOLE, bounds())
    }

    @Test
    fun backDrawsItAlongAndClosesIt() {
        show()
        swipeBack(to = 0.8f)
        val drawn = bounds()
        assertTrue("a little smaller: $drawn", drawn.width < WHOLE.width)
        compose.runOnUiThread { back.dispatchOnBackCancelled() }
        compose.waitForIdle()
        assertEquals("closed", 0, closed)
        assertEquals("back in its place", WHOLE, bounds())
        swipeBack(to = 0.8f)
        compose.runOnUiThread { back.onBackPressed() }
        compose.waitForIdle()
        assertEquals("closed", 1, closed)
    }

    private fun swipeBack(to: Float) {
        compose.runOnUiThread { back.dispatchOnBackStarted(BackEventCompat(0f, 400f, 0f, BackEventCompat.EDGE_LEFT)) }
        compose.runOnUiThread { back.dispatchOnBackProgressed(BackEventCompat(60f, 400f, to, BackEventCompat.EDGE_LEFT)) }
        compose.waitForIdle()
    }

    /** Asked twice, by the close and by Back, it says so once. */
    @Test
    fun itLeavesOnce() {
        show(DetailsSource.Deck)
        compose.mainClock.autoAdvance = false
        compose.onNode(hasContentDescription("Close")).performClick()
        compose.mainClock.advanceTimeBy(32)
        compose.runOnUiThread { if (back.hasEnabledCallbacks()) back.onBackPressed() }
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        assertEquals("closed", 1, closed)
    }

    private companion object {
        val WHOLE = DpRect(0.dp, 0.dp, 411.dp, 891.dp)
    }
}
