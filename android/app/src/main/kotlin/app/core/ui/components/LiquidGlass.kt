package app.core.ui.components

import android.os.Build
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.outerShadow
import com.kyant.backdrop.drawBackdrop
import com.kyant.backdrop.effects.blur
import com.kyant.backdrop.effects.colorControls
import com.kyant.backdrop.effects.lens
import com.kyant.backdrop.highlight.Highlight

/**
 * A recipe of liquid glass: a thick clear lens that lets what lies under it
 * through, softened ([blur]), a little more vivid ([saturation]) and bent
 * along its edge ([bend] deep, by [strength]; Android 13 and later), under
 * a tint ([fill] at [fillAlpha]) and a rim that catches the light ([rim]).
 * Where a phone may not blur (older, saving battery or short of memory) it
 * is [solid] instead, with the same shape, rim and shadow.
 */
@Immutable
data class LiquidStyle(
    val fill: Brush,
    val solid: Brush,
    val blur: Dp,
    val bend: Dp,
    val strength: Dp,
    val rim: Color,
    val fillAlpha: Float = 1f,
    val saturation: Float = 1.35f,
    val shadow: List<ShadowLayer> = emptyList(),
    /** Drawn under the glass where the page has clear parts of its own. */
    val ground: Color? = null,
) {
    constructor(fill: Color, solid: Color, blur: Dp, bend: Dp, strength: Dp, rim: Color, saturation: Float = 1.35f, shadow: List<ShadowLayer> = emptyList(), ground: Color? = null) :
        this(SolidColor(fill), SolidColor(solid), blur, bend, strength, rim, 1f, saturation, shadow, ground)
}

/** Whether liquid glass can be drawn here: the phone may blur ([LocalBlur]) and there is something under it. */
@Composable
internal fun liquid(backdrop: GlassBackdrop?): Boolean =
    backdrop != null && LocalBlur.current && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

/**
 * Draws this element as [style]'s glass over [backdrop], cut to [shape]
 * (round corners only: the light bends along them). Its content is drawn on
 * top, sharp.
 */
@Composable
fun Modifier.liquidGlass(shape: Shape, style: LiquidStyle, backdrop: GlassBackdrop?): Modifier {
    val base = outerShadow(shape, style.shadow)
    if (!liquid(backdrop)) {
        return base.clip(shape).drawBehind { drawRect(style.solid) }.rim(shape, style.rim)
    }
    val shapeOf = remember(shape) { { shape } }
    return base
        .drawBackdrop(
            backdrop = backdrop!!,
            shape = shapeOf,
            effects = {
                colorControls(saturation = style.saturation)
                blur(style.blur.toPx())
                lens(style.bend.toPx(), style.strength.toPx())
            },
            highlight = { Highlight.Default },
            shadow = null,
            onDrawBehind = { style.ground?.let { drawRect(it) } },
            onDrawSurface = { drawRect(style.fill, alpha = style.fillAlpha) },
        )
        .rim(shape, style.rim)
}

/**
 * A hairline inside the edge, bright where the light falls on it and, less,
 * where it leaves: from above on something long, from the top left on
 * something round.
 */
private fun Modifier.rim(shape: Shape, color: Color): Modifier = drawWithCache {
    val width = 1.dp.toPx()
    val inside = Size(size.width - width, size.height - width)
    val outline = shape.createOutline(inside, layoutDirection, this)
    val stops = arrayOf(0f to color, 0.42f to color.copy(alpha = color.alpha * 0.22f), 0.62f to color.copy(alpha = color.alpha * 0.16f), 1f to color.copy(alpha = color.alpha * 0.62f))
    val long = size.width > size.height * LONG
    val brush = if (long) Brush.verticalGradient(*stops) else Brush.linearGradient(*stops, start = Offset.Zero, end = Offset(size.width, size.height))
    onDrawWithContent {
        drawContent()
        translate(width / 2f, width / 2f) { drawOutline(outline, brush, style = Stroke(width)) }
    }
}

/** Wider than this many times its height, glass is lit from above. */
private const val LONG = 1.6f
