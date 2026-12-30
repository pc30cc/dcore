package app.core.feature.card

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.media.VoicePlayback
import app.core.model.ProfilePrompt
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Contrast
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion

/**
 * A voice answer as a player: the question, the length, a large play and a
 * wave of its own, which fills as it is heard, and the heart that likes
 * exactly this. [playback] while it is this answer that is heard or fetched.
 */
@Composable
internal fun VoiceCard(question: String?, prompt: ProfilePrompt, number: (Int) -> String, playback: VoicePlayback?, onPlay: () -> Unit, onLike: (() -> Unit)?) {
    val levels = rememberWave(prompt.promptId)
    val played = rememberPlayed(playback)
    VoiceFrame(
        question = question ?: brandString(R.string.profile_view_voice),
        levels = { levels },
        played = { played.value },
        end = voiceTime(playback, prompt.audioMs, number),
        player = { PlayDisc(playback, played, levels, onPlay) },
        corner = { if (onLike != null) LikeHeart(brandString(R.string.ui_like_answer), onLike) },
    )
}

/**
 * One's own recording as others will hear it, in the sheet it is made in:
 * the same player under [title], with the wave of the voice itself
 * ([levels]).
 */
@Composable
internal fun RecordingCard(title: String, levels: List<Float>, durationMs: Int?, number: (Int) -> String, playback: VoicePlayback?, enabled: Boolean, onPlay: () -> Unit) {
    val played = rememberPlayed(playback)
    VoiceFrame(
        question = title,
        levels = { levels },
        played = { played.value },
        end = voiceTime(playback, durationMs, number),
        player = { PlayDisc(playback, played, levels, onPlay, enabled) },
        corner = {},
    )
}

/** How much of a voice is heard. The player tells its place a few times a second; between two of them it goes on at the same pace, and back to the start it is there at once. */
@Composable
private fun rememberPlayed(playback: VoicePlayback?): State<Float> {
    val going = playback?.playing == true && !LocalReducedMotion.current
    return animateFloatAsState(playback?.progress ?: 0f, if (going) tween(VoiceLayout.STEP_MS, easing = LinearEasing) else snap(), label = "played")
}

/**
 * A voice on the app's violet: its question with its length across from it,
 * then what plays it, its wave ([levels] read as it is drawn, [played] of it
 * heard, 0 to 1) and at the [corner] what can be done with it; [below] them
 * a line of its own.
 */
@Composable
internal fun VoiceFrame(
    question: String,
    levels: () -> List<Float>,
    played: () -> Float,
    modifier: Modifier = Modifier,
    end: String? = null,
    below: String? = null,
    player: @Composable () -> Unit,
    corner: @Composable () -> Unit,
) {
    val t = AppTheme.template
    Column(
        modifier
            .fillMaxWidth()
            .background(rememberVoiceFill(), RoundedCornerShape(t.radii.xl))
            .padding(start = CardLayout.pad, end = CardLayout.pad, top = VoiceLayout.top, bottom = VoiceLayout.bottom),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(VoiceLayout.gap)) {
            Text(question, style = t.type.section, color = Color.White, modifier = Modifier.weight(1f))
            if (end != null) Text(end, style = t.type.section, color = Color.White)
        }
        Row(Modifier.padding(top = VoiceLayout.waveTop), horizontalArrangement = Arrangement.spacedBy(VoiceLayout.gap), verticalAlignment = Alignment.CenterVertically) {
            player()
            VoiceWave(levels, played, Modifier.weight(1f))
            corner()
        }
        if (below != null) Text(below, style = t.type.captionStrong, color = Color.White, modifier = Modifier.padding(top = VoiceLayout.belowTop))
    }
}

/** The violet every voice on a profile has, its recording too: as dark as white words need. */
@Composable
internal fun rememberVoiceFill(): Brush {
    val c = AppTheme.template.colors
    return remember(c) { Brush.linearGradient(listOf(c.iconGrad1, c.iconGrad2).map { Contrast.ensure(it, listOf(Color.White), Contrast.AA, toward = Color.Black) }) }
}

/** The wave drawn for the voice that answers question [prompt]: the same one wherever it is shown. */
@Composable
internal fun rememberWave(prompt: Int): List<Float> = remember(prompt) { waveLevels(prompt, WAVE_BARS) }

/** The large play as a picture, where a tap anywhere on the card opens what plays it. */
@Composable
internal fun PlaySign() {
    Box(Modifier.size(VoiceLayout.play).background(Color.White, CircleShape), contentAlignment = Alignment.Center) {
        Icon(AppIcons.Play, contentDescription = null, tint = AppTheme.template.colors.iconGrad1, modifier = Modifier.size(VoiceLayout.sign))
    }
}

/** Where it is while it is heard, its whole length at rest: «۰:۲۳». */
private fun voiceTime(playback: VoicePlayback?, durationMs: Int?, number: (Int) -> String): String {
    val ms = if (playback != null && (playback.playing || playback.positionMs > 0)) playback.positionMs else (durationMs ?: 0).toLong() + 999
    val seconds = (ms / 1000).toInt()
    return "${number(seconds / 60)}:${number(seconds % 60).padStart(2, number(0).first())}"
}

/** The large play: white with a violet sign, a ring that beats with the voice while it is heard. */
@Composable
private fun PlayDisc(playback: VoicePlayback?, played: State<Float>, levels: List<Float>, onPlay: () -> Unit, enabled: Boolean = true) {
    val c = AppTheme.template.colors
    val playing = playback?.playing == true
    val label = brandString(if (playing) R.string.chat_voice_pause else R.string.profile_view_play)
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed, 0.92f)
    val calm = LocalReducedMotion.current
    val beat = animateFloatAsState(if (playing && !calm) 1f else 0f, tween(Motion.MEDIUM_MS), label = "beat")
    Box(
        Modifier
            .size(VoiceLayout.play)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .drawBehind {
                if (beat.value > 0f) {
                    val loud = levels[(played.value * levels.size).toInt().coerceIn(0, levels.lastIndex)]
                    drawCircle(Color.White.copy(alpha = 0.28f * beat.value), radius = size.minDimension / 2f + VoiceLayout.ring.toPx() * loud * beat.value)
                }
                drawCircle(Color.White)
            }
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button, onClick = onPlay)
            .clearAndSetSemantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        if (playback?.loading == true) {
            CircularProgressIndicator(color = c.iconGrad1, strokeWidth = 2.5.dp, modifier = Modifier.size(VoiceLayout.sign))
        } else {
            AnimatedContent(
                playing,
                transitionSpec = { (scaleIn(tween(Motion.SHORT_MS), 0.6f) + fadeIn(tween(Motion.SHORT_MS))) togetherWith (scaleOut(tween(Motion.INSTANT_MS), 0.6f) + fadeOut(tween(Motion.INSTANT_MS))) },
                label = "sign",
            ) { on ->
                Icon(if (on) AppIcons.Pause else AppIcons.Play, contentDescription = null, tint = c.iconGrad1, modifier = Modifier.size(VoiceLayout.sign))
            }
        }
    }
}

/** The voice's wave, read from the start of the line: what is heard already is white, the rest waits under it. */
@Composable
private fun VoiceWave(levels: () -> List<Float>, played: () -> Float, modifier: Modifier) {
    Canvas(modifier.height(VoiceLayout.wave)) {
        val wave = levels()
        bars(wave, Color.White.copy(alpha = VoiceLayout.WAITING))
        val heard = size.width * played().coerceIn(0f, 1f)
        if (heard > 0f) {
            val rtl = layoutDirection == LayoutDirection.Rtl
            clipRect(left = if (rtl) size.width - heard else 0f, right = if (rtl) size.width else heard) { bars(wave, Color.White) }
        }
    }
}

private fun DrawScope.bars(levels: List<Float>, color: Color) {
    val step = size.width / levels.size
    val width = VoiceLayout.bar.toPx().coerceAtMost(step * 0.6f)
    val least = VoiceLayout.least.toPx()
    val rtl = layoutDirection == LayoutDirection.Rtl
    levels.forEachIndexed { i, level ->
        val height = least + (size.height - least) * level
        val left = step * (if (rtl) levels.size - 1 - i else i) + (step - width) / 2f
        drawRoundRect(color, Offset(left, (size.height - height) / 2f), Size(width, height), CornerRadius(width / 2f))
    }
}

/**
 * [bars] levels in 0..1 for a voice answer's waveform: an envelope that is
 * low at the ends (a breath before and after) times two slow waves whose
 * pace and phase come from [seed], plus a little grain, so two answers do
 * not look alike and none reads as a barcode.
 */
internal fun waveLevels(seed: Int, bars: Int): List<Float> {
    val random = kotlin.random.Random(seed)
    val slow = 1.6f + random.nextFloat() * 1.2f
    val fast = 4.5f + random.nextFloat() * 2.5f
    val p1 = random.nextFloat() * TWO_PI
    val p2 = random.nextFloat() * TWO_PI
    return List(bars) { i ->
        val x = (i + 0.5f) / bars
        val envelope = 0.25f + 0.75f * kotlin.math.sin(Math.PI.toFloat() * x)
        val motion = 0.55f + 0.28f * kotlin.math.sin(TWO_PI * slow * x + p1) + 0.17f * kotlin.math.sin(TWO_PI * fast * x + p2)
        val grain = (random.nextFloat() - 0.5f) * 0.16f
        (envelope * motion + grain).coerceIn(0f, 1f)
    }
}

private const val TWO_PI = (2 * Math.PI).toFloat()

/** The bars of a voice's wave. */
internal const val WAVE_BARS = 30

private object VoiceLayout {
    val top = 16.dp
    val bottom = 18.dp
    val gap = 14.dp
    val waveTop = 12.dp
    val belowTop = 10.dp
    val play = 56.dp
    val sign = 26.dp
    val ring = 9.dp
    val wave = 40.dp
    val bar = 3.dp
    val least = 5.dp
    const val WAITING = 0.42f

    /** The pace the player tells its place at. */
    const val STEP_MS = 120
}
