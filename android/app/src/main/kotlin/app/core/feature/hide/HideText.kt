package app.core.feature.hide

import androidx.compose.runtime.Composable
import app.core.R
import app.core.feature.card.isolate
import app.core.feature.card.rememberTimeOfDay
import app.core.feature.chat.rememberChatClock
import app.core.i18n.brandPlural
import app.core.i18n.brandString
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/** What is said when something did not go as asked: what it is, and what can be done about it. */
internal class Said(val title: String, val body: String? = null) {
    /** Both on one line, under a field or over the list. */
    val line: String get() = if (body == null) title else "$title. $body"
}

/** What is said about a number that was not taken. [example] is one as it is written. */
@Composable
internal fun saidOf(why: HideRefusal, pause: HidePause?, now: Instant, example: String): Said = when (why) {
    HideRefusal.Number -> Said(brandString(R.string.hide_error_number, ltr(example)))
    HideRefusal.Own -> Said(brandString(R.string.hide_error_own))
    HideRefusal.Full -> Said(brandString(R.string.hide_full_title), brandString(R.string.hide_full_body))
    HideRefusal.Day, HideRefusal.Often -> pause?.takeIf { it.why == why }?.let { saidOf(it, now) } ?: tomorrow(why)
    HideRefusal.Off -> Said(brandString(R.string.hide_off_title), brandString(R.string.hide_off_body))
    HideRefusal.Offline -> Said(brandString(R.string.error_offline))
    HideRefusal.Failed -> Said(brandString(R.string.hide_error_failed))
}

/** Nothing new for now, and when there is again: tomorrow, or at that hour where the server's day turns while the person's own is still the same. */
@Composable
internal fun saidOf(pause: HidePause, now: Instant): Said {
    val zone = ZoneId.systemDefault()
    val hour = rememberTimeOfDay()
    return when {
        pause.why == HideRefusal.Often && Duration.between(now, pause.until) < SOON -> Said(brandString(R.string.hide_error_soon))
        pause.why == HideRefusal.Day && pause.until.atZone(zone).toLocalDate() <= now.atZone(zone).toLocalDate() ->
            Said(brandString(R.string.hide_soon_title), brandString(R.string.hide_soon_body, hour(pause.until)))
        else -> tomorrow(pause.why)
    }
}

@Composable
private fun tomorrow(why: HideRefusal): Said = if (why == HideRefusal.Often) {
    Said(brandString(R.string.hide_often_title), brandString(R.string.hide_often_body))
} else {
    Said(brandString(R.string.hide_day_title), brandString(R.string.hide_day_body))
}

/** Since when a row is on the list: «از امروز», «از ۳ روز پیش», and after a week the day itself. */
@Composable
internal fun sinceText(since: Instant, today: LocalDate): String {
    val clock = rememberChatClock()
    val day = clock.date(since)
    val ago = ChronoUnit.DAYS.between(day, today)
    return when {
        ago <= 0 -> brandString(R.string.hide_since_today)
        ago == 1L -> brandString(R.string.hide_since_yesterday)
        ago < WEEK -> brandPlural(R.plurals.hide_since_days, ago.toInt(), clock.digits("$ago"))
        else -> brandString(R.string.hide_since_date, clock.day(day, today))
    }
}

/** How a row is spoken of inside a sentence: its name, or null for one without. */
internal fun HiddenPerson.called(): String? = name?.let(::isolate)

/** Digits that keep their order inside a sentence written from right to left, and stay on one line. */
internal fun ltr(text: String): String = "\u2066${text.replace(' ', '\u00A0')}\u2069"

/** Letters this large leave no room for two things side by side. */
internal const val LARGE_TEXT = 1.3f

/** A wait shorter than this is a moment, not a day. */
private val SOON: Duration = Duration.ofHours(1)
private const val WEEK = 7
