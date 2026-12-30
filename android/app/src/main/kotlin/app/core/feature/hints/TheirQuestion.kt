package app.core.feature.hints

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.QuoteCard
import app.core.feature.card.answerStyle
import app.core.feature.card.isolate
import app.core.feature.chat.WholeWords
import app.core.i18n.brandString
import app.core.ui.components.PrimaryButton
import app.core.ui.components.evenLines
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space

/**
 * «سؤال مهسا»: what the other asks whoever writes to them, at the head of
 * their thread, whole however long it is. [onAnswer] leads to the field; an
 * answer is an ordinary message, so once somebody wrote, or is writing, it
 * is only the card.
 */
@Composable
internal fun TheirQuestion(name: String, question: String, modifier: Modifier = Modifier, onAnswer: (() -> Unit)? = null) {
    val still = LocalReducedMotion.current
    val answer by rememberUpdatedState(onAnswer)
    QuoteCard(
        question = brandString(R.string.opener_of, isolate(name)),
        answer = question,
        tint = AppTheme.template.tints.rose,
        modifier = modifier,
        style = answerStyle(question).evenLines(),
        below = {
            AnimatedVisibility(
                onAnswer != null,
                enter = if (still) EnterTransition.None else expandVertically(tween(Motion.MEDIUM_MS)) + fadeIn(tween(Motion.MEDIUM_MS)),
                exit = if (still) ExitTransition.None else shrinkVertically(tween(Motion.MEDIUM_MS)) + fadeOut(tween(Motion.SHORT_MS)),
            ) { PrimaryButton(brandString(R.string.opener_answer), { answer?.invoke() }, Modifier.padding(top = Space.md), small = true) }
        },
        corner = {},
    )
}

/**
 * The same question over the field of a letter, on its glass: quoted as a
 * messenger quotes what one replies to. A tap leads into the field. Over the
 * keyboard of a [short] page it is its words alone: the sheet has said to
 * whom one writes, and the letter needs the room.
 */
@Composable
internal fun AskedLine(name: String, question: String, modifier: Modifier = Modifier, short: Boolean = false, enabled: Boolean = true, onAnswer: () -> Unit) {
    val t = AppTheme.template
    val spoken = brandString(R.string.opener_asks, isolate(name), question)
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(AskedLayout.corner))
            .background(Color.White.copy(alpha = AskedLayout.FILL))
            .clickable(enabled = enabled, onClickLabel = brandString(R.string.opener_answer), role = Role.Button, onClick = onAnswer)
            .clearAndSetSemantics { text = AnnotatedString(spoken) }
            .heightIn(min = Space.minTouch)
            .height(IntrinsicSize.Min),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.width(AskedLayout.bar).fillMaxHeight().background(t.paints.likeFill))
        Column(Modifier.padding(horizontal = AskedLayout.padH, vertical = AskedLayout.padV)) {
            if (!short) WholeWords(brandString(R.string.opener_of, isolate(name)), t.type.captionStrong, t.colors.onPhoto2)
            WholeWords(
                question,
                t.type.bodyStrong.copy(textDirection = TextDirection.Content).evenLines(),
                t.colors.onPhoto,
                lines = if (short) AskedLayout.SHORT_LINES else AskedLayout.LINES,
            )
        }
    }
}

private object AskedLayout {
    val corner = 16.dp
    val bar = 4.dp
    val padH = 14.dp
    val padV = 9.dp
    const val FILL = 0.12f

    /** Who answers a question has to have read it: as many as the longest takes, but on a small phone with large type. */
    const val LINES = 4
    const val SHORT_LINES = 2
}
