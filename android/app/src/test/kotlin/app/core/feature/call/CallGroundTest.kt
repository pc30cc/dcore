package app.core.feature.call

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PixelMap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.Templates
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A call's white words and icons on the light of anybody's photo. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w320dp-h640dp")
class CallGroundTest {

    @get:Rule val compose = createComposeRule()

    private var ground by mutableStateOf<@Composable () -> Unit>({})

    /** From a photo that is all white, the brightest there is, to one that is all black, and nothing known of any. */
    private val photos = mapOf("white" to "00TSUA", "black" to "000000", "a portrait" to "LEHV6nWB2yk8pyo0adR*.7kCMdnj", "nobody's" to null)

    @Test
    fun whiteWordsReadOverEveryPhotosLight() {
        compose.setContent { ground() }
        for (template in listOf(Templates.WHITE, Templates.NEON)) for (blur in listOf(true, false)) for ((whose, hash) in photos) {
            ground = {
                AppTheme(template = Templates.of(template)) { CompositionLocalProvider(LocalBlur provides blur) { CallGround(null, hash) } }
            }
            compose.waitForIdle()
            val image = compose.onRoot().captureToImage().toPixelMap()
            val where = "$template, blur $blur, $whose photo"
            // From the name down stand small words; at the top only icons, on a clear disc that lights the ground a little more.
            val words = image.leastContrast(from = 0.42f, to = 1f)
            assertTrue("words over $where: $words", words >= 4.5f)
            val icons = image.leastContrast(from = 0f, to = 0.16f, over = Color.White.copy(alpha = ControlLayout.QUIET))
            assertTrue("icons over $where: $icons", icons >= 3f)
        }
    }

    /** How far white stands out from the brightest place between [from] and [to] of the height, with [over] laid on it. */
    private fun PixelMap.leastContrast(from: Float, to: Float, over: Color = Color.Transparent): Float {
        var brightest = 0f
        for (y in (height * from).toInt() until (height * to).toInt() step 2) for (x in 0 until width step 2) {
            brightest = maxOf(brightest, over.compositeOver(this[x, y]).luminance())
        }
        return 1.05f / (brightest + 0.05f)
    }
}
