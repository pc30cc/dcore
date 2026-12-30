package app.core.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import app.core.ui.theme.brushTint
import kotlin.math.abs
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest

/** A badge on a tab: a count (`--badge-fill`, new likes), or a 9 dp `--like` dot (unread chats). */
sealed interface TabBadge {
    /** [text] is the count as shown («۱۲»); [description] what TalkBack says («۱۲ لایک تازه»). */
    data class Count(val text: String, val description: String) : TabBadge

    /** [description] says what the dot means. */
    data class Dot(val description: String) : TabBadge
}

/** Speaks when the tab in front is chosen again; null outside the main screen. */
val LocalTabAgain = staticCompositionLocalOf<Flow<Unit>?> { null }

/** Takes a tab's page back to its top when the tab is chosen again: `ToTopOnTabAgain { list.animateScrollToItem(0) }`. */
@Composable
fun ToTopOnTabAgain(toTop: suspend () -> Unit) {
    val again = LocalTabAgain.current ?: return
    val latest by rememberUpdatedState(toTop)
    LaunchedEffect(again) { again.collectLatest { latest() } }
}

/** One tab: a line icon at rest, a solid one (filled with `--tab-active-icon`) when chosen. */
data class TabItem(
    val label: String,
    val icon: ImageVector,
    val selectedIcon: ImageVector = icon,
    val badge: TabBadge? = null,
)

/**
 * The tab bar: a capsule of liquid glass ([liquidGlass]) floating over the
 * page, `--tabbar-inset` from the sides and just above the system's
 * navigation area ([tabBarGap]). The page runs under it: over the deck's
 * photo ([overPhoto]) the glass is clear with white tabs, elsewhere it is
 * the page's own colour, on a soft fade that quiets what scrolls under it.
 * Where the phone may not blur it is a solid capsule of the same shape.
 *
 * The chosen tab lies on a drop that slides to the next one, stretching as
 * it goes; a page that is not in the bar ([selected] is -1) lights none. The
 * first tab is at the start (the right in Persian). Lists keep
 * [listBottomPadding] free under it.
 */
@Composable
fun AppTabBar(
    tabs: List<TabItem>,
    selected: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
    overPhoto: Boolean = false,
    backdrop: GlassBackdrop? = null,
    safeArea: Dp? = null,
) {
    val t = AppTheme.template
    val c = t.colors
    val shape = RoundedCornerShape(t.sizes.tabbarR)
    val style = remember(t, overPhoto) { if (overPhoto) photoBar(t) else pageBar(t) }
    val fade = remember(t) { Brush.verticalGradient(0f to c.bg.copy(alpha = 0f), 0.45f to c.bg.copy(alpha = 0.55f), 1f to c.bg.copy(alpha = 0.92f)) }
    val reduced = LocalReducedMotion.current
    val lit = selected >= 0
    val drop = remember { Animatable(selected.coerceAtLeast(0).toFloat()) }
    LaunchedEffect(selected) {
        if (!lit) return@LaunchedEffect
        if (reduced) drop.snapTo(selected.toFloat()) else drop.animateTo(selected.toFloat(), Motion.tabDrop())
    }
    val dropFill = if (overPhoto) c.tabActiveFillPhoto else c.tabActiveFill
    Box(
        modifier
            .fillMaxWidth()
            .then(if (overPhoto) Modifier else Modifier.drawBehind { drawRect(fade) })
            .padding(start = t.sizes.tabbarInset, end = t.sizes.tabbarInset, top = TabBarLayout.fade, bottom = tabBarGap(safeArea)),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .liquidGlass(shape, style, backdrop)
                .heightIn(min = t.sizes.tabbarH)
                .padding(t.sizes.tabbarPad)
                .drawBehind { if (lit) tabDrop(drop.value, drop.velocity, tabs.size, dropFill) }
                .selectableGroup(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            tabs.forEachIndexed { index, tab ->
                TabCell(tab, index == selected, overPhoto, Modifier.weight(1f)) { onSelect(index) }
            }
        }
    }
}

/** The drop under the chosen tab at [at] (between two tabs while it moves), longer and thinner the faster it goes ([speed], tabs a second). */
private fun DrawScope.tabDrop(at: Float, speed: Float, count: Int, color: Color) {
    if (count == 0) return
    val cell = size.width / count
    val stretch = (abs(speed) * 0.045f).coerceAtMost(0.34f)
    val width = cell * (1f + stretch)
    val height = size.height * (1f - stretch * 0.34f)
    val start = cell * at - (width - cell) / 2f
    val left = if (layoutDirection == LayoutDirection.Rtl) size.width - start - width else start
    drawRoundRect(color, Offset(left, (size.height - height) / 2f), Size(width, height), CornerRadius(height / 2f))
}

/** Where the bar lies, beyond its tokens. */
object TabBarLayout {
    /** How far above the capsule the page starts to fade. */
    val fade = 18.dp
    internal val overNavigation = 4.dp
}

/** The room under the capsule: just above the system's navigation area ([safeArea], or the window's own). */
@Composable
private fun tabBarGap(safeArea: Dp? = null): Dp {
    val navigation = safeArea ?: WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    return maxOf(navigation + TabBarLayout.overNavigation, AppTheme.template.sizes.tabbarBottom)
}

/** The bar over a page: the page's own colour, clear enough for what passes under it to glow through. */
private fun pageBar(t: AppTemplate): LiquidStyle {
    val c = t.colors
    return LiquidStyle(
        fill = c.tabbarFill.copy(alpha = PAGE_FILL),
        solid = c.tabbarFill,
        blur = t.sizes.tabbarBlur,
        bend = 18.dp,
        strength = 26.dp,
        rim = if (t.dark) Color.White.copy(alpha = 0.18f) else Color.White,
        saturation = 1.15f,
        shadow = t.shadows.tabbarShadow,
        ground = c.bg,
    )
}

/** How much of the page's colour lies in the bar over a page: a dark button passing under it must not turn it grey. */
private const val PAGE_FILL = 0.8f

/** The bar over the deck's photo: clear, with white tabs. */
private fun photoBar(t: AppTemplate): LiquidStyle = LiquidStyle(
    fill = t.colors.tabbarFillPhoto,
    solid = t.colors.photoChipFill,
    blur = t.sizes.tabbarBlur,
    bend = 20.dp,
    strength = 30.dp,
    rim = Color.White.copy(alpha = 0.42f),
    shadow = listOf(ShadowLayer(0.dp, 10.dp, 28.dp, 0.dp, Color.Black.copy(alpha = 0.22f))),
)

private const val MAX_TEXT = 1.3f

/** What a list under the tab bar keeps free at its end: the bar with its gap, and 16 dp more. */
val listBottomPadding: Dp
    @Composable get() = AppTheme.template.sizes.tabbarH + tabBarGap() + LIST_END

private val LIST_END = 16.dp

/**
 * The top of a tab screen (Likes, Chats): the status bar, at least the
 * design's 32 dp, so the header sits where the design puts it even where a
 * phone (or a test) reports a shorter or no status bar.
 */
@Composable
fun Modifier.tabTopInsets(): Modifier = windowInsetsPadding(WindowInsets.statusBars.union(WindowInsets(top = TAB_STATUS_MIN)))

private val TAB_STATUS_MIN = 32.dp

/** A tab's title where nothing stands beside it (Home, Settings): the row of Likes and Chats, so the title does not move between the tabs. */
@Composable
fun TabTitle(text: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Text(
        text,
        style = t.type.h1,
        color = t.colors.text,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier.fillMaxWidth().padding(top = 12.dp).heightIn(min = 52.dp).wrapContentHeight().semantics { heading() },
    )
}

/**
 * What a tab screen's snackbar keeps free at the bottom of the window: the
 * bar ([LocalTabBarSpace], the measured bar with its gap and the
 * navigation inset) plus a small gap; nothing without a tab bar.
 */
val snackbarBottomPadding: Dp
    @Composable get() = LocalTabBarSpace.current?.takeIf { it > 0.dp }?.let { it + SNACKBAR_GAP } ?: 0.dp

private val SNACKBAR_GAP = 8.dp

/**
 * How far from the bottom of the window a screen under the tab bar keeps
 * its own controls (the deck's actions sit above it): the bar's measured
 * height with its gap and the navigation inset; null without a tab bar,
 * where the screen keeps clear of the navigation bar itself.
 */
val LocalTabBarSpace = androidx.compose.runtime.compositionLocalOf<Dp?> { null }

/**
 * The room the main screen's tab bar takes at the bottom of the window (its
 * measured height with its gap and the navigation inset; 0 while no tab
 * bar is up), for what floats over the screens from outside the main screen
 * (the store's update and rating prompts).
 */
class BottomBarRoom {
    var height: Dp by androidx.compose.runtime.mutableStateOf(0.dp)
}

val LocalBottomBarRoom = androidx.compose.runtime.staticCompositionLocalOf { BottomBarRoom() }

@Composable
private fun TabCell(tab: TabItem, selected: Boolean, overPhoto: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val t = AppTheme.template
    val c = t.colors
    val reduced = LocalReducedMotion.current
    val activeIcon = if (overPhoto) SolidColor(c.tabActiveColorPhoto) else t.paints.tabActiveIcon
    val labelColor by animateColorAsState(
        when {
            selected && overPhoto -> c.tabActiveColorPhoto
            selected -> c.tabActiveColor
            overPhoto -> c.tabColorPhoto
            else -> c.tabColor
        },
        tween(if (reduced) 0 else Motion.MEDIUM_MS, easing = Motion.Standard),
        label = "tab label",
    )
    val badgeText = when (val b = tab.badge) {
        is TabBadge.Count -> b.description
        is TabBadge.Dot -> b.description
        null -> null
    }
    val spoken = badgeText?.let { brandString(R.string.ui_tab_badge, tab.label, it) }
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    // The icon swells a little as its tab is chosen, and gives under the finger.
    val grown by animateFloatAsState(
        when {
            reduced -> 1f
            pressed -> 0.88f
            selected -> 1.06f
            else -> 1f
        },
        Motion.badgePop(),
        label = "tab icon",
    )
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(1.dp, Alignment.CenterVertically),
        modifier = modifier
            .heightIn(min = t.sizes.tabbarH - t.sizes.tabbarPad * 2)
            .selectable(selected = selected, interactionSource = interaction, indication = null, role = Role.Tab, onClick = onClick)
            .semantics { if (spoken != null) contentDescription = spoken }
            .padding(vertical = 6.dp),
    ) {
        Box(contentAlignment = Alignment.Center) {
            Box(
                Modifier.graphicsLayer {
                    scaleX = grown
                    scaleY = grown
                },
            ) {
                if (selected) {
                    // One colour is the icon's own tint; only a run of colours needs a layer of its own.
                    val plain = (activeIcon as? SolidColor)?.value
                    Icon(
                        tab.selectedIcon,
                        contentDescription = null,
                        tint = plain ?: Color.Black,
                        modifier = Modifier.size(24.dp).then(if (plain == null) Modifier.brushTint(activeIcon) else Modifier),
                    )
                } else {
                    Icon(tab.icon, contentDescription = null, tint = labelColor, modifier = Modifier.size(24.dp))
                }
            }
            // The badge keeps its size whatever the reader's text: it is a mark on a 24 dp icon.
            when (val badge = tab.badge) {
                is TabBadge.Count -> Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 13.dp, y = (-5).dp)
                        .background(c.badgeRing, CircleShape)
                        .padding(1.5.dp)
                        .heightIn(min = 17.dp)
                        .widthIn(min = 17.dp)
                        .background(t.paints.badgeFill, CircleShape)
                        .padding(horizontal = 4.5.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    val density = LocalDensity.current
                    CompositionLocalProvider(LocalDensity provides Density(density.density, 1f)) {
                        Text(badge.text, style = t.type.captionStrong.copy(fontSize = 11.sp, lineHeight = 15.sp), color = c.onBadge, maxLines = 1)
                    }
                }
                is TabBadge.Dot -> Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 4.dp, y = (-2).dp)
                        .size(11.dp)
                        .background(c.badgeRing, CircleShape)
                        .padding(1.5.dp)
                        .background(t.paints.badgeFill, CircleShape),
                )
                null -> Unit
            }
        }
        // Five words side by side: they grow with the reader's text only as far as a cell has room.
        val density = LocalDensity.current
        CompositionLocalProvider(LocalDensity provides Density(density.density, density.fontScale.coerceAtMost(MAX_TEXT))) {
            Text(
                tab.label,
                style = if (selected) t.type.captionStrong else t.type.caption,
                color = labelColor,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}
