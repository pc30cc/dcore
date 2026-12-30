package app.core.feature.requests

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.TemplateColors
import app.core.ui.theme.Templates
import app.core.ui.theme.outerShadow

/**
 * The white capsule a first message is written in, over a photo's glass and
 * on the match's own ground: the field and, at its end, the violet send,
 * asleep until there is something to send. White with dark ink in every
 * template, because the template's page never lies under it.
 *
 * A longer text grows it upwards to [maxLines] with the corners of its one
 * line, the send kept at its foot; past that, or where the keyboard leaves
 * less room, the text scrolls inside it. [enabled] false keeps the words
 * and takes no more of them ([sending]: they are on their way).
 */
@Composable
fun WriteCapsule(
    text: String,
    onText: (String) -> Unit,
    onSend: () -> Unit,
    placeholder: String,
    sendLabel: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    sending: Boolean = false,
    maxLines: Int = CapsuleLayout.LINES,
) {
    val t = AppTheme.template
    val ink = paperInk()
    val shape = RoundedCornerShape(CapsuleLayout.height / 2)
    val grow = if (LocalReducedMotion.current) snap<IntSize>() else spring(dampingRatio = 0.9f, stiffness = 700f)
    // The words with their caret. What is put in from outside (an opener) is written on from its end; words cut at
    // the longest a message may be leave the caret where it was.
    var typed by remember { mutableStateOf(TextFieldValue(text, TextRange(text.length))) }
    val value = if (typed.text.startsWith(text)) typed.copy(text = text) else TextFieldValue(text, TextRange(text.length))
    SideEffect { typed = value }
    BasicTextField(
        value = value,
        onValueChange = {
            typed = it
            if (it.text != text) onText(it.text)
        },
        enabled = enabled && !sending,
        maxLines = maxLines,
        textStyle = t.type.field.copy(color = ink.text, textDirection = TextDirection.Content),
        cursorBrush = SolidColor(ink.caret),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        modifier = modifier
            .fillMaxWidth()
            .outerShadow(shape, CapsuleLayout.shadow)
            .clip(shape)
            .background(Color.White)
            // From its foot: the send stays where it is while a new line opens over it.
            .animateContentSize(grow, Alignment.BottomStart)
            .semantics { contentDescription = placeholder },
        decorationBox = { field ->
            Row(
                Modifier
                    .fillMaxWidth()
                    .heightIn(min = CapsuleLayout.height)
                    .padding(start = CapsuleLayout.start, end = CapsuleLayout.inset, top = CapsuleLayout.inset, bottom = CapsuleLayout.inset),
                verticalAlignment = Alignment.Bottom,
            ) {
                Box(
                    Modifier.weight(1f).heightIn(min = CapsuleLayout.target).padding(vertical = CapsuleLayout.textInset),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    if (text.isEmpty()) {
                        BasicText(
                            placeholder,
                            style = t.type.fieldPlaceholder.copy(color = ink.text3),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            autoSize = TextAutoSize.StepBased(minFontSize = 12.sp, maxFontSize = t.type.fieldPlaceholder.fontSize, stepSize = 0.5.sp),
                        )
                    }
                    field()
                }
                SendDisc(awake = enabled && text.isNotBlank(), sending = sending, label = sendLabel, onSend = onSend)
            }
        },
    )
}

/** The send: pale with violet ink while there is nothing to send, then it pops into the violet of a sent message. */
@Composable
private fun SendDisc(awake: Boolean, sending: Boolean, label: String, onSend: () -> Unit) {
    val t = AppTheme.template
    val ink = paperInk()
    val reduced = LocalReducedMotion.current
    val busy = brandString(R.string.ui_loading)
    val wake by animateFloatAsState(
        targetValue = if (awake || sending) 1f else 0f,
        animationSpec = if (reduced) tween(Motion.REDUCED_MS) else Motion.likeRelease(),
        label = "wake",
    )
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val press = pressScale(pressed && awake, 0.9f)
    val fill = t.paints.bubbleOut
    val asleep = ink.primaryTint
    Box(
        Modifier
            .size(CapsuleLayout.target)
            .clickable(interactionSource = interaction, indication = null, enabled = awake && !sending, role = Role.Button, onClick = onSend)
            .semantics {
                contentDescription = label
                if (sending) stateDescription = busy
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .size(CapsuleLayout.disc)
                .graphicsLayer {
                    val s = press.value * if (reduced) 1f else lerp(CapsuleLayout.ASLEEP, 1f, wake)
                    scaleX = s
                    scaleY = s
                }
                .drawBehind {
                    drawCircle(asleep)
                    drawCircle(fill, alpha = wake.coerceIn(0f, 1f))
                },
            contentAlignment = Alignment.Center,
        ) {
            if (sending) {
                CircularProgressIndicator(
                    color = t.colors.onBubbleOut,
                    trackColor = t.colors.onBubbleOut.copy(alpha = 0.3f),
                    strokeWidth = 2.5.dp,
                    modifier = Modifier.size(CapsuleLayout.icon),
                )
            } else {
                val on = awake
                Icon(AppIcons.Forward, contentDescription = null, tint = if (on) t.colors.onBubbleOut else ink.primary.copy(alpha = 0.62f), modifier = Modifier.size(CapsuleLayout.icon))
            }
        }
    }
}

/** Ink on white paper, in every template: the light template's own. */
@Composable
internal fun paperInk(): TemplateColors = remember { Templates.of(Templates.WHITE).colors }

private object CapsuleLayout {
    val height = 56.dp
    val start = 22.dp
    val inset = 4.dp
    val textInset = 10.dp

    /** What is touched, and the disc seen inside it. */
    val target = 48.dp
    val disc = 44.dp
    val icon = 22.dp
    const val ASLEEP = 0.88f
    const val LINES = 4
    val shadow = listOf(ShadowLayer(0.dp, 10.dp, 28.dp, (-8).dp, Color(0x59120626)))
}
