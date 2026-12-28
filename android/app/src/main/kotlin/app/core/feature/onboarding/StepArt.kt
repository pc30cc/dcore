package app.core.feature.onboarding

import androidx.annotation.DrawableRes
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.ui.components.PhotoScrimBottom
import app.core.ui.components.choiceFrame
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import kotlin.math.PI
import kotlin.math.sin
import kotlin.random.Random

/**
 * The picture a sign-up step opens with (owner, 2026-12-28), and the room
 * the rest of the step needs ([content], its title included): the picture
 * takes what is left of the page, up to [max], and is not drawn when that is
 * too little to be worth it, so it never pushes a step's answers off the
 * screen. The pictures are made for this app by a model (Z-Image Turbo,
 * Apache 2.0); the people in them are nobody.
 */
internal data class StepArt(@param:DrawableRes val picture: Int, val content: Dp, val max: Dp = ArtLayout.max) {
    fun height(room: Dp): Dp = (room - content).coerceAtMost(max).let { if (it < ArtLayout.min) 0.dp else it }
}

/** The picture over a step's title: it springs in on a soft light and then floats. Says nothing to a screen reader. */
@Composable
internal fun StepPicture(art: StepArt, room: Dp) {
    val height by animateDpAsState(art.height(room), label = "stepArt")
    if (height <= 0.dp) return
    val still = LocalReducedMotion.current
    val t = AppTheme.template
    val entered = remember { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(Unit) { entered.animateTo(1f, spring(dampingRatio = 0.55f, stiffness = Spring.StiffnessLow)) }
    val clock = if (still) {
        remember { mutableFloatStateOf(0f) }
    } else {
        rememberInfiniteTransition(label = "stepArt").animateFloat(0f, 1f, infiniteRepeatable(tween(FLOAT_MS, easing = LinearEasing)), label = "float")
    }
    val tint = t.colors.primary.copy(alpha = if (t.dark) 0.30f else 0.14f)
    Box(Modifier.fillMaxWidth().height(height).clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val radius = size.height * 0.62f
            drawCircle(Brush.radialGradient(listOf(tint, tint.copy(alpha = 0f)), center = center, radius = radius), radius, center)
        }
        Image(
            painterResource(art.picture),
            contentDescription = null,
            contentScale = ContentScale.Fit,
            modifier = Modifier.fillMaxHeight().padding(bottom = ArtLayout.gap).graphicsLayer {
                val wave = sin(clock.value * 2 * PI).toFloat()
                scaleX = 0.6f + 0.4f * entered.value
                scaleY = scaleX
                alpha = (entered.value * 2f).coerceIn(0f, 1f)
                translationY = wave * ArtLayout.float.toPx()
                rotationZ = wave * FLOAT_TILT
            },
        )
    }
}

/**
 * One answer as a picture: a photo filling the card with the label on it
 * ([photo]), or an object over its label. Chosen, it takes the template's
 * selected frame, a tick, and comes a little forward.
 */
@Composable
internal fun PictureChoice(@DrawableRes picture: Int, label: String, selected: Boolean, modifier: Modifier, photo: Boolean, onClick: () -> Unit) {
    val t = AppTheme.template
    val haptics = LocalHapticFeedback.current
    val shape = RoundedCornerShape(t.radii.card)
    val scale by animateFloatAsState(if (selected) 1f else 0.97f, spring(dampingRatio = 0.5f, stiffness = Spring.StiffnessMediumLow), label = "chosen")
    Box(
        modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .then(if (photo) Modifier.background(t.colors.photoPlaceholder) else Modifier.choiceFrame(selected, shape))
            .selectable(selected = selected, role = Role.RadioButton) {
                haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                onClick()
            },
    ) {
        if (photo) {
            Image(painterResource(picture), contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            PhotoScrimBottom(Modifier.align(Alignment.BottomCenter).fillMaxHeight(0.5f))
            Text(
                label,
                style = t.type.h2,
                color = t.colors.onPhoto,
                textAlign = TextAlign.Center,
                modifier = Modifier.align(Alignment.BottomCenter).padding(ArtLayout.cardPad),
            )
            if (selected) Box(Modifier.fillMaxSize().border(ArtLayout.ring, t.colors.primary, shape))
        } else {
            Column(Modifier.fillMaxSize().padding(ArtLayout.cardPad), horizontalAlignment = Alignment.CenterHorizontally) {
                Image(painterResource(picture), contentDescription = null, contentScale = ContentScale.Fit, modifier = Modifier.weight(1f).fillMaxWidth())
                Text(label, style = t.type.h3, color = t.colors.text, textAlign = TextAlign.Center, modifier = Modifier.padding(top = ArtLayout.labelTop))
            }
        }
        if (selected) Tick()
    }
}

@Composable
private fun BoxScope.Tick() {
    val c = AppTheme.template.colors
    Box(
        Modifier.align(Alignment.TopEnd).padding(ArtLayout.tickInset).size(ArtLayout.tick).background(c.primary, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(AppIcons.Check, contentDescription = null, tint = c.onPrimary, modifier = Modifier.size(ArtLayout.tickIcon))
    }
}

/** Paper falling once over the finished sign-up, in the accent and gold. Nothing with reduced motion. */
@Composable
internal fun Confetti(modifier: Modifier = Modifier) {
    if (LocalReducedMotion.current) return
    val accent = AppTheme.template.colors.primary
    val colors = remember(accent) { listOf(accent, accent.copy(alpha = 0.55f), Color(0xFFF5B83D), Color(0xFFFFD9C7)) }
    val pieces = remember { Random(7).let { r -> List(PIECES) { Piece(r.nextFloat(), r.nextFloat(), r.nextFloat(), r.nextFloat()) } } }
    val fall = remember { Animatable(0f) }
    LaunchedEffect(Unit) { fall.animateTo(1f, tween(FALL_MS, easing = LinearEasing)) }
    Canvas(modifier.fillMaxSize().clearAndSetSemantics {}) {
        if (fall.value >= 1f) return@Canvas
        pieces.forEachIndexed { index, p ->
            // Each starts in its own turn during the first third and is through the page by the end.
            val at = ((fall.value - p.delay * 0.35f) / (0.45f + p.speed * 0.2f)).coerceIn(0f, 1f)
            if (at <= 0f || at >= 1f) return@forEachIndexed
            val w = (7 + p.size * 6).dp.toPx()
            val x = size.width * p.x + sin((at * 2 + p.delay) * 2 * PI).toFloat() * 18.dp.toPx()
            val y = -w + (size.height + 2 * w) * at
            rotate(at * 720f * (if (index % 2 == 0) 1 else -1), Offset(x, y)) {
                val color = colors[index % colors.size]
                val fade = ((1f - at) * 4f).coerceAtMost(1f) * color.alpha
                if (index % 3 == 0) {
                    drawCircle(color, w / 2.6f, Offset(x, y), alpha = fade)
                } else {
                    drawRect(color, Offset(x - w / 2, y - w / 4), Size(w, w / 2), alpha = fade)
                }
            }
        }
    }
}

private class Piece(val x: Float, val delay: Float, val speed: Float, val size: Float)

private const val PIECES = 90
private const val FALL_MS = 4_200
private const val FLOAT_MS = 5_000
private const val FLOAT_TILT = 1.5f

internal object ArtLayout {
    val min = 84.dp
    val max = 190.dp
    /** The location step has nothing but its picture. */
    val maxAlone = 300.dp
    val float = 4.dp
    val gap = 14.dp
    val cardPad = 14.dp
    val labelTop = 6.dp
    val ring = 3.dp
    val tickInset = 10.dp
    val tick = 28.dp
    val tickIcon = 18.dp
    /** The picture cards on the design's phone ([designHeight] tall): the two people side by side, everyone under them, an object. */
    val person = 380.dp
    val people = 250.dp
    val everyone = 200.dp
    val goal = 220.dp
    val designHeight = 900.dp
}
