package app.core.feature.places

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.inset
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.places.Places
import app.core.places.Province
import app.core.places.Town
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion

/** The sign of a province's row: its own shape on the app's soft tile, as large as fits there. */
@Composable
internal fun ProvinceTile(province: Province, modifier: Modifier = Modifier, size: Dp = ArtLayout.tile) {
    val tint = AppTheme.template.tints.violet
    Spacer(
        modifier
            .size(size)
            .background(tint.fill, RoundedCornerShape(size * ArtLayout.TILE_CORNER))
            .drawWithCache {
                val own = province.bounds
                val by = this.size.width * ArtLayout.TILE_SHAPE / maxOf(own.width, own.height)
                onDrawBehind {
                    translate(this.size.width / 2f - own.center.x * by, this.size.height / 2f - own.center.y * by) {
                        scale(by, by, Offset.Zero) { drawPath(province.shape, tint.ink) }
                    }
                }
            },
    )
}

/**
 * The country with one province [lit] in the app's own colours, and a dot
 * where [pin] lies in it. The province comes forward as its page opens; with
 * reduced motion it is simply there. A picture only: a screen reader hears
 * the province's name beside it.
 */
@Composable
internal fun CountryMap(places: Places, lit: Province, pin: Town?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val land = if (t.dark) t.colors.surface3 else lerp(t.colors.surface3, t.colors.lineStrong, ArtLayout.LAND)
    val border = t.colors.surfaceSheet
    val glow = t.tints.rose.ink
    val still = LocalReducedMotion.current
    val shown = remember(lit) { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(shown) { shown.animateTo(1f, Motion.cardSpring()) }
    val middle = Offset(lit.bounds.center.x / places.map.width, lit.bounds.center.y / places.map.height)
    // The lit one again, from its own corner: its colours run over it and not over the country.
    val own = remember(lit) { Path().apply { addPath(lit.shape, -lit.bounds.topLeft) } }
    Box(modifier.aspectRatio(places.map.width / places.map.height).clearAndSetSemantics {}) {
        Spacer(
            Modifier.matchParentSize().drawWithCache {
                val by = size.width / places.map.width
                val line = Stroke(ArtLayout.border.toPx() / by, join = StrokeJoin.Round)
                onDrawBehind {
                    scale(by, by, Offset.Zero) {
                        places.provinces.forEach { drawPath(it.shape, land) }
                        places.provinces.forEach { drawPath(it.shape, border, style = line) }
                    }
                }
            },
        )
        Spacer(
            Modifier
                .matchParentSize()
                .graphicsLayer {
                    val now = lerp(ArtLayout.FROM, 1f, shown.value)
                    scaleX = now
                    scaleY = now
                    alpha = shown.value.coerceIn(0f, 1f)
                    transformOrigin = TransformOrigin(middle.x, middle.y)
                }
                .drawWithCache {
                    val by = size.width / places.map.width
                    val at = lit.bounds
                    val halo = maxOf(at.width, at.height) * ArtLayout.HALO
                    val shine = Brush.radialGradient(listOf(glow.copy(alpha = if (t.dark) 0.42f else 0.2f), glow.copy(alpha = 0f)), center = at.center, radius = halo)
                    val line = Stroke(ArtLayout.border.toPx() / by, join = StrokeJoin.Round)
                    onDrawBehind {
                        scale(by, by, Offset.Zero) {
                            drawCircle(shine, radius = halo, center = at.center)
                            inset(at.left, at.top, size.width - at.right, size.height - at.bottom) { drawPath(own, t.paints.likeFill) }
                            drawPath(lit.shape, border, style = line)
                            if (pin != null) {
                                drawCircle(Color.White, ArtLayout.pin.toPx() / by, pin.at)
                                drawCircle(t.colors.like, ArtLayout.pinHeart.toPx() / by, pin.at)
                            }
                        }
                    }
                },
        )
    }
}

private object ArtLayout {
    val tile = 44.dp
    const val TILE_CORNER = 0.34f
    /** How much of the tile the shape takes. */
    const val TILE_SHAPE = 0.62f
    const val LAND = 0.36f
    val border = 1.dp
    const val FROM = 0.8f
    const val HALO = 1.1f
    val pin = 3.5.dp
    val pinHeart = 1.75.dp
}
