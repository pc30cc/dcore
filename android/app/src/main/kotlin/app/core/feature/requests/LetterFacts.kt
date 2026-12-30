package app.core.feature.requests

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.LocalAppGraph
import app.core.feature.card.cityText
import app.core.feature.card.jobLine
import app.core.feature.chat.messagesLeft
import app.core.feature.hints.rememberHints
import app.core.feature.hints.rememberOpeningQuestion
import app.core.feature.match.sharedLine
import app.core.model.Catalog
import app.core.model.ProfileCard
import java.time.Instant

/**
 * What the letter gives the writer besides an empty capsule: first words
 * that fit the person ([openers]), the [question] they put to whoever writes
 * to them, one [fact] about them, and how many messages the account has
 * [left] (null: no limit, or not known), with the time the free ones come
 * back.
 */
@Immutable
data class LetterFacts(
    val openers: List<String> = emptyList(),
    val question: String? = null,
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
        openers = rememberHints(card, config?.catalog ?: remember { Catalog() }),
        question = rememberOpeningQuestion(card.id),
        fact = sharedLine(card) ?: jobLine(card) ?: cityText(card.city, card.traveling),
        left = messagesLeft(entitlements),
        resetsAt = entitlements?.quotas?.dm?.resetsAt,
    )
}
