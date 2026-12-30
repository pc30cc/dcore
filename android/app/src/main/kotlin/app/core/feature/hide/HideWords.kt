package app.core.feature.hide

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import app.core.R
import app.core.feature.card.isolate
import app.core.i18n.Digits
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.ui.components.AppDialog
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import java.time.Instant

/**
 * What came of what the person did, one word after the other. A good one is
 * said by whoever shows this ([onGood]), in passing; a number that is not on
 * the list, or a row that is still on it, stands in the middle of the screen
 * until it was read. What the open sheet waits for is the sheet's.
 *
 * [off]: the whole thing was switched off while somebody looked at it. That
 * is said once, with what stays true of the people on the list, and then
 * [onOff] leads away. What they had just asked for did not happen, and is
 * named first: nobody is to count it among «those you added».
 */
@Composable
internal fun HideWords(list: HiddenList, form: HideForm, off: Boolean, now: Instant, steps: HideSteps, onOff: () -> Unit, onGood: (HideWord) -> Unit) {
    val word = list.words.firstOrNull { it.about != form.sent }
    val haptics = rememberHaptics()
    val good by rememberUpdatedState(onGood)
    LaunchedEffect(word) {
        when (word) {
            is HideWord.Done, is HideWord.There -> {
                haptics(Touch.Success)
                good(word)
                steps.told(word)
            }
            is HideWord.Refused, is HideWord.Stayed -> haptics(Touch.Refuse)
            null -> Unit
        }
    }
    val lost = list.words.filter { it.refusal == HideRefusal.Off }
    var left by remember { mutableStateOf(false) }
    when {
        // Read, and on the way out: nothing more is said over the page that leaves.
        left -> Unit
        off || list.unread == HideRefusal.Off || lost.isNotEmpty() -> {
            val said = saidOf(HideRefusal.Off, null, now, "")
            val first = lost.firstOrNull()
            // «Those you added before», unless there is nobody.
            val others = said.body.takeUnless { list.people?.isEmpty() == true }
            Notice(first?.undone() ?: said.title, if (first == null) others else listOfNotNull("${said.title}.", others).joinToString(" ")) {
                first?.let(steps::told)
                if (lost.size < 2) {
                    left = true
                    onOff()
                }
            }
        }
        word is HideWord.Refused -> Refused(word, list.pause, now, Digits.localize(form.country.example, screenLanguage()), steps)
        word is HideWord.Stayed -> Stayed(word, steps)
    }
}

private val HideWord.refusal: HideRefusal?
    get() = when (this) {
        is HideWord.Refused -> why
        is HideWord.Stayed -> why
        else -> null
    }

/** What did not happen: whose number is not on the list, or that a row still is. */
@Composable
private fun HideWord.undone(): String {
    if (this !is HideWord.Refused) return brandString(R.string.hide_stayed)
    return name?.let { brandString(R.string.hide_refused, isolate(it)) } ?: brandString(R.string.hide_refused_unnamed)
}

/** A number that is not on the list: whose it was, why, and once more where that may help. */
@Composable
private fun Refused(word: HideWord.Refused, pause: HidePause?, now: Instant, example: String, steps: HideSteps) {
    val said = saidOf(word.why, pause, now, example)
    if (word.why.forAll) {
        Notice(said.title, said.body) { steps.told(word) }
        return
    }
    Notice(
        title = word.undone(),
        // Where the button says what to do, the words do not say it too.
        body = said.line.takeUnless { word.why == HideRefusal.Failed },
        onAgain = { steps.again(word) }.takeIf { word.why == HideRefusal.Offline || word.why == HideRefusal.Failed },
        onRead = { steps.told(word) },
    )
}

/** Somebody who is still on the list, or everybody: why, and once more. */
@Composable
private fun Stayed(word: HideWord.Stayed, steps: HideSteps) {
    Notice(
        title = word.undone(),
        body = when (word.why) {
            HideRefusal.Offline -> brandString(R.string.error_offline)
            HideRefusal.Often -> brandString(R.string.hide_error_soon)
            else -> null
        },
        onAgain = {
            steps.told(word)
            if (word.id == null) steps.unhideAll() else steps.unhide(word.id)
        }.takeUnless { word.why == HideRefusal.Often },
        onRead = { steps.told(word) },
    )
}

/** Something that did not happen, until it was read; with [onAgain], it is asked for again from here. */
@Composable
private fun Notice(title: String, body: String?, onAgain: (() -> Unit)? = null, onRead: () -> Unit) = AppDialog(
    title = title,
    body = body,
    confirm = brandString(if (onAgain != null) R.string.action_try_again else R.string.action_ok),
    onConfirm = onAgain ?: onRead,
    dismiss = if (onAgain != null) brandString(R.string.action_not_now) else null,
    onDismiss = onRead,
    destructive = false,
)
