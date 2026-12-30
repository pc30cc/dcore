package app.core.feature.deck

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.ScreenTestData
import app.core.media.LocalRemoteImages
import app.core.sync.DeckState
import app.core.sync.DeckStatus
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Contrast
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.lang.reflect.Proxy
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * What lies on the photo, measured on what is really drawn. On one that is
 * white all over, the brightest there is, small words hold 4.5:1 and the
 * large name and the icons 3:1, in both templates, on phones that blur and
 * on those that do not. The glass takes the light of the photo that is there
 * now, and the header hides nothing of what the drag says.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class OnThePhotoTest {

    @get:Rule val compose = createComposeRule()

    private var template by mutableStateOf<AppTemplate>(Templates.White)
    private var blur by mutableStateOf(true)
    private val tooFaint = mutableListOf<String>()

    private val top = SemanticsMatcher("the top card") { it.config.contains(SemanticsProperties.StateDescription) && it.config.contains(SemanticsActions.CustomActions) }

    /** The deck with her on top, each of her photos of one tone: [tones] in turn. */
    private fun show(vararg tones: String) {
        val her = ScreenTestData.negar.let { her -> her.copy(photos = her.photos.mapIndexed { i, photo -> photo.copy(blurhash = tones[i % tones.size]) }) }
        val state = DeckUiState(deck = DeckState(cards = listOf(her), status = DeckStatus.Ready))
        compose.setContent {
            key(template, blur) {
                AppTheme(template = template) {
                    CompositionLocalProvider(LocalRemoteImages provides false, LocalBlur provides blur) {
                        DeckScreen(state, ScreenTestData.catalog, 300, idle)
                    }
                }
            }
        }
    }

    @Test
    fun whatLiesOnTheBrightestPhotoIsStillRead() {
        show(WHITE)
        for (look in listOf(Templates.White, Templates.Neon)) for (blurs in listOf(true, false)) {
            template = look
            blur = blurs
            compose.waitForIdle()
            val loud = look.colors.onPhoto
            val quiet = look.colors.onPhoto2
            val first = compose.onRoot().captureToImage()
            word(first, "Explore", loud)
            word(first, "\u2068Negar\u2069, ", loud, Contrast.AA_LARGE)
            word(first, "Online", loud)
            word(first, "\u2068Architect\u2069", quiet)
            word(first, "\u2068Tehran\u2069, 4 km", quiet)
            word(first, "Something serious", loud)
            word(first, "168 cm", loud)
            icon(first, "Filters", loud)
            icon(first, "Pass", loud)
            // The photos after it say something in sentences.
            nextPhoto()
            word(compose.onRoot().captureToImage(), "Mountains and bitter coffee.", loud)
            nextPhoto()
            val answer = compose.onRoot().captureToImage()
            word(answer, "The best trip I took…", quiet)
            word(answer, "A trip north with no plan", loud)
        }
        assertTrue(tooFaint.joinToString("\n"), tooFaint.isEmpty())
    }

    /** The header lies over the photos and is not drawn again by the deck when they turn: its glass has to see that by itself. */
    @Test
    fun theGlassTakesTheLightOfThePhotoThatIsThere() {
        show(WHITE, BLACK)
        fun behindTheSwitch() = Contrast.luminance(ground(compose.onRoot().captureToImage(), place("Explore")))
        val light = behindTheSwitch()
        nextPhoto()
        val dark = behindTheSwitch()
        nextPhoto()
        assertTrue("over black $dark, over white $light", dark < light / 4)
        assertEquals("and back", light, behindTheSwitch(), 0.01)
    }

    /** The header is glass, so what goes behind it is only a blur: the star of a card pulled far up is seen whole, under it. */
    @Test
    fun theStarStaysUnderTheHeaderHoweverFarTheCardIsPulledUp() {
        show(WHITE)
        /** The rows the star takes on the screen while the card is held [far] (of its height) up. */
        fun star(far: Float): IntRange {
            compose.onNode(top).performTouchInput {
                down(Offset(centerX, height * 0.5f))
                repeat(8) { moveBy(Offset(0f, -height * far / 8)) }
            }
            compose.waitForIdle()
            val rows = rowsOf(compose.onRoot().captureToImage(), STAR)
            compose.onNode(top).performTouchInput { cancel() }
            compose.waitForIdle()
            assertTrue("pulled up $far: no star", rows != null)
            return rows!!
        }
        val header = compose.onNode(hasContentDescription("Filters")).fetchSemanticsNode().boundsInRoot
        val near = star(0.24f)
        val far = star(0.7f)
        assertTrue("it goes up with the card: $near, then $far", far.first < near.first)
        assertTrue("$far, under ${header.bottom}", far.first >= header.bottom)
        assertTrue("all of it: $far, as $near", far.last - far.first >= near.last - near.first)
    }

    /** The rows of [image] from the first to the last that has [color] in it, null when none has. */
    private fun rowsOf(image: ImageBitmap, color: Color): IntRange? {
        val pixels = image.toPixelMap()
        fun near(a: Float, b: Float) = abs(a - b) < 0.02f
        val rows = (0 until pixels.height).filter { y ->
            (0 until pixels.width).any { x -> pixels[x, y].let { near(it.red, color.red) && near(it.green, color.green) && near(it.blue, color.blue) } }
        }
        return if (rows.isEmpty()) null else rows.first()..rows.last()
    }

    private fun nextPhoto() {
        compose.onNode(top).fetchSemanticsNode().config[SemanticsActions.CustomActions].single { it.label == "Next photo" }.action()
        compose.waitForIdle()
    }

    private fun word(image: ImageBitmap, text: String, color: Color, least: Double = Contrast.AA) =
        measure(image, text, place(text), color, least)

    private fun place(text: String): Rect = compose.onNode(hasText(text), useUnmergedTree = true).fetchSemanticsNode().boundsInRoot

    /** The middle of a button: its icon and the glass around that. */
    private fun icon(image: ImageBitmap, label: String, color: Color) {
        val button = compose.onNode(hasContentDescription(label)).fetchSemanticsNode().boundsInRoot
        measure(image, label, Rect(button.center, button.minDimension * 0.27f), color, Contrast.AA_LARGE)
    }

    /** What is drawn over [place] covers less than half of it: its middle tone is the ground. */
    private fun ground(image: ImageBitmap, place: Rect): Color {
        val pixels = image.toPixelMap()
        val tones = buildList {
            for (y in place.top.roundToInt() until place.bottom.roundToInt()) for (x in place.left.roundToInt() until place.right.roundToInt()) add(pixels[x, y])
        }
        return tones.sortedBy(Contrast::luminance)[tones.size / 2]
    }

    private fun measure(image: ImageBitmap, name: String, place: Rect, color: Color, least: Double) {
        val ground = ground(image, place)
        val ratio = Contrast.ratio(color.compositeOver(ground), ground)
        if (ratio < least) tooFaint += "$name, ${template.id}, ${if (blur) "blurred" else "not blurred"}: %.2f of %.1f".format(ratio, least)
    }

    private companion object {
        /** Photos of one tone, as their BlurHash draws them. */
        const val WHITE = "00TSUA"
        const val BLACK = "000000"

        val STAR = Color(0xFFFFD166)

        /** Nothing is tapped here. */
        val idle: DeckActions = Proxy.newProxyInstance(DeckActions::class.java.classLoader, arrayOf(DeckActions::class.java)) { proxy, method, args ->
            when (method.name) {
                "hashCode" -> System.identityHashCode(proxy)
                "equals" -> proxy === args?.get(0)
                "toString" -> "idle"
                else -> null
            }
        } as DeckActions
    }
}
