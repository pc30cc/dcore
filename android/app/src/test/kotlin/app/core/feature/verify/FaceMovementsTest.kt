package app.core.feature.verify

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.VerificationPrompt
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The drawing that makes the movement beside its words is seen with half an
 * eye, so it must point the right way: the camera's picture is a mirror, and
 * the person's own right is the right of the screen, whichever way the
 * page's language reads.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp-xhdpi")
class FaceMovementsTest {

    @get:Rule val compose = createComposeRule()

    private var prompt by mutableStateOf(VerificationPrompt.Unknown)
    private var direction by mutableStateOf(LayoutDirection.Rtl)

    /** How much is drawn beside the head, on its left and on its right, while the movement is held. */
    private fun beside(): Pair<Int, Int> {
        compose.mainClock.advanceTimeBy(HELD_MS)
        compose.waitForIdle()
        val drawn = compose.onNodeWithTag("face").captureToImage().toPixelMap()
        fun lit(columns: IntRange) = columns.sumOf { x -> (0 until drawn.height).count { y -> drawn[x, y].luminance() > 0.5f } }
        val side = drawn.width / 5
        return lit(0 until side) to lit(drawn.width - side until drawn.width)
    }

    @Test
    fun theArrowPointsToThePersonsOwnSideOfTheMirror() {
        compose.mainClock.autoAdvance = false
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalLayoutDirection provides direction) {
                    key(prompt, direction) { Box(Modifier.testTag("face").background(Color.Black)) { MovingFace(prompt, 96.dp) } }
                }
            }
        }
        for (way in LayoutDirection.entries) {
            direction = way
            prompt = VerificationPrompt.TurnRight
            val right = beside()
            assertEquals("$way: nothing on the other side", 0, right.first)
            assertTrue("$way: the arrow is on the right", right.second > 0)
            prompt = VerificationPrompt.TurnLeft
            val left = beside()
            assertTrue("$way: the arrow is on the left", left.first > 0)
            assertEquals("$way: nothing on the other side", 0, left.second)
            prompt = VerificationPrompt.Smile
            assertEquals("$way: a smile points nowhere", 0 to 0, beside())
        }
    }

    private companion object {
        /** Into a movement, where the head stands still at the end of its turn. */
        const val HELD_MS = 1_200L
    }
}
