package app.core.feature.paywall

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.GenericShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.ui.components.passingLight
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.outerShadow
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/** A medal's measures, as shares of its width. */
private object MedalLayout {
    const val ring = 0.405f
    const val face = 0.375f
    const val dots = 0.44f
    const val dot = 0.0085f
    const val icon = 0.4f
}

/**
 * A medal of [metal] with [icon] engraved in it: a scalloped edge that
 * turns the light, a beaded rim, a polished face, a slow gleam across it
 * and a glow of its own around. Decoration: it says nothing.
 */
@Composable
internal fun Medal(metal: Metal, icon: ImageVector, size: Dp, modifier: Modifier = Modifier) {
    Box(
        modifier
            .size(size)
            .drawBehind {
                val reach = this.size.width
                drawCircle(Brush.radialGradient(0f to metal.light.copy(alpha = 0.55f), 0.55f to metal.mid.copy(alpha = 0.26f), 1f to metal.mid.copy(alpha = 0f), center = center, radius = reach), radius = reach)
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .fillMaxSize()
                .outerShadow(Scallop, listOf(ShadowLayer(0.dp, size * 0.08f, size * 0.18f, 0.dp, Color(0xFF14062E).copy(alpha = 0.42f))))
                .clip(Scallop)
                .struck(metal)
                .passingLight(every = GLEAM_EVERY_MS, first = GLEAM_FIRST_MS, strength = 0.55f),
        )
        val mark = size * MedalLayout.icon
        // The engraving's lower lip catches the light; the mark itself lies in the shade above it.
        Icon(icon, contentDescription = null, tint = if (metal.mark == Color.White) metal.deep.copy(alpha = 0.55f) else metal.light.copy(alpha = 0.8f), modifier = Modifier.offset(y = size * 0.014f).size(mark))
        Icon(icon, contentDescription = null, tint = metal.mark, modifier = Modifier.size(mark))
    }
}

/** The relief of a medal: its turned edge, the beads, the rim and the face with its gloss. */
private fun Modifier.struck(metal: Metal): Modifier = drawWithCache {
    val w = size.width
    val c = Offset(w / 2f, size.height / 2f)
    val edge = Brush.sweepGradient(
        listOf(metal.light, metal.mid, metal.deep, metal.mid, metal.light, metal.mid, metal.deep, metal.mid, metal.light),
        c,
    )
    val rim = Brush.linearGradient(0f to metal.deep, 0.5f to metal.mid, 1f to metal.light, start = Offset(w * 0.2f, w * 0.1f), end = Offset(w * 0.8f, w * 0.9f))
    val face = Brush.linearGradient(0f to metal.light, 0.42f to metal.mid, 1f to metal.deep, start = Offset(w * 0.24f, w * 0.12f), end = Offset(w * 0.8f, w * 0.92f))
    val radius = w * MedalLayout.face
    val disc = Path().apply { addOval(Rect(c, radius)) }
    val gloss = Brush.verticalGradient(0f to Color.White.copy(alpha = 0.6f), 1f to Color.White.copy(alpha = 0.04f), startY = c.y - radius, endY = c.y + radius * 0.1f)
    onDrawBehind {
        drawRect(edge)
        repeat(BEADS) { i ->
            val a = 2f * PI.toFloat() * i / BEADS
            drawCircle(Color.White.copy(alpha = 0.5f), w * MedalLayout.dot, Offset(c.x + cos(a) * w * MedalLayout.dots, c.y + sin(a) * w * MedalLayout.dots))
        }
        drawCircle(rim, w * MedalLayout.ring, c)
        drawCircle(face, radius, c)
        clipPath(disc) { drawOval(gloss, Offset(c.x - radius * 1.1f, c.y - radius * 1.42f), Size(radius * 2.2f, radius * 1.62f)) }
        drawCircle(Color.White.copy(alpha = 0.35f), radius, c, style = Stroke(w * 0.008f))
    }
}

/** The medal's outline: a circle with [LOBES] soft waves. */
private val Scallop = GenericShape { size, _ ->
    val r = size.width / 2f
    for (step in 0..SCALLOP_STEPS) {
        val a = 2f * PI.toFloat() * step / SCALLOP_STEPS
        val reach = r * (1f - WAVE + WAVE * cos(a * LOBES))
        val x = r + cos(a) * reach
        val y = r + sin(a) * reach
        if (step == 0) moveTo(x, y) else lineTo(x, y)
    }
    close()
}

/** [Medal] that turns over when it is given another metal or mark, and shows the new one from behind; asked back halfway, it turns back. */
@Composable
internal fun TurningMedal(metal: Metal, icon: ImageVector, size: Dp, modifier: Modifier = Modifier) {
    val reduced = LocalReducedMotion.current
    val turn = remember { Animatable(0f) }
    var shown by remember { mutableStateOf(metal to icon) }
    LaunchedEffect(metal, icon) {
        val next = metal to icon
        if (next != shown) {
            if (!reduced) turn.animateTo(90f, tween(Motion.SHORT_MS, easing = Motion.EmphasizedAccelerate))
            shown = next
            if (!reduced) turn.snapTo(-90f)
        }
        turn.animateTo(0f, spring(dampingRatio = 0.5f, stiffness = 260f))
    }
    Medal(
        shown.first,
        shown.second,
        size,
        modifier.graphicsLayer {
            rotationY = turn.value
            cameraDistance = 16f * density
        },
    )
}

private const val BEADS = 40
private const val LOBES = 16
private const val WAVE = 0.022f
private const val SCALLOP_STEPS = 320
private const val GLEAM_EVERY_MS = 5_600
private const val GLEAM_FIRST_MS = 1_100
