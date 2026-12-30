package app.core.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.ui.icons.AppIcons

/**
 * Someone who may not be seen yet: a soft figure against the light, out of
 * focus, under a rose and violet wash, with a lock of glass on it ([lock],
 * 0 for none). All of it is drawn here from one colour ([tone], what the
 * server gives in place of a photo) and [seed], which only sets neighbours
 * apart: nothing of the real person is in it, and nothing pretends to be.
 */
@Composable
fun LockedPerson(tone: Color, seed: Int, modifier: Modifier = Modifier, lock: Dp = 44.dp, icon: ImageVector = AppIcons.Lock, shine: Boolean = false) {
    Box(modifier.clipToBounds(), contentAlignment = Alignment.Center) {
        Box(
            Modifier
                .fillMaxSize()
                .drawWithCache {
                    val looks = LOOKS[seed.mod(LOOKS.size)]
                    val ground = Brush.linearGradient(0f to lerp(tone, Color.White, 0.34f), 0.52f to tone, 1f to lerp(tone, NIGHT, 0.5f), start = Offset(size.width * looks.light, 0f), end = Offset(size.width * (1f - looks.light), size.height))
                    val wash = Brush.verticalGradient(0f to VIOLET.copy(alpha = 0.26f), 0.55f to ROSE.copy(alpha = 0.2f), 1f to VIOLET_DEEP.copy(alpha = 0.55f))
                    val halo = soft(Color.White.copy(alpha = 0.42f), 0f)
                    val body = soft(lerp(tone, looks.cloth, 0.66f), 0.62f)
                    val hair = soft(lerp(tone, HAIR, 0.74f), 0.56f)
                    val face = soft(lerp(tone, SKIN, 0.7f), 0.5f)
                    onDrawBehind {
                        val w = size.width
                        val h = size.height
                        // The figure keeps its proportions in a tall tile and in a round face alike.
                        val unit = minOf(w, h * 0.86f)
                        val x = w * looks.x
                        val y = h * 0.4f
                        drawRect(ground)
                        spot(halo, x, y - unit * 0.06f, unit * 0.78f, unit * 0.78f)
                        spot(body, x, y + unit * 0.82f, unit * 0.62f, unit * 0.52f)
                        spot(hair, x, y + unit * looks.hairDrop, unit * 0.31f, unit * looks.hairLength)
                        spot(face, x, y, unit * 0.185f, unit * 0.225f)
                        drawRect(wash)
                    }
                }
                .then(if (shine) Modifier.passingLight(every = SHINE_EVERY_MS, first = seed.mod(5) * SHINE_STEP_MS, strength = 0.22f) else Modifier),
        )
        if (lock > 0.dp) {
            GlassBox(CircleShape, LOCK_GLASS, Modifier.size(lock)) {
                Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(lock * 0.5f))
            }
        }
    }
}

/** A round spot of [color] of radius 1, solid up to [core] of it and gone at its edge. */
private fun soft(color: Color, core: Float): Brush = Brush.radialGradient(
    0f to color,
    core to color,
    core + (1f - core) * 0.5f to color.copy(alpha = color.alpha * 0.42f),
    1f to color.copy(alpha = 0f),
    center = Offset.Zero,
    radius = 1f,
)

private fun DrawScope.spot(brush: Brush, x: Float, y: Float, rx: Float, ry: Float) = withTransform({
    translate(x, y)
    scale(rx, ry, Offset.Zero)
}) { drawCircle(brush, radius = 1f, center = Offset.Zero) }

/** What sets one figure apart from the next: where it stands, its hair, its clothes and where the light comes from. */
private class Look(val x: Float, val hairDrop: Float, val hairLength: Float, val cloth: Color, val light: Float)

private val LOOKS = listOf(
    Look(0.5f, 0.06f, 0.4f, Color(0xFF6A2B8F), 0.1f),
    Look(0.44f, 0.12f, 0.48f, Color(0xFFB8406F), 0.8f),
    Look(0.55f, 0.01f, 0.34f, Color(0xFF3B3E86), 0.3f),
    Look(0.5f, 0.15f, 0.52f, Color(0xFFD9A26B), 0.95f),
    Look(0.46f, 0.05f, 0.38f, Color(0xFF2F6E77), 0.2f),
    Look(0.56f, 0.13f, 0.46f, Color(0xFFE6DCE8), 0.6f),
)

private val NIGHT = Color(0xFF2B1450)
private val HAIR = Color(0xFF1D0F24)
private val SKIN = Color(0xFFFFD9C2)
private val VIOLET = Color(0xFF7A4BFF)
private val VIOLET_DEEP = Color(0xFF3A1784)
private val ROSE = Color(0xFFF2578F)
private const val SHINE_EVERY_MS = 5_200
private const val SHINE_STEP_MS = 640

private val LOCK_GLASS = GlassStyle(fill = Color.White.copy(alpha = 0.24f), fallback = Color.White.copy(alpha = 0.24f), blur = 0.dp, stroke = Color.White.copy(alpha = 0.55f))
