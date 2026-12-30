package app.core.feature.hints

import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import app.core.common.runCatchingUnlessCancelled
import app.core.model.Config
import app.core.model.ProblemCodes
import app.core.model.PublicUid
import app.core.net.ApiError
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * The opening questions of the people somebody is about to write to. One is
 * asked for where a first message is written and nowhere else, never for a
 * list, and kept while the app runs, in memory only: "none" and "not there
 * any more" are answers too. Nothing waits for it and nothing is said when
 * it does not come (no network, too many asked): the place is as it would be
 * without one, and is asked again when it is opened again.
 */
class OpeningQuestions(
    /** `GET /v1/profiles/:id/opener`: the question, null when they have none. */
    private val ask: suspend (PublicUid) -> String?,
    /** Whether the panel has the opening question on ([Config.opener]). */
    private val config: StateFlow<Config?>,
    /** The server said it is off while the configuration did not know yet. */
    private val turnedOff: suspend () -> Unit = {},
    private val most: Int = MOST,
) {
    private class Answer(val question: String?)

    private val one = Mutex()
    private val answers = object : LinkedHashMap<PublicUid, Answer>(MOST, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<PublicUid, Answer>?): Boolean = size > most
    }

    /**
     * [person]'s question: null until it is known, when there is none and
     * while the panel has it off. Collecting it asks once, unless [asking]
     * is false (a thread that is under way shows what is known and asks for
     * nothing).
     */
    @OptIn(ExperimentalCoroutinesApi::class)
    fun of(person: PublicUid, asking: Boolean = true): Flow<String?> = config.map(::on).distinctUntilChanged().flatMapLatest { on ->
        flow<String?> {
            val answer = if (on) heard(person) else null
            emit(answer?.question)
            if (on && answer == null && asking) emit(answer(person))
        }
    }.distinctUntilChanged()

    /** [person]'s question as far as it is known by now: what a page starts with. */
    fun known(person: PublicUid): String? = if (on(config.value)) heard(person)?.question else null

    private fun on(config: Config?): Boolean = config?.opener?.enabled == true

    /** Another account's phone from now on. */
    fun clear() = synchronized(answers) { answers.clear() }

    private fun heard(person: PublicUid): Answer? = synchronized(answers) { answers[person] }

    private suspend fun answer(person: PublicUid): String? = one.withLock {
        heard(person)?.let { return it.question }
        val asked = runCatchingUnlessCancelled { ask(person)?.trim()?.takeIf { it.isNotEmpty() } }
        val gone = asked.exceptionOrNull() as? ApiError.Http
        if (asked.isSuccess || gone?.status == NOT_FOUND) synchronized(answers) { answers[person] = Answer(asked.getOrNull()) }
        if (gone?.code == ProblemCodes.OPENER_OFF) turnedOff()
        asked.getOrNull()
    }

    private companion object {
        const val MOST = 64
        const val NOT_FOUND = 404
    }
}

/** [OpeningQuestions] for the match moment and the letter; none where nobody provides them (a screen test, a preview). */
val LocalOpeningQuestions = staticCompositionLocalOf<OpeningQuestions?> { null }

/** The opening question of [person], from the moment it is known; null while it is not. */
@Composable
internal fun rememberOpeningQuestion(person: PublicUid?): String? {
    val questions = LocalOpeningQuestions.current
    if (questions == null || person == null) return null
    return key(questions, person) {
        produceState(remember { questions.known(person) }) { questions.of(person).collect { value = it } }.value
    }
}
