package app.core.feature.card

import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalConfiguration
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.i18n.brandString
import app.core.model.Catalog
import app.core.model.City
import app.core.model.Distance
import app.core.model.Intention
import app.core.model.ProfileCard
import app.core.ui.components.badgeShown
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DecimalStyle
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.time.temporal.ChronoUnit
import java.util.Locale

/** The reader's locale, as the configuration has it (Persian digits in Persian). */
@Composable
@ReadOnlyComposable
fun currentLocale(): Locale = LocalConfiguration.current.locales.get(0) ?: Locale.ROOT

/** Writes whole numbers in the reader's digits, without grouping (ages, kilometres, counts). */
@Composable
fun rememberNumbers(): (Int) -> String {
    val locale = currentLocale()
    return remember(locale) {
        val format = NumberFormat.getIntegerInstance(locale).apply { isGroupingUsed = false }
        val write: (Int) -> String = { n -> synchronized(format) { format.format(n.toLong()) } }
        write
    }
}

/** A time of day in the reader's style and digits ("18:40", "6:40 PM", «۱۸:۴۰»), in the phone's zone. */
@Composable
fun rememberTimeOfDay(): (Instant) -> String {
    val locale = currentLocale()
    return remember(locale) {
        val formatter = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).withDecimalStyle(DecimalStyle.of(locale))
        val write: (Instant) -> String = { instant -> formatter.format(instant.atZone(ZoneId.systemDefault())) }
        write
    }
}

/**
 * When something that ran out is there again, as a person says it: «ساعت
 * ۱۸:۴۰» for today, «فردا ساعت ۹:۱۵», «دوشنبه ساعت ۹:۱۵» for a later day of
 * the week, and no hour where a day itself starts over: «نیمه‌شب», «شنبه».
 */
@Composable
fun whenAgain(instant: Instant, now: Instant = remember(instant) { Instant.now() }): String {
    val time = rememberTimeOfDay()
    val zone = ZoneId.systemDefault()
    val day = instant.atZone(zone).toLocalDate()
    val ahead = ChronoUnit.DAYS.between(now.atZone(zone).toLocalDate(), day)
    val whole = startsADay(instant, zone)
    val weekday = day.dayOfWeek.getDisplayName(TextStyle.FULL, currentLocale())
    return when {
        whole && ahead <= 1 -> brandString(R.string.again_midnight)
        ahead <= 0 -> brandString(R.string.again_at, time(instant))
        ahead == 1L -> brandString(R.string.again_tomorrow, time(instant))
        whole -> brandString(R.string.again_day, weekday)
        else -> brandString(R.string.again_day_at, weekday, time(instant))
    }
}

/** Whether [instant] is the minute a day begins in [zone]. */
internal fun startsADay(instant: Instant, zone: ZoneId): Boolean = instant.atZone(zone).toLocalTime().let { it.hour == 0 && it.minute == 0 }

/**
 * [text] as a bidi isolate (FSI … PDI), for a person's words placed inside a
 * sentence: a name, city or comment in another script than the UI's keeps
 * its place. Without it "Elif, 25" in Persian, or a Persian name or city in
 * English, takes the line's direction from the name and draws the age or
 * the distance on the wrong side.
 */
fun isolate(text: String): String = "\u2068$text\u2069"

/** "Negar, 27", or the name alone when the age is hidden. */
@Composable
fun nameAndAge(card: ProfileCard, number: (Int) -> String): String =
    card.age?.let { brandString(R.string.deck_name_age, isolate(card.name), number(it)) } ?: card.name

/** «۴ کیلومتر», «کمتر از ۲ کیلومتر» (or in miles, as the account's country shows them), or null when the person hides their distance. */
@Composable
fun distanceText(distance: Distance?, number: (Int) -> String): String? = distance?.let {
    val unit = LocalDistanceUnit.current
    val miles = Distances.miles(unit)
    when {
        it.lessThan && miles -> brandString(R.string.deck_distance_less_mi, number(Distances.shownBound(it.km, unit)))
        it.lessThan -> brandString(R.string.deck_distance_less, number(it.km))
        miles -> brandString(R.string.deck_distance_mi, number(Distances.shown(it.km, unit)))
        else -> brandString(R.string.deck_distance_km, number(it.km))
    }
}

/** The card's one line, «تهران، ۴ کیلومتر», either part alone, or null. */
@Composable
fun locationLine(card: ProfileCard, number: (Int) -> String): String? {
    val distance = distanceText(card.distance, number)
    val city = cityText(card.city, card.traveling)
    return when {
        city != null && distance != null -> brandString(R.string.deck_city_distance, isolate(city), distance)
        else -> city ?: distance
    }
}

/**
 * The card's job line: the job as one line (each run of line breaks, any
 * of them, as one space), as a bidi isolate; null when the card holds none.
 */
fun jobLine(card: ProfileCard): String? =
    card.job?.replace(LINE_BREAKS, " ")?.trim()?.takeIf { it.isNotEmpty() }?.let(::isolate)

/** `\R`: CR, LF, CRLF, VT, FF, NEL (U+0085), and the line and paragraph separators (U+2028, U+2029). */
private val LINE_BREAKS = Regex("\\s*(?:\\R\\s*)+")

/** The city's name, or «در سفرِ تهران» while the person is travelling there; null when unknown. */
@Composable
fun cityText(city: City?, traveling: Boolean): String? {
    val name = city?.name?.takeIf { it.isNotBlank() } ?: return null
    return if (traveling) brandString(R.string.deck_city_traveling, isolate(name)) else name
}

/** What someone is looking for, in the panel's words when the config has them, else the app's. */
@Composable
fun intentionLabel(intention: Intention?, catalog: Catalog): String? {
    if (intention == null || intention == Intention.Unknown) return null
    catalog.intentions.firstOrNull { it.key == intention.wire }?.label?.takeIf { it.isNotBlank() }?.let { return it }
    return brandString(
        when (intention) {
            Intention.Serious -> R.string.profile_view_intention_serious
            Intention.Marriage -> R.string.profile_view_intention_marriage
            Intention.Friendship -> R.string.profile_view_intention_friendship
            Intention.NotSure, Intention.Unknown -> R.string.profile_view_intention_not_sure
        },
    )
}

/**
 * The whole card in one sentence, for TalkBack: what the card shows (name,
 * age, badge and the line under them, in the order it stands there) and,
 * right after whether they are online, whether they already like you.
 */
@Composable
fun cardDescription(card: ProfileCard, number: (Int) -> String): String {
    val job = jobLine(card)
    val place = locationLine(card, number)
    val online = brandString(R.string.ui_online)
    val likes = when {
        card.superliked -> brandString(R.string.deck_superliked_you)
        card.likesYou -> brandString(R.string.deck_likes_you)
        else -> null
    }
    val name = listOfNotNull(nameAndAge(card, number), brandString(R.string.deck_verified).takeIf { badgeShown(card.verified) })
    val line = rememberControl(AppControls.CardLine).filter { it.saidOf(card, job, place) }
    val said = line.map { part ->
        when (part) {
            NamePart.Online -> online
            NamePart.Job -> job.orEmpty()
            NamePart.Place -> place.orEmpty()
        }
    }
    val after = line.indexOf(NamePart.Online) + 1
    return (name + said.take(after) + listOfNotNull(likes) + said.drop(after)).joinToString(". ")
}
