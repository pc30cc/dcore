package app.core.feature.paywall

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.components.aurora
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** What is drawn over the paywall's title: one scene per reason to come, each only a picture. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w960dp-h900dp-xhdpi")
class HeroScenesTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun everySceneIsAPictureAndSaysNothingInWhite() = scenes(Templates.White)

    @Test fun everySceneIsAPictureAndSaysNothingInNeon() = scenes(Templates.Neon)

    /** The switch it follows can be tapped back before it has turned. */
    @Test
    fun aMedalAskedBackHalfwayStandsStraightAgain() {
        var look by mutableStateOf(OfferLook.Superlike)
        compose.setContent { AppTheme(template = Templates.White) { Box(Modifier.testTag("medal").padding(40.dp)) { TurningMedal(look.metal, look.icon, 72.dp) } } }
        val straight = medal()
        compose.mainClock.autoAdvance = false
        look = OfferLook.Boost
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(140)
        assertFalse("it is on its way", straight.contentEquals(medal()))
        look = OfferLook.Superlike
        compose.mainClock.autoAdvance = true
        assertArrayEquals(straight, medal())
    }

    private fun medal(): IntArray {
        compose.waitForIdle()
        val image = compose.onNodeWithTag("medal").captureToImage()
        return IntArray(image.width * image.height).also { image.readPixels(it) }
    }

    @OptIn(ExperimentalLayoutApi::class)
    private fun scenes(template: AppTemplate) {
        compose.setContent {
            AppTheme(template = template) {
                FlowRow(Modifier.background(AppTheme.template.colors.bg).padding(8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    PaywallEntry.entries.forEach { entry ->
                        Box(Modifier.size(230.dp, 160.dp).aurora(), contentAlignment = Alignment.Center) { HeroScene(entry, OfferLook.Crown) }
                    }
                    listOf(OfferLook.Spark, OfferLook.Crown, OfferLook.Gem, OfferLook.Star, OfferLook.Bolt, OfferLook.Superlike, OfferLook.Boost, OfferLook.Spotlight, OfferLook.Message).forEach { look ->
                        Box(Modifier.size(100.dp).aurora(), contentAlignment = Alignment.Center) { Medal(look.metal, look.icon, 72.dp) }
                    }
                }
            }
        }
        compose.waitForIdle()
        val speaks = SemanticsMatcher.keyIsDefined(SemanticsProperties.Text) or SemanticsMatcher.keyIsDefined(SemanticsProperties.ContentDescription)
        assertEquals("a scene is decoration", 0, compose.onAllNodes(speaks).fetchSemanticsNodes().size)
        OfferShots.take(compose, "scenes-${template.id}")
    }
}
