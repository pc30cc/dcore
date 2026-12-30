package app.core.feature.profile

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.CardLayout
import app.core.feature.card.tinted
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.ui.components.GrowingField
import app.core.ui.components.keepTyped
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Motion
import app.core.ui.theme.Tint
import kotlinx.coroutines.delay

/**
 * An answer while it is written, on the very card others will read it on:
 * [tint]'s ground, the quote's mark and the page's large words. How much
 * room is left is said only once there is little of it. TalkBack reads the
 * field by its [question].
 */
@Composable
internal fun AnswerField(question: String, value: String, onValueChange: (String) -> Unit, maxLength: Int, tint: Tint, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val t = AppTheme.template
    val style = t.type.quote.copy(textDirection = TextDirection.Content)
    GrowingField(
        value = value,
        onValueChange = { next -> onValueChange(keepTyped(next, value, maxLength)) },
        enabled = enabled,
        textStyle = style.copy(color = t.colors.text),
        cursorBrush = SolidColor(tint.ink),
        over = CardLayout.pad,
        modifier = modifier.fillMaxWidth().semantics { contentDescription = question },
        decorationBox = { words ->
            Box(Modifier.fillMaxWidth().heightIn(min = AnswerLayout.high).tinted(tint, RoundedCornerShape(t.radii.xl))) {
                Icon(
                    AppIcons.Quote,
                    contentDescription = null,
                    tint = tint.ink.copy(alpha = CardLayout.QUOTE_ALPHA),
                    modifier = Modifier.align(Alignment.BottomEnd).padding(AnswerLayout.quotePad).size(CardLayout.quote),
                )
                Column(Modifier.fillMaxWidth().padding(CardLayout.pad)) {
                    Box(Modifier.fillMaxWidth()) {
                        if (value.isEmpty()) Text(brandString(R.string.edit_answer_placeholder), style = t.type.quote, color = tint.ink)
                        words()
                    }
                }
                RoomLeft(value.length, maxLength, Modifier.align(Alignment.BottomStart).padding(horizontal = CardLayout.pad, vertical = AnswerLayout.countPad))
            }
        },
    )
}

/** Whether [length] of [max] leaves so little room that how much it is is worth saying. */
internal fun littleRoom(length: Int, max: Int): Boolean = length >= max * AnswerLayout.NEAR

/** «۱۳۸ / ۱۵۰», near the limit only; red past it (a text from under an older, longer one). */
@Composable
private fun RoomLeft(length: Int, max: Int, modifier: Modifier) {
    val t = AppTheme.template
    AnimatedVisibility(littleRoom(length, max), modifier, enter = fadeIn(tween(Motion.SHORT_MS)), exit = fadeOut(tween(Motion.SHORT_MS))) {
        Text(Numerals.digits("$length / $max", screenLanguage()), style = t.type.caption, color = if (length > max) t.colors.error else t.colors.text2)
    }
}

/** Ready to type once the sheet it is in has come up, where there is [nothing] to read first. */
@Composable
internal fun Modifier.typedFirst(nothing: Boolean): Modifier {
    val focus = remember { FocusRequester() }
    LaunchedEffect(focus) {
        if (nothing) {
            delay(AnswerLayout.SHEET_UP_MS)
            focus.requestFocus()
        }
    }
    return focusRequester(focus)
}

private object AnswerLayout {
    val high = 148.dp
    val quotePad = 14.dp
    val countPad = 14.dp

    /** The share of the room that is used when the count shows. */
    const val NEAR = 0.8f
    const val SHEET_UP_MS = 320L
}
