package app.core.feature.onboarding

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlin.math.abs
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The photograph behind the top of a page of sign-in and sign-up. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w360dp-h740dp-mdpi")
class SignUpPhotographTest {

    @get:Rule val compose = createComposeRule()

    @Test
    fun itMeltsIntoThePageWithoutALineWhereverTheWordsTakeIt() {
        val page = Templates.White.colors.bg
        val room = PhotoRoom(ScrollState(0))
        compose.setContent {
            AppTheme(template = Templates.White) {
                Box(Modifier.fillMaxSize().background(page)) { StepPhoto(R.drawable.signup_rules, room, aside = { 0f }) }
            }
        }
        val (most, end) = with(compose.density) { SignUpLook.photoRoom.roundToPx() to SignUpLook.photoHeight.roundToPx() }
        // Words that need one pixel more, and one more.
        for (lead in most downTo most - 4) {
            compose.runOnIdle { room.lead = lead }
            val px = compose.onRoot().captureToImage().toPixelMap()
            for (y in end * 9 / 10..end + 4) {
                for (x in 0 until px.width step 12) assertTrue("a line across the page at $y, $lead px left free: ${px[x, y]}", abs(px[x, y].green - page.green) < 0.01f)
            }
        }
    }

    /** The same on a phone whose pixels no dp falls on. */
    @Test
    @Config(qualifiers = "w411dp-h891dp-420dpi")
    fun norOnAPhoneOfAnOddDensity() = itMeltsIntoThePageWithoutALineWhereverTheWordsTakeIt()
}
