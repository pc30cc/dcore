package app.core.feature.auth

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.R
import app.core.i18n.AppLanguage
import app.core.model.OtpChannel
import app.core.net.Backend
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Touch
import kotlin.math.absoluteValue
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.LocalDate
import java.time.ZoneId

/** The code page while a code is checked, refused or could not be checked: what moves, what is felt and what it offers. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp-mdpi")
class CodePageTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val felt = mutableListOf<HapticFeedbackType>()
    private val hand = object : HapticFeedback {
        override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) {
            felt += hapticFeedbackType
        }
    }

    private var asked = 0
    private val steps = object : OtpSteps by NoOtpSteps {
        override fun retryVerify() {
            asked++
        }
    }

    /** Sent twelve seconds ago, six digits typed. */
    private val typed = OtpState(
        country = PhoneNumbers.country("IR")!!,
        phoneInput = "9123456789",
        challenge = ActiveChallenge("c", "+989123456789", 6, OtpChannel.Sms, sentAtMillis = 0, expiresAtMillis = 300_000, resendAtMillis = 60_000),
        code = "482710",
        nowMillis = 12_000,
    )
    private val checked = typed.copy(verifying = true, lastVerified = "482710")
    private val refused = checked.copy(verifying = false, code = "", codeError = CodeError.Wrong(4))
    private val offline = checked.copy(verifying = false, lastVerified = null, codeError = CodeError.Offline)

    private var otp by mutableStateOf(typed)

    @Before
    fun sample() {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
    }

    @After
    fun real() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    private fun page(still: Boolean = false) {
        compose.mainClock.autoAdvance = false
        val graph = ApplicationProvider.getApplicationContext<CoreApp>().graph
        compose.setContent {
            CompositionLocalProvider(LocalAppGraph provides graph) {
                AppTheme {
                    CompositionLocalProvider(LocalHapticFeedback provides hand, LocalReducedMotion provides still) {
                        CodePage(otp, steps, AppLanguage.FA, success = false, hero = false, onHelp = {})
                    }
                }
            }
        }
        compose.mainClock.advanceTimeBy(1_000)
    }

    private fun words(id: Int): String = compose.activity.getString(id)

    /** Where the last line under the cells, «مشکل در ورود؟», stands. */
    private fun help(): Float = compose.onNodeWithText(words(R.string.auth_trouble)).fetchSemanticsNode().boundsInRoot.top

    /** Where the first cell begins. */
    private fun cells(): Int {
        val px = compose.onRoot().captureToImage().toPixelMap()
        val y = compose.onNode(hasSetTextAction()).fetchSemanticsNode().boundsInRoot.center.y.toInt()
        return (0 until px.width).first { px[it, y] != px[0, y] }
    }

    /** [what] at each of the next [frames]. */
    private fun <T> frames(frames: Int, what: () -> T): List<T> = (1..frames).map {
        compose.mainClock.advanceTimeByFrame()
        what()
    }

    // MARK: - What stands under the cells

    @Test
    fun whileACodeIsCheckedNothingUnderTheCellsMoves() {
        page()
        val before = help()
        otp = checked
        assertEquals(List(30) { before }, frames(30, ::help))
    }

    @Test
    @Config(fontScale = 1.5f)
    fun norAtALargeTextSize() = whileACodeIsCheckedNothingUnderTheCellsMoves()

    @Test
    fun whatWentWrongMakesItsRoomSmoothly() {
        page()
        var last = help()
        val before = last
        otp = refused
        for (now in frames(40, ::help)) {
            assertTrue("a jump from $last to $now", now - last in 0f..12f)
            last = now
        }
        assertTrue("it has made room: from $before to $last", last > before + 20f)
        // And it closes as smoothly once they type again.
        otp = refused.copy(code = "4", codeError = null)
        for (now in frames(40, ::help)) {
            assertTrue("a jump from $last to $now", last - now in 0f..12f)
            last = now
        }
        assertEquals(before, last)
    }

    @Test
    fun withLessMotionTheRoomIsThereAtOnce() {
        page(still = true)
        val before = help()
        otp = refused
        val after = frames(20, ::help).drop(2).distinct()
        assertEquals("it moved on the way: $after", 1, after.size)
        assertTrue(after.single() > before + 20f)
    }

    // MARK: - A wait of hours

    @Test
    fun whenTheDaysCodesAreUsedUpTheHourIsSaidAndNothingCountsDown() {
        page()
        val noon = LocalDate.of(2026, 11, 6).atTime(12, 0).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
        val here = typed.challenge!!.copy(sentAtMillis = noon - 70_000, expiresAtMillis = noon + 230_000, resendAtMillis = noon - 10_000)
        otp = typed.copy(code = "", challenge = here, sendError = SendError.RateLimited(noon + 20 * 3_600_000L), nowMillis = noon)
        compose.mainClock.advanceTimeBy(1_000)
        compose.onNodeWithText("فعلاً نمی‌تونیم کد تازه بفرستیم. فردا ساعت ۸:۰۰ دوباره امتحان کن.").assertExists()
        compose.onNodeWithText(words(R.string.auth_resend_in).substringBefore('%'), substring = true).assertDoesNotExist()
        compose.onNodeWithText(words(R.string.auth_new_code)).assertDoesNotExist()
        // The code that is on its way still has its cells.
        compose.onNode(hasSetTextAction()).assertIsEnabled()
        // The last ten minutes are a countdown again.
        otp = otp.copy(sendError = SendError.RateLimited(noon + 90_000))
        compose.mainClock.advanceTimeBy(1_000)
        compose.onNodeWithText("ارسال دوباره تا ۱:۳۰").assertExists()
    }

    // MARK: - No network is no refusal

    @Test
    fun aCodeThatCouldNotBeCheckedStandsStillAndIsTriedAgain() {
        page()
        val before = cells()
        otp = offline
        assertEquals("no network is no refusal", List(20) { before }, frames(20, ::cells))
        assertEquals(emptyList<HapticFeedbackType>(), felt)
        compose.onNodeWithText(words(R.string.error_offline)).assertExists()
        compose.onNodeWithText(words(R.string.action_try_again)).performClick()
        assertEquals(1, asked)
        // The same code, refused by the server: now they shake.
        otp = refused
        assertTrue("the cells stood still", frames(20, ::cells).any { (it - before).absoluteValue >= 4 })
        assertEquals(listOf(Touch.Refuse.type), felt)
    }
}
