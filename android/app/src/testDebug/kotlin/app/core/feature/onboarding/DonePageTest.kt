package app.core.feature.onboarding

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Templates
import app.core.ui.theme.Touch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Sign-up's last page: the person's own card, one button, and a success that is felt and celebrated once. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp-mdpi")
class DonePageTest {

    @get:Rule val compose = createComposeRule()
    @get:Rule val folder = TemporaryFolder()

    private lateinit var stage: SignUpStage
    private var left = 0
    private val felt = mutableListOf<HapticFeedbackType>()
    private val hand = object : HapticFeedback {
        override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) {
            felt += hapticFeedbackType
        }
    }

    @Before
    fun setUp() {
        stage = SignUpStage(folder.newFolder())
    }

    @Composable
    private fun Page(still: Boolean = false) {
        AppTheme(template = Templates.White) {
            CompositionLocalProvider(LocalHapticFeedback provides hand, LocalReducedMotion provides still) {
                DoneStep(stage.done(), stage.model, onLeave = { left++ })
            }
        }
    }

    /** The page as it stands. */
    private fun picture() = compose.onRoot().captureToImage().asAndroidBitmap()

    @Test
    fun theirOwnCardTheirNameAndOneWayOn() {
        compose.setContent { Page() }
        compose.waitForIdle()
        compose.onNodeWithTag(OWN_CARD_TAG).assertIsDisplayed()
        compose.onNodeWithText("آماده‌ای، آرش!").assertIsDisplayed()
        compose.onNode(hasText("آرش", substring = true) and hasText("، ۲۸", substring = true)).assertIsDisplayed()
        compose.onAllNodes(hasClickAction()).assertCountEquals(1)
        compose.onNode(hasClickAction() and hasText("بریم") and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button)).assertIsDisplayed().performClick()
        assertEquals(1, left)
    }

    @Test
    fun itIsFeltWhenTheCardHasLandedOnceAndNotAgainWhenThePageIsMadeAnew() {
        val again = StateRestorationTester(compose)
        compose.mainClock.autoAdvance = false
        again.setContent { Page() }
        compose.mainClock.advanceTimeBy(200)
        assertEquals("the card is still on its way", emptyList<HapticFeedbackType>(), felt)
        compose.mainClock.advanceTimeBy(1_000)
        assertEquals(listOf(Touch.Success.type), felt)
        // Turned: the finished page at once, without paper, and not felt a second time.
        compose.mainClock.advanceTimeBy(8_000)
        val finished = picture()
        again.emulateSavedInstanceStateRestore()
        compose.mainClock.advanceTimeBy(48)
        assertTrue("it is the finished page", picture().sameAs(finished))
        compose.mainClock.advanceTimeBy(1_000)
        assertTrue("and stays it", picture().sameAs(finished))
        assertEquals(listOf(Touch.Success.type), felt)
    }

    @Test
    fun paperFallsOnceTheCardHasLandedAndThenThePageIsStill() {
        compose.mainClock.autoAdvance = false
        compose.setContent { Page() }
        compose.mainClock.advanceTimeBy(1_600)
        val falling = picture()
        compose.mainClock.advanceTimeBy(8_000)
        val after = picture()
        assertTrue("there was paper in the air", !falling.sameAs(after))
        compose.mainClock.advanceTimeBy(4_000)
        assertTrue("a second fall", picture().sameAs(after))
    }

    @Test
    fun withLessMotionThePageIsThereAtOnceAndFeltOnce() {
        compose.mainClock.autoAdvance = false
        compose.setContent { Page(still = true) }
        compose.mainClock.advanceTimeBy(48)
        val first = picture()
        assertEquals(listOf(Touch.Success.type), felt)
        compose.mainClock.advanceTimeBy(3_000)
        assertTrue("something moved", picture().sameAs(first))
        assertEquals(listOf(Touch.Success.type), felt)
        assertNotEquals(0, compose.onNodeWithTag(OWN_CARD_TAG).fetchSemanticsNode().size.height)
    }
}
