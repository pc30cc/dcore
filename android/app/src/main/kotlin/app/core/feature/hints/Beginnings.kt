package app.core.feature.hints

import androidx.compose.runtime.Immutable
import app.core.common.Clock
import app.core.controls.AppControls
import app.core.model.Controls
import app.core.model.Conversation
import app.core.model.Id
import app.core.model.PublicUid
import kotlinx.coroutines.flow.Flow
import java.time.Duration
import java.time.Instant

/** What an empty thread offers to begin with, by how long nobody has written in it. */
enum class FirstWords {
    /** Not decided yet, or offered once more before: the page is quiet. */
    None,

    /** A new match: all there are. */
    All,

    /** Silent since yesterday: the best two, this once. */
    Best,
}

/** The start of a thread: the other's own [question], and which first [words] are offered over the field. */
@Immutable
data class ThreadBeginning(
    /** Null until it is known, and where there is none. */
    val question: String? = null,
    val words: FirstWords = FirstWords.All,
    /** The first words offered here before, for a phone that no longer knows the other's profile. */
    val before: List<String> = emptyList(),
)

/** What a thread asks before it shows its start ([ThreadBeginning]). */
class Beginnings(
    private val questions: OpeningQuestions,
    private val quiet: QuietMatches,
    /** The panel's controls as they are now. */
    private val controls: () -> Controls = { Controls.Own },
    private val clock: Clock = Clock.System,
) {
    /** [person]'s question; with [asking] false only if it is known already. */
    fun question(person: PublicUid, asking: Boolean): Flow<String?> = questions.of(person, asking)

    /**
     * What the silent [conversation] of two who met at [since] offers on this
     * visit. After [AppControls.HintsAgainHours] it is [FirstWords.Best] for
     * the first visit that asks, and nothing for those after it.
     */
    suspend fun words(conversation: Id, since: Instant): FirstWords {
        val said = controls()
        if (!said[AppControls.Hints]) return FirstWords.All
        val silent = Duration.between(since, clock.now())
        return when {
            silent < Duration.ofHours(said[AppControls.HintsAgainHours].toLong()) -> FirstWords.All
            quiet.again(conversation) -> FirstWords.Best
            else -> FirstWords.None
        }
    }

    /** The words [conversation] was offered before. */
    suspend fun before(conversation: Id): List<String> = quiet.words(conversation)

    /** [words] were offered in [conversation]. */
    suspend fun offered(conversation: Id, words: List<String>) = quiet.keep(conversation, words)

    /** Somebody wrote in [conversation]: it begins no more. */
    suspend fun begun(conversation: Id) = quiet.forget(conversation)
}
