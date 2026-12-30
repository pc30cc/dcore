package app.core.feature.auth

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.i18n.AppLanguage
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Templates
import app.core.ui.theme.Touch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import kotlin.math.absoluteValue

/** How the code page answers: a code that runs in, one that is refused, one that is right. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-mdpi")
class CodePageLifeTest {

    @get:Rule val compose = createComposeRule()

    private val felt = mutableListOf<HapticFeedbackType>()
    private val hand = object : HapticFeedback {
        override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) {
            felt += hapticFeedbackType
        }
    }

    private var code by mutableStateOf("")
    private var isError by mutableStateOf(false)
    private var isRight by mutableStateOf(false)
    private var held by mutableStateOf(false)
    private var errorKey by mutableStateOf<Any?>(null)
    private val typed = mutableListOf<String>()

    @androidx.compose.runtime.Composable
    private fun Field(template: AppTemplate = Templates.White, still: Boolean = false) {
        AppTheme(template = template) {
            CompositionLocalProvider(LocalHapticFeedback provides hand, LocalReducedMotion provides still) {
                Box(Modifier.width(360.dp).background(AppTheme.template.colors.bg).testTag("cells")) {
                    OtpCodeField(
                        code = code,
                        length = 6,
                        onCodeChange = {
                            code = it
                            typed += it
                        },
                        language = AppLanguage.EN,
                        label = "code",
                        held = held,
                        isError = isError,
                        isRight = isRight,
                        errorKey = errorKey,
                    )
                }
            }
        }
    }

    // MARK: - Refused

    @Test
    fun aRefusedCodeIsFeltOnceAndNotAgainWhenThePageIsMadeAnew() {
        val again = StateRestorationTester(compose)
        again.setContent { Field() }
        compose.waitForIdle()
        assertEquals(emptyList<HapticFeedbackType>(), felt)
        isError = true
        errorKey = "482710"
        compose.waitForIdle()
        assertEquals(listOf(Touch.Refuse.type), felt)
        // Turned, or the font made larger: the refusal is still in sight and is not felt a second time.
        again.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        assertEquals(listOf(Touch.Refuse.type), felt)
        // The next one is.
        errorKey = "482711"
        compose.waitForIdle()
        assertEquals(listOf(Touch.Refuse.type, Touch.Refuse.type), felt)
    }

    @Test
    fun onlyARefusedCodeShakesTheCells() {
        compose.mainClock.autoAdvance = false
        code = "482710"
        compose.setContent { Field() }
        compose.mainClock.advanceTimeBy(600)
        val before = left()
        // No network is no refusal: the page says so in words, and nothing moves.
        compose.mainClock.advanceTimeBy(60)
        assertEquals(before, left())
        isError = true
        errorKey = "482710"
        val places = (1..14).map {
            compose.mainClock.advanceTimeBy(16)
            left()
        }
        assertTrue("the cells stood still: $places", places.any { (it - before).absoluteValue >= 4 })
        compose.mainClock.advanceTimeBy(600)
        assertEquals("they come to rest where they were", before, left())
    }

    @Test
    fun withLessMotionARefusedCodeStandsStillAndIsStillFelt() {
        compose.mainClock.autoAdvance = false
        code = "482710"
        compose.setContent { Field(still = true) }
        compose.mainClock.advanceTimeBy(600)
        val before = left()
        isError = true
        errorKey = "482710"
        repeat(10) {
            compose.mainClock.advanceTimeBy(16)
            assertEquals(before, left())
        }
        assertEquals(listOf(Touch.Refuse.type), felt)
    }

    /** Where the first cell begins. */
    private fun left(): Int {
        val px = compose.onNodeWithTag("cells").captureToImage().toPixelMap()
        val page = px[0, px.height / 2]
        return (0 until px.width).first { px[it, px.height / 2] != page }
    }

    // MARK: - While it is checked

    @Test
    fun whileACodeIsCheckedTheFieldKeepsItsKeyboardAndTakesNothing() {
        code = "482710"
        compose.setContent { Field() }
        compose.waitForIdle()
        held = true
        compose.waitForIdle()
        compose.onNodeWithContentDescription("code").assertIsFocused().performTextInput("9")
        compose.waitForIdle()
        assertEquals(emptyList<String>(), typed)
        // Refused: typed again at once, without a tap.
        held = false
        code = ""
        compose.waitForIdle()
        compose.onNodeWithContentDescription("code").assertIsFocused().performTextInput("9")
        assertEquals(listOf("9"), typed)
    }

    // MARK: - A code that comes whole

    @Test
    fun aCodeThatComesWholeRunsInDigitByDigit() {
        compose.mainClock.autoAdvance = false
        compose.setContent { Field() }
        compose.mainClock.advanceTimeBy(600)
        code = "888888"
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(128)
        val early = (0 until 6).map(::ink)
        assertTrue("the first is there while the last is not: $early", early.first() > early.last() + 8)
        compose.mainClock.advanceTimeBy(900)
        val late = (0 until 6).map(::ink)
        assertTrue("all of them are there: $late", late.all { it >= early.first() / 2 && it > 20 })
    }

    @Test
    fun aCodeThatIsThereAlreadyDoesNotRunInAgain() {
        compose.mainClock.autoAdvance = false
        code = "888888"
        compose.setContent { Field() }
        compose.mainClock.advanceTimeByFrame()
        compose.mainClock.advanceTimeByFrame()
        assertTrue((0 until 6).all { ink(it) > 20 })
    }

    /** How many dark points the digit of cell [i] has. */
    private fun ink(i: Int): Int {
        val px = compose.onNodeWithTag("cells").captureToImage().toPixelMap()
        val (from, to) = cell(px.width, i)
        return (from + 6 until to - 6).sumOf { x -> (6 until px.height - 6).count { y -> px[x, y].brightness() < 0.45f } }
    }

    // MARK: - The right one

    @Test
    fun aRightCodeTurnsCellAfterCellFromGreenToViolet() {
        for (template in listOf(Templates.White, Templates.Neon)) turns(template)
    }

    private var shown by mutableStateOf<AppTemplate>(Templates.White)
    private var set = false

    private fun turns(template: AppTemplate) {
        compose.mainClock.autoAdvance = false
        code = "482710"
        isRight = false
        shown = template
        if (!set) compose.setContent { Field(shown) }
        set = true
        compose.mainClock.advanceTimeBy(900)
        val before = (0 until 6).map(::fill)
        isRight = true
        // The page hears of it before the first frame that counts.
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(128)
        val early = (0 until 6).map(::fill)
        assertNotEquals("the first turns at once", before.first(), early.first())
        assertEquals("the last waits for its turn", before.last(), early.last())
        // All of them have turned before the page goes on: 450 ms in the settings, 580 in sign-in.
        compose.mainClock.advanceTimeBy(330)
        val late = (0 until 6).map(::fill)
        assertTrue("${template.id}: ${late.first()} is a green", late.first().green > late.first().red && late.first().green > late.first().blue)
        assertTrue("${template.id}: ${late.last()} is a violet", late.last().blue > late.last().green && late.last().red > late.last().green)
        for ((a, b) in late.zipWithNext()) assertTrue("${template.id}: $a before $b", b.blue >= a.blue)
        // White digits on every one of them.
        for (colour in late) assertTrue("${template.id}: white on $colour", contrast(colour) >= 3f)
    }

    private fun contrast(ground: Color): Float {
        fun part(v: Float) = if (v <= 0.03928f) v / 12.92f else Math.pow((v + 0.055) / 1.055, 2.4).toFloat()
        val light = 0.2126f * part(ground.red) + 0.7152f * part(ground.green) + 0.0722f * part(ground.blue)
        return 1.05f / (light + 0.05f)
    }

    /** The colour of cell [i], beside its digit. */
    private fun fill(i: Int): Color {
        val px = compose.onNodeWithTag("cells").captureToImage().toPixelMap()
        val (from, _) = cell(px.width, i)
        return px[from + 8, px.height / 2]
    }

    /** Six cells and the gaps between them over the whole width. */
    private fun cell(width: Int, i: Int): Pair<Int, Int> {
        val one = minOf(50f, (width - 10f * 5) / 6)
        val start = (width - (one * 6 + 50f)) / 2
        val from = start + i * (one + 10f)
        return from.toInt() to (from + one).toInt()
    }

    private fun Color.brightness(): Float = 0.3f * red + 0.59f * green + 0.11f * blue
}
