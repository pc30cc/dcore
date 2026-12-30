package app.core.feature.hide

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import app.core.feature.settings.PageIcons
import app.core.ui.components.SpotArt
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Tint
import kotlinx.coroutines.delay

/**
 * The page's picture, built as the app's others are ([SpotArt]): somebody on
 * their card, and a soft curtain beside them. It says how things stand: it
 * hangs open while the list is empty or not known yet, and is drawn half
 * over them once somebody is on it ([hidden] of them; null until that is
 * known), parting and closing again for every one more. With reduced motion
 * it simply hangs where it belongs.
 */
@Composable
internal fun HideArt(height: Dp, modifier: Modifier = Modifier, hidden: Int? = null) {
    val t = AppTheme.template
    val still = LocalReducedMotion.current
    val drawn = remember { Animatable(CurtainShape.gathered) }
    var before by remember { mutableStateOf<Int?>(null) }
    LaunchedEffect(hidden, still) {
        val known = before
        before = hidden
        val now = hidden ?: 0
        val rest = if (now > 0) CurtainShape.over else CurtainShape.gathered
        if (still) {
            drawn.snapTo(rest)
            return@LaunchedEffect
        }
        // The page comes first, and what moves on it after.
        if (known == null) delay(Motion.MEDIUM_MS.toLong())
        if (known != null && known in 1..<now) drawn.animateTo(CurtainShape.parted, tween(Motion.MEDIUM_MS, easing = Motion.Standard))
        drawn.animateTo(rest, tween(CurtainShape.MS, easing = Motion.EmphasizedDecelerate))
    }
    Box(modifier, contentAlignment = Alignment.Center) {
        SpotArt(AppIcons.Person, t.tints.violet, near = PageIcons.EyeOff, nearTint = t.tints.rose, far = AppIcons.Lock, farTint = t.tints.mint, height = height)
        Box(
            Modifier
                .size(height * CurtainShape.card)
                .graphicsLayer { rotationZ = CurtainShape.turn }
                .drawBehind { curtain(t.tints.violet, if (t.dark) t.colors.surface3 else t.colors.surface1, drawn.value) },
        )
    }
}

/**
 * The rod over the card and the cloth on it, drawn [over] this much of the
 * card's width from the side its words begin at. The other end of the rod
 * stops short of the eye that floats there.
 */
private fun DrawScope.curtain(tint: Tint, card: Color, over: Float) {
    // Drawn for a page that is read from right to left.
    if (layoutDirection == LayoutDirection.Ltr) scale(-1f, 1f) { cloth(tint, card, over) } else cloth(tint, card, over)
}

private fun DrawScope.cloth(tint: Tint, card: Color, over: Float) {
    val side = size.width
    val rod = side * CurtainShape.rod
    val from = side * (1f + CurtainShape.past)
    val width = side * (over + CurtainShape.past)
    val edge = from - width
    val bottom = side * CurtainShape.bottom
    val fold = width / CurtainShape.FOLDS
    val shape = Path().apply {
        moveTo(from, rod)
        lineTo(edge, rod)
        lineTo(edge, bottom)
        repeat(CurtainShape.FOLDS) { i ->
            val x = edge + fold * i
            quadraticTo(x + fold / 2f, bottom + side * CurtainShape.hem, x + fold, bottom)
        }
        close()
    }
    // What hangs in front of the card throws a little shade on it.
    val corner = CornerRadius(side * CurtainShape.corner)
    clipPath(Path().apply { addRoundRect(RoundRect(0f, 0f, side, side, corner)) }) {
        val reach = side * CurtainShape.reach
        drawRect(
            Brush.horizontalGradient(listOf(Color.Transparent, tint.ink.copy(alpha = CurtainShape.THROWN)), startX = edge - reach, endX = edge),
            topLeft = Offset(edge - reach, 0f),
            size = Size(reach, side),
        )
    }
    // Each fold is lit from the side the light comes from.
    val light = tint.ink.copy(alpha = CurtainShape.LIGHT).compositeOver(card)
    val shade = tint.ink.copy(alpha = CurtainShape.SHADE).compositeOver(card)
    drawPath(
        shape,
        Brush.horizontalGradient(0f to light, 0.7f to shade, 1f to light, startX = edge, endX = edge + fold, tileMode = TileMode.Repeated),
        alpha = CurtainShape.CLOTH,
    )
    val line = side * CurtainShape.line
    drawLine(tint.ink, Offset(side * CurtainShape.open, rod), Offset(from + line, rod), line, StrokeCap.Round)
}

/** The curtain as shares of the card it hangs before ([SpotArt] draws the card at this share of the picture, with this corner, turned so). */
private object CurtainShape {
    const val card = 0.42f
    const val corner = 0.34f
    const val turn = -5f

    /** The rod over the card's top, how far it and the cloth reach past the card, and where its bare end stops. */
    const val rod = -0.12f
    const val past = 0.1f
    const val open = 0.06f
    const val bottom = 1.02f
    const val hem = 0.07f
    const val line = 0.045f
    const val FOLDS = 4

    /** How far it is drawn: with nobody on the list, with somebody, and while one more goes behind it. */
    const val gathered = 0.1f
    const val over = 0.52f
    const val parted = 0.26f

    /** How much of the ink is in the cloth where the light falls and where it does not, and how little is seen through it. */
    const val LIGHT = 0.2f
    const val SHADE = 0.42f
    const val CLOTH = 0.93f

    /** The shade it throws on the card, and how far that reaches. */
    const val THROWN = 0.14f
    const val reach = 0.1f
    const val MS = 900
}
