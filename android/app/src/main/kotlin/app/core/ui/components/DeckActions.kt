package app.core.ui.components

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DeckActionTokens
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.Space

/** What can be done with the person on the card; pass, message and like are the row under it. */
enum class DeckAction { Pass, SuperLike, Like, Message }

/**
 * The deck's action row: pass, writing to the person, like, from left to
 * right in every language (pass on the left, like on the right), so only
 * this row is laid out left to right inside a Persian screen. The message
 * is the largest of the three and in the middle. A super like is a drag up
 * or on the open profile; the rewind sits in the screen's header.
 *
 * [enabled] off (no card yet) dims the row. [progress] is the top card's
 * drag, -1 (pass) to 1 (like): the button under the finger's gesture grows
 * with it.
 */
@Composable
fun DeckActions(
    onPass: () -> Unit,
    onMessage: () -> Unit,
    onLike: () -> Unit,
    modifier: Modifier = Modifier,
    backdrop: GlassBackdrop? = null,
    enabled: Boolean = true,
    progress: () -> Float = { 0f },
    /** The row rests on a photo ([DeckActionButton]'s `clear`). */
    clear: Boolean = false,
) {
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Row(
            modifier = modifier.fillMaxWidth().padding(horizontal = Space.gutter).alpha(if (enabled) 1f else DISABLED_ALPHA),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            DeckActionButton(DeckAction.Pass, onPass, backdrop = backdrop, clear = clear, enabled = enabled, highlight = { (-progress()).coerceAtLeast(0f) })
            DeckActionButton(DeckAction.Message, onMessage, backdrop = backdrop, clear = clear, enabled = enabled)
            DeckActionButton(DeckAction.Like, onLike, backdrop = backdrop, clear = clear, enabled = enabled, highlight = { progress().coerceAtLeast(0f) })
        }
    }
}

private const val DISABLED_ALPHA = 0.45f

/** How much a pass or like button grows at a full drag toward it. */
private const val HIGHLIGHT_GROWTH = 0.12f

/**
 * One deck action at its size: a round lens of liquid glass
 * ([liquidGlass]) over the photo ([clear]). Pass is clear, the message in
 * the brand's violet, like in the heart's own gradient (`--like-fill`); all
 * three let the photo glow through and keep white icons. Off the photo
 * they turn solid: pass and super like on `--act-fill` with their own
 * icons, the message and like in their full colour. [highlight] (0 to 1)
 * grows it a little.
 */
@Composable
fun DeckActionButton(
    action: DeckAction,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    backdrop: GlassBackdrop? = null,
    enabled: Boolean = true,
    highlight: () -> Float = { 0f },
    description: String? = null,
    /** It rests on a photo: clear glass with white icons, whatever the template. */
    clear: Boolean = false,
) {
    val t = AppTheme.template
    val c = t.colors
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale by pressScale(pressed && enabled, if (action == DeckAction.Like) 0.90f else 0.94f)
    val (side, icon, label) = when (action) {
        DeckAction.Pass -> Triple(DeckActionTokens.pass, AppIcons.CloseBold, R.string.ui_pass)
        DeckAction.SuperLike -> Triple(DeckActionTokens.superLike, AppIcons.Star, R.string.ui_super_like)
        DeckAction.Like -> Triple(DeckActionTokens.like, AppIcons.Heart, R.string.ui_like)
        DeckAction.Message -> Triple(DeckActionTokens.message, AppIcons.MessageSolid, R.string.request_write_to)
    }
    val spoken = description ?: brandString(label)
    val iconSize = side * ICON_SHARE
    val solid by animateFloatAsState(if (clear) 0f else 1f, label = "glass")
    val lit = when (action) {
        DeckAction.Like -> t.paints.likeFill
        DeckAction.Message -> SolidColor(c.iconGrad1)
        else -> null
    }
    val glass = if (lit != null) {
        LiquidStyle(
            fill = lit,
            fillAlpha = lerp(LIT_ALPHA, 1f, solid),
            solid = lit,
            blur = DeckGlass.blur,
            bend = DeckGlass.bend,
            strength = DeckGlass.strength,
            rim = Color.White.copy(alpha = lerp(0.72f, 0.3f, solid)),
            shadow = DeckGlass.shadow,
        )
    } else {
        LiquidStyle(
            fill = lerp(Color.White.copy(alpha = 0.12f), if (c.actFill.alpha < 1f) c.surface3 else c.actFill, solid),
            solid = lerp(Color(0x7A100E16), if (c.actFill.alpha < 1f) c.surface3 else c.actFill, solid),
            blur = DeckGlass.blur,
            bend = DeckGlass.bend,
            strength = DeckGlass.strength,
            rim = lerp(Color.White.copy(alpha = 0.72f), c.actLine, solid),
            shadow = if (solid < 1f) DeckGlass.shadow else t.shadows.actShadow,
        )
    }
    val tint = when {
        lit != null -> Color.White
        action == DeckAction.SuperLike -> lerp(GOLD, c.superIcon, solid)
        else -> lerp(c.onPhoto, c.actIcon, solid)
    }
    Box(
        modifier = modifier
            .size(side)
            .graphicsLayer {
                val grow = 1f + HIGHLIGHT_GROWTH * highlight().coerceIn(0f, 1f)
                scaleX = scale * grow
                scaleY = scale * grow
            }
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button, onClick = onClick)
            // One node, its word and its role (the click's, on this same node): the glow and face under the like
            // and super like are drawing only, and as semantic children they made Compose split the word and the
            // role off onto children, leaving the clickable node without either for an accessibility service.
            .clearAndSetSemantics { contentDescription = spoken },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(side).liquidGlass(CircleShape, glass, backdrop.takeIf { solid < 1f }))
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(iconSize))
    }
}

/** An action's icon against its disc. */
private const val ICON_SHARE = 0.44f

/** How much of the message's and the like's colour lies over the photo. */
private const val LIT_ALPHA = 0.82f

/** The lens every action is cut from. */
private object DeckGlass {
    val blur = 6.dp
    val bend = 14.dp
    val strength = 26.dp
    val shadow = listOf(ShadowLayer(0.dp, 6.dp, 18.dp, 0.dp, Color.Black.copy(alpha = 0.24f)))
}

/** The super like's star on a photo. */
private val GOLD = Color(0xFFFFD166)
