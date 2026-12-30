package app.core.feature.referral

import androidx.annotation.StringRes
import androidx.compose.runtime.Immutable
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.model.ReferralCodes
import app.core.model.ReferralInfo
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Why a code did not go through, in [words] for whoever has it in front of them. */
internal enum class CodeProblem(@StringRes val words: Int, val lies: Lies) {
    WrongKey(R.string.invite_code_letters, Lies.InTheTouch),
    NoCode(R.string.invite_code_none, Lies.InTheTouch),
    Unknown(R.string.invite_code_unknown, Lies.InTheCode),
    Own(R.string.invite_code_self, Lies.InTheCode),
    Late(R.string.invite_code_late, Lies.InTheCode),
    Taken(R.string.invite_code_taken, Lies.InTheCode),
    TooFast(R.string.invite_code_wait, Lies.Elsewhere),
    Closed(R.string.invite_code_closed, Lies.Elsewhere),
    Offline(R.string.error_offline, Lies.Elsewhere),
    Trouble(R.string.error_generic, Lies.Elsewhere),
    ;

    /** Where it lies: in what was just typed or pasted, in the code as it stands, or in nothing the person did. */
    enum class Lies { InTheTouch, InTheCode, Elsewhere }

    companion object {
        fun of(outcome: ClaimOutcome): CodeProblem? = when (outcome) {
            ClaimOutcome.Claimed -> null
            ClaimOutcome.Offline -> Offline
            ClaimOutcome.TooFast -> TooFast
            ClaimOutcome.Closed -> Closed
            ClaimOutcome.Trouble -> Trouble
            is ClaimOutcome.Refused -> when (outcome.code) {
                Referrals.SELF -> Own
                Referrals.TOO_LATE -> Late
                Referrals.CLAIMED -> Taken
                else -> Unknown
            }
        }
    }
}

/** The field for another's code. */
@Immutable
internal data class CodeState(
    /** As much of the code as there is. */
    val code: String = "",
    val problem: CodeProblem? = null,
    /** Counts what was refused of what they did: the field shakes at each, also when the same comes twice. */
    val refusals: Int = 0,
    val sending: Boolean = false,
    val saved: Boolean = false,
    /** By this answer no code can be given any more, so there is nothing left to try. */
    val over: Boolean = false,
    /** It did not get through and waits on the phone: it is sent on by itself later. */
    val kept: Boolean = false,
    /** The account's own invitation, for the last day and what the code brings; null until it is known. */
    val info: ReferralInfo? = null,
) {
    val whole: Boolean get() = code.length == ReferralCodes.LENGTH

    /** The code is on its way, or its answer is on the page and leaves nothing to ask. */
    val decided: Boolean get() = sending || saved || over
}

/**
 * Takes the code of whoever invited this person: typed, pasted with the
 * whole message around it, or brought along by a link. Nobody can give a
 * second one, so what is typed or pasted is sent only when they say so.
 * The letters outlive the process, the answer does not: asked again, the
 * server says that it has one. [beyond] finishes what must be done even
 * when the page is gone the next moment.
 */
internal class CodeModel(private val referrals: Referrals, private val saved: SavedStateHandle, private val beyond: CoroutineScope) : ViewModel() {
    private val _state = MutableStateFlow(CodeState(code = saved[CODE] ?: ""))
    val state: StateFlow<CodeState> = _state.asStateFlow()

    init {
        viewModelScope.launch { referrals.known.filterNotNull().collect { info -> _state.update { it.copy(info = info) } } }
    }

    /** The field holds [text] now: a letter more or less, or all of a message put in from the keyboard. */
    fun write(text: String) {
        val state = _state.value
        if (state.sending || state.saved) return
        when (val read = CodeText.read(state.code, text)) {
            is CodeRead.Holds -> hold(read.code)
            CodeRead.WrongKey -> refuse(CodeProblem.WrongKey)
            CodeRead.NoCode -> refuse(CodeProblem.NoCode)
        }
    }

    /** Looks for the code in what was copied. */
    fun paste(text: String) {
        val state = _state.value
        if (state.sending || state.saved) return
        CodeText.find(text)?.let(::hold) ?: refuse(CodeProblem.NoCode)
    }

    /** Opened anew: an old answer has been read. */
    fun open() = _state.update { if (it.sending) it else it.copy(problem = null, refusals = 0, saved = false, over = false, kept = false, code = if (it.saved) "" else it.code) }

    /**
     * Gives the code to the server. Where it [keeps], the code waits on the
     * phone until it got through, for the app to send when it can: also when
     * nobody stays for the answer. The answer to
     * one that did says what it brings; where nobody asked for that yet, as
     * with a link's code, which is sent at once, it is asked for along the
     * way and waited for a moment.
     */
    fun send(keeps: Boolean = false) {
        val state = _state.value
        if (state.sending || state.saved || !state.whole) return
        _state.update { it.copy(sending = true, problem = null, kept = false) }
        viewModelScope.launch {
            val brings = if (referrals.known.value == null) launch { runCatchingUnlessCancelled { referrals.info() } } else null
            if (keeps) referrals.keep(state.code)
            val outcome = referrals.claim(state.code)
            val later = keeps && outcome is ClaimOutcome.Later
            if (outcome == ClaimOutcome.Claimed) withTimeoutOrNull(BRINGS_MS) { brings?.join() }
            answered(outcome, later)
        }
    }

    /**
     * At the end of sign-up: a code that came with a link is filled in and
     * sent by itself, and so is one that waited when the process went.
     * [onNothing] when no code can be given at all, as the server says;
     * while it says nothing, the question stands, and so does an answer
     * that is on the page already.
     */
    fun arrive(onNothing: () -> Unit) {
        viewModelScope.launch {
            if (_state.value.decided) return@launch
            val waits = referrals.pending()
            val held = _state.value.code
            if (waits != null && (held.isEmpty() || held == waits)) {
                hold(waits)
                send(keeps = true)
            } else if (!referrals.mayClaim(ifUnknown = true) && !_state.value.decided) {
                onNothing()
            }
        }
    }

    /** They say they have none: one that waited is forgotten. */
    fun drop() {
        beyond.launch { referrals.drop() }
    }

    private fun hold(code: String) {
        saved[CODE] = code
        _state.update { if (it.code == code) it else it.copy(code = code, problem = null, kept = false) }
    }

    private fun refuse(problem: CodeProblem) = _state.update { it.copy(problem = problem, refusals = it.refusals + 1) }

    private fun answered(outcome: ClaimOutcome, kept: Boolean) {
        val problem = CodeProblem.of(outcome)
        if (problem == null) saved[CODE] = ""
        _state.update {
            it.copy(
                sending = false,
                saved = problem == null,
                problem = problem,
                refusals = if (problem == null || problem.lies == CodeProblem.Lies.Elsewhere) it.refusals else it.refusals + 1,
                over = problem != null && outcome.endsClaims(),
                kept = kept,
            )
        }
    }

    private companion object {
        const val CODE = "invite.code"
        const val BRINGS_MS = 1_500L
    }
}
