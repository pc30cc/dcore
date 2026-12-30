package app.core.feature.requests

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.card.chipSections
import app.core.feature.card.cityText
import app.core.feature.card.currentLocale
import app.core.feature.card.jobLine
import app.core.feature.chat.messagesLeft
import app.core.feature.match.MAX_OPENERS
import app.core.feature.match.matchOpeners
import app.core.feature.match.sharedLine
import app.core.i18n.brandString
import app.core.model.Catalog
import app.core.model.ProfileCard
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DecimalStyle
import java.time.format.FormatStyle

/**
 * What the letter gives the writer besides an empty capsule: first messages
 * that fit the person ([openers]), one [fact] about them, and how many
 * messages the account has [left] (null: no limit, or not known), with the
 * time the free ones come back.
 */
@Immutable
data class LetterFacts(
    val openers: List<String> = emptyList(),
    val fact: String? = null,
    val left: Int? = null,
    val resetsAt: Instant? = null,
)

/** [LetterFacts] as this phone knows them: their profile beside the reader's own, the account's plan and its wallet. */
@Composable
internal fun letterFacts(card: ProfileCard): LetterFacts {
    val graph = LocalAppGraph.current
    val config by graph.config.config.collectAsStateWithLifecycle()
    val entitlements by graph.entitlements.entitlements.collectAsStateWithLifecycle()
    LaunchedEffect(card.id) {
        // "None left" stops the writing, so it has to be true now.
        if (messagesLeft(graph.entitlements.ensure()) == 0) graph.entitlements.refresh()
    }
    return LetterFacts(
        openers = letterOpeners(card, config?.catalog ?: remember { Catalog() }),
        fact = sharedLine(card) ?: jobLine(card) ?: cityText(card.city, card.traveling),
        left = messagesLeft(entitlements),
        resetsAt = entitlements?.quotas?.dm?.resetsAt,
    )
}

/**
 * Openers to someone who has not answered yet, each a greeting by name and
 * one question: about their own written answers first ([matchOpeners]), then
 * about something they like, then the plain ones. Two or three.
 */
@Composable
internal fun letterOpeners(card: ProfileCard, catalog: Catalog): List<String> {
    val tea = brandString(R.string.match_opener_plain)
    val weekend = brandString(R.string.letter_opener_plain)
    val liked = remember(card, catalog) { likedThing(card, catalog) }?.let { brandString(R.string.letter_opener_like, it) }
    val asked = matchOpeners(card, catalog).filter { it != tea }.take(MAX_OPENERS - 1)
    // The name goes into the message itself, so it carries no direction marks.
    val name = card.name.trim()
    return (asked + listOfNotNull(liked) + tea + weekend).distinct().take(MAX_OPENERS).map { brandString(R.string.letter_opener, name, it) }
}

/** The first of the interests on [card], in the catalogue's words. */
internal fun likedThing(card: ProfileCard, catalog: Catalog): String? {
    val interests = catalog.fields.firstOrNull { it.key == INTERESTS } ?: return null
    return chipSections(card, catalog).firstOrNull { it.fieldId == interests.id }?.options?.firstOrNull()?.label?.takeIf { it.length <= LIKED_MAX }
}

private const val INTERESTS = "interests"

/** Longer than this, the question about it would not fit a chip. */
private const val LIKED_MAX = 16

/** A time of day in the reader's style and in their digits («۲۰:۳۰»), in the phone's zone. */
@Composable
internal fun rememberClock(): (Instant) -> String {
    val locale = currentLocale()
    return remember(locale) {
        val formatter = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).withDecimalStyle(DecimalStyle.of(locale))
        val write: (Instant) -> String = { instant -> formatter.format(instant.atZone(ZoneId.systemDefault())) }
        write
    }
}
