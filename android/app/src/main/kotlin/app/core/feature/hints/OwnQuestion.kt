package app.core.feature.hints

import androidx.annotation.StringRes
import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.model.Config
import app.core.model.OpenerConfig
import app.core.model.OwnOpener
import app.core.model.ProblemCodes
import app.core.model.TextState
import app.core.net.ApiError
import app.core.net.ServerApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the editor shows of the person's own opening question. */
@Immutable
data class OwnQuestionUi(
    /** The panel has it on. Without it there is no card, no sheet and no request. */
    val on: Boolean = false,
    /** Whether [question] is what the account has; not before the first read. */
    val read: Boolean = false,
    /** It could not be read yet; [offline]: for want of a network. */
    val failed: Boolean = false,
    val offline: Boolean = false,
    val question: OwnOpener? = null,
    val maxLength: Int = OpenerConfig.MAX_LENGTH,
    /** The panel's questions to start from. */
    val ideas: List<String> = emptyList(),
    /** A save, or taking it off, on its way to the server. */
    val busy: Boolean = false,
    /** Why the last one was not taken: said at the field until it is written in again. */
    val refusal: Refusal? = null,
    /** How it ended: the sheet closes, and the page says it. */
    val done: Done? = null,
    /** What was taken off last, for whoever wants it back. */
    val taken: String = "",
    /** What was being written when the sheet was closed over it: the sheet opens with it again. */
    val unsent: String? = null,
) {
    /** The words the sheet opens with. */
    val first: String get() = unsent ?: question?.text ?: taken

    /** Whether [text], as [asQuestion] makes it one, can be saved now. A question the team declined has to become another one first. */
    fun takes(text: String): Boolean {
        val asked = asQuestion(text)
        val declined = question?.status == TextState.Rejected && question.text == asked
        return !busy && !declined && lengthOf(asked) <= maxLength && asked.codePoints().anyMatch(Character::isLetter)
    }
}

/** Why a question was not taken, in words for its field. */
enum class Refusal(@param:StringRes val words: Int) {
    Contact(R.string.opener_error_contact),
    Words(R.string.onboarding_error_text_refused),
    Length(R.string.opener_error_length),
    Name(R.string.opener_error_name),
    Often(R.string.opener_error_often),
    Offline(R.string.error_offline),
    Failed(R.string.settings_save_failed),
}

/** How a visit to the sheet ended; [words] is what the page says about it, null for nothing. */
enum class Done(@param:StringRes val words: Int?) {
    /** The same words as before. */
    Kept(null),
    Saved(R.string.opener_saved),

    /** The team reads it first. */
    Reading(R.string.opener_saved_checking),
    TakenOff(R.string.opener_removed),

    /** The panel turned it off meanwhile. */
    Off(R.string.opener_off),
}

/** [text] as the server keeps it: one line, every run of white space one space, nothing in it that no reader sees. */
internal fun asQuestion(text: String): String = text.replace(CONTROLS, "").replace(SPACES, " ").trim(' ')

/** How long the server finds [question]: a half space counts, a pair of surrogates is one. */
internal fun lengthOf(question: String): Int = question.codePointCount(0, question.length)

/** What a paste may bring along unseen. The server takes no text with one in it, and nobody would find out why. */
private val CONTROLS = Regex("[\\u0000-\\u0008\\u000E-\\u001F\\u007F]")

/** White space as the server's own pattern reads it; `\s` alone is only the English keyboard's here. */
private val SPACES = Regex("[\\s\\u000B\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+")

/**
 * «سؤال شروع من» while the profile is edited (`/v1/me/opener`): read when
 * the editor opens and again once the team decided ([read]), saved and taken
 * off from its sheet. What is written stays in the sheet whatever the server
 * answers, and is there again when the sheet was closed over it. A change
 * whose answer never came may have been made: then the server is asked what
 * holds. While the panel has it off nothing is asked, and off in the middle
 * closes the sheet.
 */
class OwnQuestionModel(
    private val api: ServerApi,
    private val config: StateFlow<Config?>,
    /** The server said it is off while the configuration did not know yet. */
    private val turnedOff: suspend () -> Unit = {},
) : ViewModel() {
    private val _state = MutableStateFlow(OwnQuestionUi())
    val state: StateFlow<OwnQuestionUi> = _state.asStateFlow()

    private var reading: Job? = null

    /** How often it was changed here: a read that set out before the last change is behind it. */
    private var changes = 0

    /** The last change got no answer: the server may have made it all the same. */
    private var unsure = false

    /** How often it was turned off here: nobody waits for the answer to a change that set out before that. */
    private var closed = 0

    init {
        viewModelScope.launch {
            config.map { it?.opener }.distinctUntilChanged().collect { opener ->
                when {
                    opener == null -> Unit
                    !opener.enabled -> close()
                    else -> {
                        _state.update { it.copy(on = true, maxLength = opener.maxLength, ideas = opener.ideas, done = if (it.on) it.done else null) }
                        if (!_state.value.read) read()
                    }
                }
            }
        }
    }

    /** Reads it (again). */
    fun read() {
        if (!_state.value.on) return
        reading?.cancel()
        reading = viewModelScope.launch {
            val before = changes
            val mine = runCatchingUnlessCancelled { api.ownOpener() }
            if (before != changes) return@launch
            mine.onSuccess { question ->
                unsure = false
                _state.update { it.copy(read = true, failed = false, offline = false, question = question).withoutSaid() }
            }
                .onFailure { e -> if (e.isOff()) off() else _state.update { it.copy(failed = !it.read, offline = !it.read && e is ApiError.Network) } }
        }
    }

    /** The editor is in front again: what the team had not decided, or could not be read, may be there now. */
    fun resumed() {
        val now = _state.value
        if (now.failed || unsure || (now.question != null && now.question.status !in DECIDED)) read()
    }

    fun save(text: String) {
        val now = _state.value
        if (!now.on || !now.takes(text)) return
        val asked = asQuestion(text)
        if (asked == now.question?.text) return _state.update { it.copy(done = Done.Kept, refusal = null) }
        change({ api.setOpener(asked) }) { mine ->
            // A question the team declined before stays declined: its reason is said at the field.
            val done = when (mine?.status) {
                TextState.Approved -> Done.Saved
                TextState.Rejected -> null
                else -> Done.Reading
            }
            copy(question = mine ?: OwnOpener(asked, TextState.Checking), taken = "", unsent = null, done = done)
        }
    }

    fun takeOff() {
        val now = _state.value
        val text = now.question?.text ?: return
        if (!now.on || now.busy) return
        change({ api.deleteOpener() }) { copy(question = null, taken = text, unsent = null, done = Done.TakenOff) }
    }

    /** It is being written again: why the last one was refused is old. */
    fun written() {
        if (_state.value.refusal != null) _state.update { it.copy(refusal = null) }
    }

    /** The sheet was closed over [text], which nobody sent. */
    fun left(text: String) {
        _state.update { it.copy(refusal = null, unsent = text).withoutSaid() }
        if (unsure) read()
    }

    /** The page has heard how it ended. */
    fun heard() = _state.update { it.copy(done = null) }

    private fun <T> change(send: suspend () -> T, taken: OwnQuestionUi.(T) -> OwnQuestionUi) {
        val before = closed
        _state.update { it.copy(busy = true, refusal = null, done = null) }
        viewModelScope.launch {
            val sent = runCatchingUnlessCancelled { send() }
            changes++
            // Turned off meanwhile, the part is gone. On again since: what holds now is read.
            if (closed != before) return@launch read()
            sent.onSuccess { answer ->
                unsure = false
                _state.update { it.copy(busy = false).taken(answer) }
            }.onFailure { e ->
                if (e.isOff()) return@onFailure off()
                unsure = unsure || e is ApiError.Network
                _state.update { it.copy(busy = false, refusal = refusalOf(e)) }
            }
        }
    }

    private fun off() {
        close()
        viewModelScope.launch { turnedOff() }
    }

    private fun close() {
        reading?.cancel()
        changes++
        closed++
        _state.value = OwnQuestionUi(done = Done.Off)
    }

    private companion object {
        val DECIDED = setOf(TextState.Approved, TextState.Rejected)
    }
}

/** Nothing is left unsent that is the question already, or that is no word at all. */
private fun OwnQuestionUi.withoutSaid(): OwnQuestionUi {
    val left = unsent?.let(::asQuestion) ?: return this
    return if (left.isEmpty() || left == question?.text) copy(unsent = null) else this
}

private fun Throwable.isOff(): Boolean = (this as? ApiError.Http)?.code == ProblemCodes.OPENER_OFF

private fun refusalOf(e: Throwable): Refusal {
    if (e is ApiError.Network) return Refusal.Offline
    val problem = (e as? ApiError.Http)?.problem ?: return Refusal.Failed
    return when {
        problem.refusesContact -> Refusal.Contact
        problem.code == ProblemCodes.TEXT_REFUSED -> Refusal.Words
        problem.code == ProblemCodes.VALIDATION_FAILED -> Refusal.Length
        problem.code == ProblemCodes.FIELD_INVALID -> Refusal.Name
        problem.code == ProblemCodes.RATE_LIMITED -> Refusal.Often
        else -> Refusal.Failed
    }
}
