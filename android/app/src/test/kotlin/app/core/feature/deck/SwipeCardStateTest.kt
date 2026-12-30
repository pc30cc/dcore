package app.core.feature.deck

import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.Velocity
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.SwipeAction
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The card in the hand, without the screen around it. */
@RunWith(AndroidJUnit4::class)
class SwipeCardStateTest {

    @get:Rule val compose = createComposeRule()

    private lateinit var frames: CoroutineScope

    @Before
    fun aClock() = compose.setContent { frames = rememberCoroutineScope() }

    private fun card() = SwipeCardState().apply { size = IntSize(WIDTH, HEIGHT) }

    private fun moves(motion: suspend () -> Unit) {
        compose.runOnIdle { frames.launch { motion() } }
        compose.waitForIdle()
    }

    @Test
    fun eachActionTakesItsOwnWayOutOfSight() {
        for (action in listOf(SwipeAction.Like, SwipeAction.Pass, SwipeAction.Superlike)) {
            val card = card()
            moves { card.flyOut(action, Velocity.Zero, reduced = false) }
            val gone = when (action) {
                SwipeAction.Like -> card.offset.x > WIDTH
                SwipeAction.Pass -> card.offset.x < -WIDTH
                else -> card.offset.y < -HEIGHT
            }
            assertTrue("$action: ${card.offset}", gone)
        }
    }

    @Test
    fun withLessMotionItFadesWhereItIs() {
        val card = card()
        moves { card.flyOut(SwipeAction.Like, Velocity.Zero, reduced = true) }
        assertEquals(Offset.Zero, card.offset)
        assertEquals(0f, card.shown, 0f)
    }

    @Test
    fun caughtInTheAirItKeepsTurningAroundTheSamePoint() {
        val card = card()
        card.take(Offset(100f, 200f))
        val held = card.grip
        card.drag(Offset(60f, 0f))
        card.take(Offset(300f, 700f))
        assertEquals(held, card.grip)
        moves { card.settle() }
        assertEquals(Offset.Zero, card.offset)
        card.take(Offset(300f, 700f))
        assertTrue("at rest it is held where it is touched", card.grip != held)
    }

    /** The star of a super like stands clear of the header by this: it goes with the hand, then with the card. */
    @Test
    fun theHandsPullStaysWithTheCardThatIsThrownAndIsNoneForOneThatComesBack() {
        val card = card()
        card.take(Offset(200f, 400f))
        card.drag(Offset(0f, -300f))
        assertEquals(-300f, card.pulled, 0f)
        moves { card.flyOut(SwipeAction.Superlike, Velocity.Zero, reduced = false) }
        assertEquals("on its way out", -300f, card.pulled, 0f)
        moves { card.enter(reduced = false) }
        assertEquals("back by itself", 0f, card.pulled, 0f)
        card.take(Offset(200f, 400f))
        card.drag(Offset(0f, -120f))
        assertEquals("in the hand again", -120f, card.pulled, 0f)
        moves { card.settle() }
        assertEquals("and in its place", 0f, card.pulled, 0f)
    }

    private companion object {
        const val WIDTH = 400
        const val HEIGHT = 800
    }
}
