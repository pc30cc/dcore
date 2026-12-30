package app.core.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.lerp
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.CssLinearGradient
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * The app's festive ground, in the colours of what is paid for
 * (`--money-fill`): four large soft lights drifting over a deep violet, with
 * a breath of film grain. It lies behind the moments that matter (the
 * plans, a match, a purchase) under white words; never behind a list.
 * It stands still with reduced motion and on phones too weak to blur.
 */
@Composable
fun Modifier.aurora(): Modifier {
    val t = AppTheme.template
    val moving = LocalBlur.current && !LocalReducedMotion.current
    val time: State<Float> = if (moving) {
        rememberInfiniteTransition(label = "aurora")
            .animateFloat(0f, 1f, infiniteRepeatable(tween(DRIFT_MS, easing = LinearEasing), RepeatMode.Restart), label = "drift")
    } else {
        remember { mutableFloatStateOf(0f) }
    }
    val colors = remember(t) { auroraColors(t) }
    return clipToBounds()
        .drawWithCache {
            val lights = colors.lights.map { c ->
                // Eased, so a light has no edge.
                Brush.radialGradient(
                    0f to c,
                    0.3f to c.copy(alpha = c.alpha * 0.78f),
                    0.6f to c.copy(alpha = c.alpha * 0.34f),
                    0.82f to c.copy(alpha = c.alpha * 0.09f),
                    1f to c.copy(alpha = 0f),
                    center = Offset.Zero,
                    radius = 1f,
                )
            }
            val reach = maxOf(size.width, size.height * 0.8f)
            onDrawBehind {
                drawRect(colors.ground)
                val turn = time.value * 2f * PI.toFloat()
                LIGHTS.forEachIndexed { i, light ->
                    val x = size.width * (light.x + DRIFT * sin(turn * light.speed + i))
                    val y = size.height * (light.y + DRIFT * cos(turn * light.speed + i * 1.7f))
                    val r = reach * light.reach
                    withTransform({
                        translate(x, y)
                        scale(r, r, Offset.Zero)
                    }) { drawCircle(lights[i], radius = 1f, center = Offset.Zero) }
                }
            }
        }
        .filmGrain(GRAIN)
}

/** [aurora]'s ground and its four lights. */
internal class AuroraColors(val ground: Color, val lights: List<Color>)

internal fun auroraColors(t: AppTemplate): AuroraColors {
    val stops = when (val fill = t.paints.moneyFill) {
        is CssLinearGradient -> fill.colors
        is SolidColor -> List(3) { fill.value }
        else -> List(3) { t.colors.primary }
    }
    val (start, mid, end) = Triple(stops.first(), stops[stops.size / 2], stops.last())
    return if (t.dark) {
        AuroraColors(
            lerp(start, Color.Black, 0.66f),
            listOf(start.copy(alpha = 0.72f), mid.copy(alpha = 0.62f), end.copy(alpha = 0.66f), lerp(start, Color.Black, 0.3f).copy(alpha = 0.8f)),
        )
    } else {
        AuroraColors(
            lerp(start, Color.Black, 0.14f),
            listOf(lerp(start, Color.White, 0.14f), mid.copy(alpha = 0.92f), lerp(end, Color(0xFFFF7E6B), 0.38f).copy(alpha = 0.9f), lerp(start, Color.Black, 0.2f)),
        )
    }
}

/** A light's place and reach as shares of the box, and how many rounds it goes in one drift. */
private class Light(val x: Float, val y: Float, val reach: Float, val speed: Float)

private val LIGHTS = listOf(
    Light(0.08f, 0.12f, 0.72f, 1f),
    Light(0.96f, 0.02f, 0.78f, 2f),
    Light(0.9f, 1.02f, 0.86f, 1f),
    Light(0.02f, 0.98f, 0.62f, 2f),
)
private const val DRIFT = 0.055f
private const val DRIFT_MS = 26_000
private const val GRAIN = 0.05f
