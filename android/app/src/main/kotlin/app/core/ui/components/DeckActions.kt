package app.core.ui.components

import app.core.i18n.brandString
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DeckActionTokens
import app.core.ui.theme.Space
import app.core.ui.theme.insetShadow
import app.core.ui.theme.outerShadow
import androidx.compose.runtime.getValue
import androidx.compose.ui.graphics.lerp
import androidx.compose.animation.core.animateFloatAsState
import app.core.ui.theme.LocalBlur

/** What can be done with the person on the card; pass, message and like are the row under it. */
enum class DeckAction { Rewind, Pass, SuperLike, Like, Boost, Message }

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
 * One deck action at its size: like is `--like-fill` with `--on-like` and
 * `--glow-like` (the only glow); super like `--super-fill` with a 1.5 dp
 * `--super-line` and `--super-icon`; rewind, pass and boost `--act-fill`
 * (blurred over [backdrop] where glass is on) with a 1 dp `--act-line`,
 * `--act-icon` (boost: `--boost-icon`, `--primary` while [active]). Neon
 * puts them on the photo, white on the page with `--act-shadow`; the tokens
 * carry the difference. [highlight] (0 to 1) grows it a little.
 */
@Composable
fun DeckActionButton(
    action: DeckAction,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    backdrop: GlassBackdrop? = null,
    enabled: Boolean = true,
    active: Boolean = false,
    highlight: () -> Float = { 0f },
    description: String? = null,
    /** Another size than the action's own. */
    size: Dp? = null,
    /** It rests on a photo: clear glass with white icons, whatever the template. */
    clear: Boolean = false,
) {
    val t = AppTheme.template
    val c = t.colors
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed && enabled, if (action == DeckAction.Like) 0.90f else 0.94f)
    val (own, icon, label) = when (action) {
        DeckAction.Rewind -> Triple(DeckActionTokens.rewind, AppIcons.Rewind, R.string.ui_rewind)
        DeckAction.Pass -> Triple(DeckActionTokens.pass, AppIcons.Close, R.string.ui_pass)
        DeckAction.SuperLike -> Triple(DeckActionTokens.superLike, AppIcons.Star, R.string.ui_super_like)
        DeckAction.Like -> Triple(DeckActionTokens.like, AppIcons.Heart, R.string.ui_like)
        DeckAction.Boost -> Triple(DeckActionTokens.boost, AppIcons.Bolt, R.string.ui_boost)
        DeckAction.Message -> Triple(DeckActionTokens.message, AppIcons.Message, R.string.request_write_to)
    }
    val spoken = description ?: brandString(label)
    val side = size ?: own
    val iconSize = if (side >= 80.dp) 36.dp else if (side >= 68.dp) 30.dp else 24.dp
    // Neon's own actions are glass already.
    val glassy = clear && c.actFill.alpha == 1f
    val solid by animateFloatAsState(if (glassy) 0f else 1f, label = "glass")
    val painted: Color = when (action) {
        DeckAction.Like -> c.onLike
        DeckAction.SuperLike -> c.superIcon
        DeckAction.Boost -> if (active) c.primary else c.boostIcon
        DeckAction.Message -> c.primary
        DeckAction.Rewind, DeckAction.Pass -> c.actIcon
    }
    val tint = lerp(c.onPhoto, painted, solid)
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
        when {
            solid < 1f -> GlassBox(CircleShape, GlassStyle.photoAction(if (action == DeckAction.Like) c.primary else null, solid), Modifier.size(side), backdrop, allowed = LocalBlur.current) {}
            action == DeckAction.Like -> Box(
                Modifier
                    .size(side)
                    .likeGlow(CircleShape)
                    .background(t.paints.likeFill, CircleShape)
                    .insetShadow(CircleShape, t.shadows.btnHighlight),
            )
            action == DeckAction.SuperLike -> Box(
                Modifier
                    .size(side)
                    .outerShadow(CircleShape, t.shadows.actShadow)
                    .background(c.superFill, CircleShape)
                    .border(1.5.dp, c.superLine, CircleShape),
            )
            else -> GlassBox(CircleShape, GlassStyle.deckAction(), Modifier.size(side), backdrop) {}
        }
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(iconSize))
    }
}
