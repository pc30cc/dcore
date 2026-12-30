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
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.center
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DeckActionTokens
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.Space
import app.core.ui.theme.insetShadow
import app.core.ui.theme.outerShadow
import androidx.compose.runtime.getValue
import androidx.compose.ui.graphics.lerp
import androidx.compose.animation.core.animateFloatAsState
import app.core.ui.theme.LocalBlur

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
 * One deck action at its size. On a light template the two that lead
 * somewhere are lit and polished wherever they lie ([jewel]): like from rose
 * into the brand's colour, the message in the brand's colour; pass and super
 * like are clear glass on a photo. The dark template keeps its own: like is
 * `--like-fill` with `--on-like` and `--glow-like`; super like `--super-fill` with a 1.5 dp
 * `--super-line` and `--super-icon`; pass `--act-fill` (blurred over
 * [backdrop] where glass is on) with a 1 dp `--act-line` and `--act-icon`;
 * the message the same in `--primary`. Neon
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
    highlight: () -> Float = { 0f },
    description: String? = null,
    /** It rests on a photo: clear glass with white icons, whatever the template. */
    clear: Boolean = false,
) {
    val t = AppTheme.template
    val c = t.colors
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed && enabled, if (action == DeckAction.Like) 0.90f else 0.94f)
    val (side, icon, label) = when (action) {
        DeckAction.Pass -> Triple(DeckActionTokens.pass, AppIcons.CloseBold, R.string.ui_pass)
        DeckAction.SuperLike -> Triple(DeckActionTokens.superLike, AppIcons.Star, R.string.ui_super_like)
        DeckAction.Like -> Triple(DeckActionTokens.like, AppIcons.Heart, R.string.ui_like)
        DeckAction.Message -> Triple(DeckActionTokens.message, AppIcons.MessageSolid, R.string.request_write_to)
    }
    val spoken = description ?: brandString(label)
    val iconSize = if (side >= 72.dp) 34.dp else if (side >= 68.dp) 32.dp else 26.dp
    // Neon's own actions are glass already.
    val own = c.actFill.alpha < 1f
    val glassy = clear && !own
    val lit = when (action) {
        DeckAction.Like -> listOf(ROSE_LIGHT, ROSE, c.primary)
        DeckAction.Message -> listOf(lerp(c.primary, Color.White, 0.36f), c.primary, lerp(c.primary, Color.Black, 0.22f))
        else -> null
    }.takeIf { !own }
    val solid by animateFloatAsState(if (glassy) 0f else 1f, label = "glass")
    val painted: Color = when (action) {
        DeckAction.Like -> c.onLike
        DeckAction.SuperLike -> c.superIcon
        DeckAction.Message -> c.primary
        DeckAction.Pass -> c.actIcon
    }
    val tint = when {
        lit != null -> if (action == DeckAction.Message) c.onPrimary else c.onPhoto
        action == DeckAction.SuperLike -> lerp(GOLD, painted, solid)
        else -> lerp(c.onPhoto, painted, solid)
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
        when {
            lit != null -> Box(Modifier.size(side).jewel(lit))
            solid < 1f -> GlassBox(CircleShape, GlassStyle.photoAction(solid, edge = 0.25f), Modifier.size(side).polish { 1f - solid }, backdrop, allowed = LocalBlur.current) {}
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

/** The like's rose on a light template, before it runs into the brand's colour, and the super like's star on a photo. */
private val ROSE_LIGHT = Color(0xFFFF6F9C)
private val ROSE = Color(0xFFE0389A)
private val GOLD = Color(0xFFFFD166)

/** A lit disc: [colors] from its top left to its bottom right, its own glow under it, and the [polish]. */
@Composable
private fun Modifier.jewel(colors: List<Color>): Modifier =
    outerShadow(CircleShape, listOf(ShadowLayer(0.dp, 8.dp, 20.dp, 0.dp, colors[1].copy(alpha = 0.45f))))
        .background(Brush.linearGradient(0f to colors[0], 0.5f to colors[1], 1f to colors[2]), CircleShape)
        .polish { 1f }

/** Light from above on a round button: a sheen on its top and an edge that catches it, both by [strength]. */
private fun Modifier.polish(strength: () -> Float): Modifier = drawWithCache {
    val sheen = Brush.radialGradient(
        listOf(Color.White.copy(alpha = 0.42f), Color.Transparent),
        center = Offset(size.width * 0.32f, size.height * 0.02f),
        radius = size.width * 0.62f,
    )
    val line = 1.4.dp.toPx()
    val edge = Brush.linearGradient(
        0f to Color.White.copy(alpha = 0.9f),
        0.45f to Color.White.copy(alpha = 0.18f),
        0.65f to Color.White.copy(alpha = 0.1f),
        1f to Color.White.copy(alpha = 0.5f),
    )
    onDrawWithContent {
        drawContent()
        val by = strength()
        if (by > 0f) {
            drawCircle(sheen, alpha = by)
            drawCircle(edge, radius = (size.minDimension - line) / 2f, center = size.center, alpha = by, style = Stroke(line))
        }
    }
}
