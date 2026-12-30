package app.core.screens

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import app.core.feature.season.SeasonHead
import app.core.ui.season.LocalSeason
import app.core.ui.season.Season
import app.core.ui.season.SeasonLights
import app.core.ui.season.SeasonMotif
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** Pictures of the year's festivals at the head of Home, for somebody to look at (`SCREENS_DIR`); without it nothing runs. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fa-w411dp-h1160dp-xhdpi")
class SeasonTourTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val dir = System.getenv("SCREENS_DIR")

    @Before
    fun onlyWhenAsked() = assumeTrue(dir != null)

    private fun season(motif: SeasonMotif, first: Long, second: Long, greeting: String, line: String) =
        Season(motif.wire, motif = motif, lights = SeasonLights(Color(first), Color(second)), greeting = greeting, line = line)

    private val year = listOf(
        season(SeasonMotif.Sparks, 0xFFF2622E, 0xFFB01E5B, "زردی من از تو، سرخی تو از من", "امشب گرم‌ترین بهونه‌ست برای یه سلام."),
        season(SeasonMotif.Petals, 0xFF2FA36B, 0xFF1C8FA8, "نوروزت مبارک", "سال نو، آدمای نو. شاید یکیشون همون باشه."),
        season(SeasonMotif.Leaves, 0xFFE08A1E, 0xFFB23A48, "جشن مهر و دوستی مبارک", "روز خوبیه برای یه سلام مهربون."),
        season(SeasonMotif.Stars, 0xFFB3123F, 0xFF4B1D7A, "یلدات مبارک", "بلندترین شب سال، برای یه گفتگوی بلند."),
        season(SeasonMotif.Hearts, 0xFFE0457B, 0xFF7B3FE4, "سپندارمذگان مبارک", "روز مهر و زمین؛ بهونه‌ی خوبی برای یه حرف قشنگ."),
    )

    @Test
    fun yearLight() = year(Templates.White, "year-light")

    @Test
    fun yearDark() = year(Templates.Neon, "year-dark")

    private fun year(template: AppTemplate, name: String) {
        rule.mainClock.autoAdvance = false
        rule.setContent {
            AppTheme(template = template) {
                Column(Modifier.fillMaxSize().background(template.colors.bg).padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    year.forEach { season -> CompositionLocalProvider(LocalSeason provides season) { SeasonHead(season) } }
                }
            }
        }
        rule.mainClock.advanceTimeBy(9_000)
        File(dir!!).run {
            mkdirs()
            File(this, "$name.png").outputStream().use { rule.onRoot().captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
}
