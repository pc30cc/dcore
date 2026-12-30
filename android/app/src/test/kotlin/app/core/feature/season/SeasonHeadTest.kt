package app.core.feature.season

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import app.core.ui.components.Celebration
import app.core.ui.components.CelebrationKind
import app.core.ui.season.LocalSeason
import app.core.ui.season.Season
import app.core.ui.season.SeasonDrift
import app.core.ui.season.SeasonMotif
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fa-w411dp-h891dp-xhdpi")
class SeasonHeadTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val nowruz = Season("nowruz", motif = SeasonMotif.Petals, name = "نوروز", greeting = "نوروزت مبارک", line = "سال نو، آدمای نو.")

    @Test
    fun `a festival greets with its words, a quiet day leaves Home as it is`() {
        rule.mainClock.autoAdvance = false
        rule.setContent {
            AppTheme(template = Templates.White) {
                SeasonHead(nowruz)
                SeasonHead(Season("quiet", calm = true, name = "روز سوگواری"))
            }
        }
        rule.onNodeWithText("نوروزت مبارک").assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
        rule.onNodeWithText("سال نو، آدمای نو.").assertExists()
        rule.onAllNodesWithText("روز سوگواری").assertCountEquals(0)
    }

    /** What [Celebration] and [SeasonDrift] leave on a black box half a second in. */
    private fun colorsOf(season: Season?, motif: SeasonMotif?): Int {
        rule.mainClock.autoAdvance = false
        rule.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalSeason provides season) {
                    Box(Modifier.size(200.dp).testTag("box").background(Color.Black)) {
                        if (motif == null) Celebration(CelebrationKind.Fall, Modifier.fillMaxSize()) else SeasonDrift(motif, Modifier.fillMaxSize())
                    }
                }
            }
        }
        rule.mainClock.advanceTimeBy(900)
        return rule.onNodeWithTag("box").captureToImage().asAndroidBitmap().colors()
    }

    private fun Bitmap.colors(): Int {
        val pixels = IntArray(width * height)
        getPixels(pixels, 0, width, 0, 0, width, height)
        return pixels.toSet().size
    }

    @Test
    fun `hearts fall for a festival`() = assertNotEquals(1, colorsOf(nowruz, null))

    @Test
    fun `nothing falls on a quiet day`() = assertEquals(1, colorsOf(nowruz.copy(calm = true), null))

    @Test
    fun `sparks fly`() = assertNotEquals(1, colorsOf(null, SeasonMotif.Sparks))

    @Test
    fun `stars shine`() = assertNotEquals(1, colorsOf(null, SeasonMotif.Stars))

    @Test
    fun `nothing drifts without a motif`() = assertEquals(1, colorsOf(null, SeasonMotif.None))
}
