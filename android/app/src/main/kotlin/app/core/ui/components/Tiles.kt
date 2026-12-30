package app.core.ui.components

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Tint

/** An icon on a soft tile of its own [tint] (`--tint-*`): a benefit, a counter, a row of the settings. */
@Composable
fun IconTile(icon: ImageVector, tint: Tint, modifier: Modifier = Modifier, size: Dp = 40.dp) {
    Box(modifier.size(size).background(tint.fill, RoundedCornerShape(size * 0.34f)), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(size * 0.54f))
    }
}

/** The app's one heart: white on its own gradient (`--like-fill`), with a white [ring] around it where it lies on photos. */
@Composable
fun HeartSeal(size: Dp, modifier: Modifier = Modifier, ring: Dp = 0.dp) {
    val t = AppTheme.template
    Box(
        modifier
            .size(size)
            .then(if (ring > 0.dp) Modifier.background(Color.White, CircleShape).padding(ring) else Modifier)
            .background(t.paints.likeFill, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(AppIcons.Heart, contentDescription = null, tint = t.colors.onLike, modifier = Modifier.size((size - ring * 2) * 0.5f))
    }
}

/** A count that rolls to its next [value]: up when it grows, down when it falls. [text] is the value as shown («۱۲»). */
@Composable
fun RollingNumber(value: Int, text: String, style: TextStyle, color: Color, modifier: Modifier = Modifier) {
    if (LocalReducedMotion.current) {
        Text(text, style = style, color = color, maxLines = 1, modifier = modifier)
        return
    }
    AnimatedContent(
        targetState = value to text,
        transitionSpec = {
            val up = if (targetState.first >= initialState.first) 1 else -1
            (slideInVertically(tween(Motion.LONG_MS, easing = Motion.EmphasizedDecelerate)) { it * up / 2 } + fadeIn(tween(Motion.MEDIUM_MS)))
                .togetherWith(slideOutVertically(tween(Motion.SHORT_MS)) { -it * up / 2 } + fadeOut(tween(Motion.SHORT_MS)))
                .using(SizeTransform(clip = false))
        },
        contentKey = { it.first },
        label = "count",
        modifier = modifier,
    ) { (_, shown) -> Text(shown, style = style, color = color, maxLines = 1) }
}
