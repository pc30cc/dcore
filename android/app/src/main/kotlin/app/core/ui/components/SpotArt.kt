package app.core.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Tint

/**
 * A spot illustration made of the app's own icons: [icon] on a card over a
 * large soft disc of its [tint], and two small shapes floating beside it.
 * It stands where a page has something to say and no person to show: a
 * failure, no connection, a pause. A screen reader hears the words under
 * it, never the picture. The shapes hang still with reduced motion.
 */
@Composable
fun SpotArt(
    icon: ImageVector,
    tint: Tint,
    modifier: Modifier = Modifier,
    near: ImageVector = AppIcons.Heart,
    nearTint: Tint = AppTheme.template.tints.rose,
    far: ImageVector = AppIcons.Sparkle,
    farTint: Tint = AppTheme.template.tints.violet,
    height: Dp = spotHeight(),
) {
    val t = AppTheme.template
    val drift = slowDrift(FLOAT_MS)
    Box(
        modifier
            .size(height * SpotLayout.wide, height)
            .clearAndSetSemantics {}
            .drawBehind {
                val middle = Offset(size.width / 2f, size.height / 2f)
                val disc = size.height * SpotLayout.disc / 2f
                drawCircle(
                    Brush.verticalGradient(listOf(tint.fill, tint.fill.copy(alpha = 0.42f)), startY = middle.y - disc, endY = middle.y + disc),
                    disc,
                    middle,
                )
                drawCircle(tint.ink.copy(alpha = 0.16f), size.height / 2f - 1.dp.toPx(), middle, style = Stroke(1.5.dp.toPx()))
                // Two crumbs on the ring, so the picture is not a target.
                drawCircle(farTint.ink.copy(alpha = 0.55f), size.height * 0.022f, middle + Offset(-size.height * 0.47f, size.height * 0.17f))
                drawCircle(nearTint.ink.copy(alpha = 0.45f), size.height * 0.016f, middle + Offset(size.height * 0.3f, size.height * 0.4f))
            },
        contentAlignment = Alignment.Center,
    ) {
        val card = height * SpotLayout.card
        Shape(icon, tint, card, RoundedCornerShape(card * 0.34f), turn = -5f, onCard = true)
        Box(Modifier.offset(x = height * 0.36f, y = height * -0.28f).graphicsLayer { translationY = (drift.value - 0.5f) * SpotLayout.float.toPx() }) {
            Shape(near, nearTint, height * SpotLayout.near, RoundedCornerShape(height * SpotLayout.near * 0.36f), turn = 12f)
        }
        Box(Modifier.offset(x = height * -0.4f, y = height * 0.24f).graphicsLayer { translationY = (0.5f - drift.value) * SpotLayout.float.toPx() }) {
            Shape(far, farTint, height * SpotLayout.far, CircleShape, turn = -8f)
        }
    }
}

/** One piece of the picture: its icon on a card of the page's own surface ([onCard]) or of its tint. */
@Composable
private fun BoxScope.Shape(icon: ImageVector, tint: Tint, size: Dp, shape: Shape, turn: Float, onCard: Boolean = false) {
    val t = AppTheme.template
    Box(
        Modifier
            .align(Alignment.Center)
            .size(size)
            .graphicsLayer { rotationZ = turn }
            .then(
                if (onCard) {
                    Modifier.raised(shape).background(if (t.dark) t.colors.surface3 else t.colors.surface1, shape)
                } else {
                    Modifier.background(t.colors.bg, shape).background(tint.fill, shape)
                },
            ),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(size * 0.5f))
    }
}

/** No connection: the broken signal, and a message and a heart that wait for it. */
@Composable
fun OfflineArt(modifier: Modifier = Modifier) {
    val tints = AppTheme.template.tints
    SpotArt(AppIcons.WifiOff, tints.sky, modifier, near = AppIcons.MessageSolid, nearTint = tints.violet, far = AppIcons.Heart, farTint = tints.rose)
}

/** Something went wrong on the way: a compass that looks for its north. */
@Composable
fun FailedArt(modifier: Modifier = Modifier) {
    val tints = AppTheme.template.tints
    SpotArt(AppIcons.Compass, tints.sand, modifier, near = AppIcons.Sparkle, nearTint = tints.violet, far = AppIcons.Heart, farTint = tints.rose)
}

/** The picture's height: about a fifth of the phone's, so its words and the button under them fit a short one too. */
@Composable
fun spotHeight(): Dp {
    val window = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.height.toDp() }
    return (window * SpotLayout.share).coerceIn(SpotLayout.least, SpotLayout.most)
}

/** The parts of the picture as shares of its height. */
private object SpotLayout {
    const val share = 0.21f
    val least = 112.dp
    val most = 192.dp
    const val wide = 1.24f
    const val disc = 0.8f
    const val card = 0.42f
    const val near = 0.21f
    const val far = 0.19f
    val float = 7.dp
}

private const val FLOAT_MS = 3_400
