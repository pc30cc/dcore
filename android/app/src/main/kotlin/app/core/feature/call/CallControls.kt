package app.core.feature.call

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.vectorResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.LiquidStyle
import app.core.ui.components.liquidGlass
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin

/** How a round button of a call looks; the same in every template. */
internal enum class DiscLook {
    /** At rest, or off: clear, with a hairline and a white icon. */
    Quiet,

    /** The same over a moving picture: dark, so its icon reads on whatever passes under it. */
    Smoke,

    /** What it names is on: white with a dark icon. */
    On,

    /** Hang up, refuse: red. */
    End,

    /** Answer: green. */
    Answer,
}

/**
 * A round button of a call, [size] wide and never under a 48 dp target.
 * TalkBack hears [label] once; with [switchOn] it is a switch under a name
 * that does not change ("Microphone, switch, off"), and [onClickLabel] is
 * what a double tap is said to do. One that is not [enabled] keeps its place
 * and pales. [turn] tilts the icon, read as it is drawn.
 */
@Composable
internal fun CallDisc(
    icon: ImageVector,
    label: String,
    tag: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    look: DiscLook = DiscLook.Quiet,
    size: Dp = ControlLayout.disc,
    enabled: Boolean = true,
    switchOn: Boolean? = null,
    onClickLabel: String? = null,
    turn: (() -> Float)? = null,
) {
    val c = AppTheme.template.colors
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed && enabled, ControlLayout.PRESSED)
    val haptics = rememberHaptics()
    val press = {
        haptics(if (switchOn != null) Touch.Select else Touch.Tap)
        onClick()
    }
    Box(
        modifier
            .size(maxOf(size, ControlLayout.target))
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                alpha = if (enabled) 1f else ControlLayout.PALE
            }
            .clip(CircleShape)
            .then(
                if (switchOn != null) {
                    Modifier.toggleable(value = switchOn, interactionSource = interaction, indication = null, enabled = enabled, role = Role.Switch, onValueChange = { press() })
                } else {
                    Modifier.clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button, onClickLabel = onClickLabel, onClick = press)
                },
            )
            .semantics { contentDescription = label }
            .testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        val ground = when (look) {
            DiscLook.Quiet -> Modifier.background(Color.White.copy(alpha = ControlLayout.QUIET), CircleShape).border(1.dp, Color.White.copy(alpha = ControlLayout.QUIET_LINE), CircleShape)
            DiscLook.Smoke -> Modifier.background(ControlLayout.smoke, CircleShape).border(1.dp, Color.White.copy(alpha = ControlLayout.QUIET_LINE), CircleShape)
            DiscLook.On -> Modifier.background(c.callBtnOnFill, CircleShape)
            DiscLook.End -> Modifier.background(c.callEnd, CircleShape)
            DiscLook.Answer -> Modifier.background(ControlLayout.answer, CircleShape)
        }
        Box(Modifier.size(size).then(ground), contentAlignment = Alignment.Center) {
            Icon(
                icon,
                contentDescription = null,
                tint = if (look == DiscLook.On) c.onCallBtnOn else c.onPhoto,
                modifier = Modifier
                    .size(if (size >= ControlLayout.end) ControlLayout.iconLarge else ControlLayout.icon)
                    .then(if (turn != null) Modifier.graphicsLayer { rotationZ = turn() } else Modifier),
            )
        }
    }
}

/** One place of the capsule: a button and the word under it, which TalkBack does not hear (the button has its own name). */
internal class CallControl(val word: String, val button: @Composable (size: Dp) -> Unit)

/**
 * The buttons of a call that is on, in one capsule of glass: the red one in
 * the very middle, whatever stands beside it, and an equal half on each side
 * shared by [before] and [after] (start to end). A null keeps its place
 * empty. Narrow phones get smaller buttons, each still a 48 dp target; the
 * red one keeps its size. A tap between two buttons is nobody's.
 */
@Composable
internal fun CallCapsule(before: List<CallControl?>, end: CallControl, after: List<CallControl?>, backdrop: GlassBackdrop?, modifier: Modifier = Modifier) {
    BoxWithConstraints(modifier.widthIn(max = ControlLayout.capsuleMax).fillMaxWidth(), contentAlignment = Alignment.Center) {
        val middle = ControlLayout.end + ControlLayout.gap * 2
        val half = (maxWidth - ControlLayout.capsuleInset * 2 - middle) / 2
        val place = half / maxOf(before.size, after.size, 1)
        val disc = (place - ControlLayout.gap).coerceIn(ControlLayout.least, ControlLayout.disc)
        val word = oneSize((before + end + after).mapNotNull { it?.word }, place)
        Row(
            Modifier
                .fillMaxWidth()
                .testTag(CallTags.CAPSULE)
                .liquidGlass(RoundedCornerShape(ControlLayout.capsuleCorner), ControlLayout.glass, backdrop)
                .pointerInput(Unit) {}
                .padding(horizontal = ControlLayout.capsuleInset)
                .padding(top = ControlLayout.capsuleTop, bottom = ControlLayout.capsuleBottom),
        ) {
            before.forEach { Place(it, half / before.size, disc, word) }
            Place(end, middle, ControlLayout.end, word)
            after.forEach { Place(it, half / after.size, disc, word) }
        }
    }
}

@Composable
private fun Place(control: CallControl?, width: Dp, disc: Dp, word: TextUnit) {
    if (control == null) {
        Box(Modifier.width(width))
    } else {
        Worded(control.word, width, ControlLayout.end, word) { control.button(disc) }
    }
}

/** [button] in the middle of a line [height] high, with [word] under it, [size] large, in a place [width] wide. */
@Composable
private fun Worded(word: String, width: Dp, height: Dp, size: TextUnit, button: @Composable () -> Unit) {
    val t = AppTheme.template
    Column(Modifier.width(width), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.height(height), contentAlignment = Alignment.Center) { button() }
        SideBySide {
            Text(
                word,
                style = t.type.caption,
                fontSize = size,
                color = t.colors.onPhoto,
                textAlign = TextAlign.Center,
                maxLines = 1,
                softWrap = false,
                modifier = Modifier.padding(top = ControlLayout.wordTop).clearAndSetSemantics {},
            )
        }
    }
}

/** The caption's size, or less where the longest of [words] would not fit in [width]: words side by side are of one size. */
@Composable
private fun oneSize(words: List<String>, width: Dp): TextUnit {
    var size = TextUnit.Unspecified
    SideBySide {
        val style = AppTheme.template.type.caption
        val measurer = rememberTextMeasurer()
        val density = LocalDensity.current
        size = remember(words, width, density, style) {
            val room = with(density) { (width - ControlLayout.wordGap).toPx() }
            val longest = words.maxOf { measurer.measure(it, style, softWrap = false, maxLines = 1).size.width }
            if (longest <= room) style.fontSize else style.fontSize * (room / longest)
        }
    }
    return size
}

/** Words that stand side by side have no room to grow with the largest text: they follow the phone's text size up to [ControlLayout.MOST_TEXT]. */
@Composable
internal fun SideBySide(content: @Composable () -> Unit) {
    val density = LocalDensity.current
    CompositionLocalProvider(LocalDensity provides Density(density.density, density.fontScale.coerceAtMost(ControlLayout.MOST_TEXT)), content = content)
}

/**
 * The buttons of a call ringing this phone: refuse on the left, answer on the
 * right in every language (the platform's own incoming call, so a thumb never
 * meets the other button in Persian), and between them, on a video call,
 * «فقط صدا». The answer's icon swings as a ringing phone does, by [beat].
 */
@Composable
internal fun IncomingCallButtons(video: Boolean, beat: CallBeat, onDecline: () -> Unit, onAnswer: () -> Unit, onAnswerVoiceOnly: () -> Unit) {
    val direction = LocalLayoutDirection.current
    val decline = brandString(R.string.call_action_decline)
    val voice = brandString(R.string.call_action_answer_audio_short)
    val answer = brandString(if (video) R.string.call_action_answer_video_short else R.string.call_action_answer)
    val word = oneSize(listOf(decline, voice, answer), ControlLayout.ringPlace)
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Row(
            Modifier.widthIn(max = ControlLayout.ringMax).fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.Bottom,
        ) {
            CompositionLocalProvider(LocalLayoutDirection provides direction) {
                Worded(decline, ControlLayout.ringPlace, ControlLayout.ring, word) {
                    CallDisc(AppIcons.PhoneDown, decline, CallTags.DECLINE, onDecline, look = DiscLook.End, size = ControlLayout.ring)
                }
                if (video) {
                    Worded(voice, ControlLayout.ringPlace, ControlLayout.ringSmall, word) {
                        CallDisc(AppIcons.Phone, brandString(R.string.call_action_answer_audio), CallTags.ANSWER_VOICE, onAnswerVoiceOnly, size = ControlLayout.ringSmall)
                    }
                }
                Worded(answer, ControlLayout.ringPlace, ControlLayout.ring, word) {
                    CallDisc(
                        icon = if (video) AppIcons.Video else AppIcons.Phone,
                        label = brandString(if (video) R.string.call_action_answer_video else R.string.call_action_answer),
                        tag = CallTags.ANSWER,
                        onClick = onAnswer,
                        look = DiscLook.Answer,
                        size = ControlLayout.ring,
                        turn = { swing(beat.time) },
                    )
                }
            }
        }
    }
}

/** How far a ringing phone leans at [time] seconds: a few swings that die down, then a rest, over and over. */
internal fun swing(time: Float): Float {
    val since = time % ControlLayout.SWING_EVERY_S
    return ControlLayout.SWING * exp(-since / ControlLayout.SWING_DIES_S) * sin(since * ControlLayout.SWING_HZ * 2f * PI.toFloat())
}

/** Where the sound goes, as an icon. */
@Composable
internal fun routeIcon(route: AudioRoute?): ImageVector = when (route) {
    AudioRoute.Speaker -> AppIcons.Speaker
    AudioRoute.Wired -> ImageVector.vectorResource(R.drawable.ic_call_headset)
    is AudioRoute.Bluetooth -> ImageVector.vectorResource(R.drawable.ic_call_bluetooth)
    AudioRoute.Earpiece, null -> ImageVector.vectorResource(R.drawable.ic_call_handset)
}

/** The buttons' numbers. */
internal object ControlLayout {
    val target = 48.dp
    val least = 44.dp
    val disc = 56.dp
    val end = 72.dp
    val gap = 4.dp
    val icon = 24.dp
    val iconLarge = 30.dp
    const val PRESSED = 0.94f
    const val PALE = 0.4f

    /** A clear button on the capsule's smoke, and its hairline. */
    const val QUIET = 0.17f
    const val QUIET_LINE = 0.2f
    val smoke = Color(0x7A100E16)

    /** Go, in every template: a white icon on it stands out 3.4 to 1. */
    val answer = Color(0xFF1E9E5A)

    val capsuleMax = 440.dp
    val capsuleInset = 8.dp
    val capsuleTop = 12.dp
    val capsuleBottom = 12.dp
    val capsuleCorner = 44.dp
    val wordTop = 5.dp
    val wordGap = 4.dp
    const val MOST_TEXT = 1.3f

    /** The capsule: smoked glass, dark enough for its words over any photo. */
    val glass = LiquidStyle(
        fill = Color(0x57100E16),
        solid = Color(0x8F100E16),
        blur = 16.dp,
        bend = 18.dp,
        strength = 30.dp,
        rim = Color.White.copy(alpha = 0.42f),
        shadow = listOf(ShadowLayer(0.dp, 14.dp, 34.dp, (-8).dp, Color.Black.copy(alpha = 0.3f))),
    )

    /** The ring's buttons, the place each has, and how wide the three may stand. */
    val ring = 76.dp
    val ringSmall = 60.dp
    val ringPlace = 92.dp
    val ringMax = 340.dp

    /** The answer's swing: how far, how often a second, how soon it dies down and how often it comes back. */
    const val SWING = 17f
    const val SWING_HZ = 3.2f
    const val SWING_DIES_S = 0.42f
    const val SWING_EVERY_S = 2.4f
}
