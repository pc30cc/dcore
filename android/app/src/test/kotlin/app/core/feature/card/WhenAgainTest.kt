package app.core.feature.card

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.i18n.brandString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/** When likes, super likes and first messages are there again is said the way a person says it. */
@RunWith(AndroidJUnit4::class)
class WhenAgainTest {

    @get:Rule val compose = createComposeRule()

    private val day = LocalDate.of(2026, 11, 7)
    private val zone = ZoneId.systemDefault()

    private fun said(vararg moments: Instant): List<String> {
        var words = emptyList<String>()
        compose.setContent { words = moments.map { brandString(R.string.deck_quota_resets, whenAgain(it)) + " " + brandString(R.string.request_quota_at, whenAgain(it)) } }
        compose.waitForIdle()
        return words
    }

    @Test
    @Config(qualifiers = "fa")
    fun theStartOfADayIsMidnightInPersian() {
        val (midnight, evening) = said(day.atStartOfDay(zone).toInstant(), day.atTime(18, 40).atZone(zone).toInstant())
        assertEquals("نیمه‌شب دوباره پر می‌شه. امروز دیگه نمی‌تونی پیام اول بفرستی. نیمه‌شب دوباره می‌شه.", midnight)
        assertEquals("ساعت ۱۸:۴۰ دوباره پر می‌شه. امروز دیگه نمی‌تونی پیام اول بفرستی. ساعت ۱۸:۴۰ دوباره می‌شه.", evening)
    }

    @Test
    fun onlyTheVeryMinuteADayBeginsIsMidnight() {
        val tehran = ZoneId.of("Asia/Tehran")
        assertTrue(startsADay(Instant.parse("2026-11-06T20:30:00Z"), tehran))
        assertTrue("seconds do not matter", startsADay(Instant.parse("2026-11-06T20:30:41Z"), tehran))
        assertFalse("midnight elsewhere", startsADay(Instant.parse("2026-11-07T00:00:00Z"), tehran))
        assertFalse(startsADay(Instant.parse("2026-11-06T20:31:00Z"), tehran))
        assertFalse("noon", startsADay(Instant.parse("2026-11-07T08:30:00Z"), tehran))
    }
}
