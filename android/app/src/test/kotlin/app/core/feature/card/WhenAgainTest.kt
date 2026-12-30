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

    /** A Friday, at noon. */
    private val friday = LocalDate.of(2026, 11, 6)
    private val zone = ZoneId.systemDefault()

    private fun at(days: Long, hour: Int, minute: Int = 0): Instant = friday.plusDays(days).atTime(hour, minute).atZone(zone).toInstant()

    private fun said(vararg moments: Instant): List<String> {
        var words = emptyList<String>()
        compose.setContent { words = moments.map { brandString(R.string.deck_quota_resets, whenAgain(it, at(0, 12))) } }
        compose.waitForIdle()
        return words
    }

    @Test
    @Config(qualifiers = "fa")
    fun anHourAloneIsOnlyForToday() {
        val (evening, midnight, morning, saturday, monday) = said(at(0, 18, 40), at(1, 0), at(1, 3, 30), at(8, 0), at(3, 3, 30))
        assertEquals("ساعت ۱۸:۴۰ دوباره پر می‌شه.", evening)
        assertEquals("نیمه‌شب دوباره پر می‌شه.", midnight)
        assertEquals("فردا ساعت ۳:۳۰ دوباره پر می‌شه.", morning)
        assertEquals("a day that begins needs no hour", "شنبه دوباره پر می‌شه.", saturday)
        assertEquals("دوشنبه ساعت ۳:۳۰ دوباره پر می‌شه.", monday)
    }

    @Test
    @Config(qualifiers = "en")
    fun inEnglishTheDayFollowsTheSentence() {
        val (morning, monday) = said(at(1, 3, 30), at(3, 0))
        assertTrue(morning, morning.startsWith("More tomorrow at 3:30"))
        assertEquals("More on Monday.", monday)
    }

    @Test
    @Config(qualifiers = "fa")
    fun theFirstMessagesNameTheirDayToo() {
        var words = ""
        compose.setContent { words = brandString(R.string.request_quota_at, whenAgain(at(3, 3, 30), at(0, 12))) }
        compose.waitForIdle()
        assertEquals("فعلاً پیام اولی برات نمونده. دوشنبه ساعت ۳:۳۰ دوباره داری.", words)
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
