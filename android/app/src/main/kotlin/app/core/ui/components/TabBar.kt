package app.core.ui.components

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.TabBarStyle
import app.core.ui.theme.brushTint

/** A badge on a tab: a count (`--badge-fill`, new likes), or a 9 dp `--like` dot (unread chats). */
sealed interface TabBadge {
    /** [text] is the count as shown («۱۲»); [description] what TalkBack says («۱۲ لایک تازه»). */
    data class Count(val text: String, val description: String) : TabBadge

    /** [description] says what the dot means. */
    data class Dot(val description: String) : TabBadge
}

/** One tab: a line icon at rest, a solid one (filled with `--tab-active-icon`) when chosen. */
data class TabItem(
    val label: String,
    val icon: ImageVector,
    val selectedIcon: ImageVector = icon,
    val badge: TabBadge? = null,
)

/**
 * The tab bar, by the template's switch:
 * - floating (neon): a 66 dp pill 12 dp from the sides and 20 dp above the
 *   bottom (plus the system's navigation inset), `--tabbar-fill` with a
 *   hairline and `--tabbar-shadow`; over the deck photo ([overPhoto])
 *   `--tabbar-fill-photo`, blurred over [backdrop] where glass is on;
 * - docked (white): full width at the bottom, `--tabbar-fill` with a
 *   hairline on top, 62 dp plus the gesture area inside it ([safeArea];
 *   null takes the system's navigation inset, at least `--tabbar-safe`,
 *   the gesture area's height on a phone with gesture navigation); the page
 *   runs under it and shows through as frosted glass (blurred over
 *   [backdrop] where the phone can, else a nearly solid fill); over the
 *   deck photo it is part of the picture: `--tabbar-fill-photo` (clear), no
 *   hairline, white tabs on the photo's dark end.
 * The first tab is at the start (the right in Persian). Lists under a
 * floating bar keep [listBottomPadding] free.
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
    val floating = t.switches.tabBar == TabBarStyle.Floating
    val navigation = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val row: @Composable () -> Unit = {
        Row(
            Modifier.fillMaxWidth().heightIn(min = t.sizes.tabbarH).padding(t.sizes.tabbarPad).selectableGroup(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            tabs.forEachIndexed { index, tab ->
                TabCell(tab, index == selected, overPhoto, Modifier.weight(1f)) { onSelect(index) }
            }
        }
    }
    if (floating) {
        val shape = RoundedCornerShape(t.sizes.tabbarR)
        val style = if (overPhoto) {
            GlassStyle(t.colors.tabbarFillPhoto, t.colors.tabbarFill, t.sizes.tabbarBlur, t.colors.tabbarLine, t.shadows.tabbarShadow)
        } else {
            GlassStyle(t.colors.tabbarFill, t.colors.tabbarFill, 0.dp, t.colors.tabbarLine, t.shadows.tabbarShadow)
        }
        Box(modifier.fillMaxWidth().padding(start = t.sizes.tabbarInset, end = t.sizes.tabbarInset, bottom = t.sizes.tabbarBottom + (safeArea ?: navigation))) {
            GlassBox(shape, style, Modifier.fillMaxWidth(), if (overPhoto) backdrop else null) { row() }
        }
    } else {
        val style = if (overPhoto) {
            GlassStyle(t.colors.tabbarFillPhoto, t.colors.tabbarFillPhoto, 0.dp)
        } else {
            GlassStyle(t.colors.tabbarFill.copy(alpha = FROST_FILL), t.colors.tabbarFill.copy(alpha = if (backdrop == null) 1f else FROST_FALLBACK), FrostBlur, ground = t.colors.bg)
        }
        GlassBox(RectangleShape, style, modifier.fillMaxWidth(), backdrop, allowed = LocalBlur.current) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .drawBehind { if (!overPhoto) drawRect(t.colors.tabbarLine.copy(alpha = FROST_LINE), size = androidx.compose.ui.geometry.Size(size.width, 1.dp.toPx())) }
                    .padding(bottom = safeArea ?: maxOf(navigation, t.sizes.tabbarSafe)),
            ) { row() }
        }
    }
}

private const val MAX_TEXT = 1.3f

// The docked bar's frost: how much of its fill lies over the blurred page (dark photos under it keep the labels readable).
private const val FROST_FILL = 0.64f
private const val FROST_FALLBACK = 0.95f
private const val FROST_LINE = 0.6f
private const val FROST_LABEL = 0.76f
private val FrostBlur = 24.dp

/**
 * What a list under the tab bar keeps free at its end, plus 16 dp: under the
 * floating bar the bar, its gap to the bottom and the navigation inset
 * under it (66 + 20 + 16 on the design's phone); under a docked bar the
 * room it takes ([LocalTabBarSpace]), as lists run under it.
 */
val listBottomPadding: Dp
    @Composable get() {
        val t = AppTheme.template
        val navigation = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
        return if (t.switches.tabBar == TabBarStyle.Floating) t.sizes.tabbarH + t.sizes.tabbarBottom + navigation + LIST_END else (LocalTabBarSpace.current ?: 0.dp) + LIST_END
    }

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
 * its own controls (the deck's actions sit 16 dp above it): the bar's
 * measured height with its gap and the navigation inset; 0 where a docked
 * bar takes its own room (a deck that is not full-bleed); null
 * without a tab bar, where the screen keeps clear of the navigation bar
 * itself.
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
    // The clear docked bar draws its chosen icon as its label; the pill keeps the accent's own icon.
    val activeIcon = if (overPhoto && t.switches.tabBar == TabBarStyle.Docked) SolidColor(c.tabActiveColorPhoto) else t.paints.tabActiveIcon
    val activeFill = if (overPhoto) c.tabActiveFillPhoto else c.tabActiveFill
    val pill by animateColorAsState(if (selected) activeFill else Color.Transparent, tween(if (reduced) 0 else Motion.MEDIUM_MS, easing = Motion.Standard), label = "tab")
    val labelColor = when {
        selected && overPhoto -> c.tabActiveColorPhoto
        selected -> c.tabActiveColor
        overPhoto -> c.tabColorPhoto
        // Darker on the frost than on a solid bar: a dark photo may be under it.
        t.switches.tabBar == TabBarStyle.Docked -> c.text.copy(alpha = FROST_LABEL)
        else -> c.tabColor
    }
    val badgeText = when (val b = tab.badge) {
        is TabBadge.Count -> b.description
        is TabBadge.Dot -> b.description
        null -> null
    }
    val spoken = badgeText?.let { brandString(R.string.ui_tab_badge, tab.label, it) }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
        modifier = modifier
            .heightIn(min = t.sizes.tabbarH - t.sizes.tabbarPad * 2)
            .clip(RoundedCornerShape(t.sizes.tabR))
            .background(pill)
            .selectable(selected = selected, role = Role.Tab, onClick = onClick)
            .semantics { if (spoken != null) contentDescription = spoken }
            .padding(vertical = 6.dp),
    ) {
        Box(contentAlignment = Alignment.Center) {
            if (selected) {
                Icon(tab.selectedIcon, contentDescription = null, tint = Color.Black, modifier = Modifier.size(24.dp).brushTint(activeIcon))
            } else {
                Icon(tab.icon, contentDescription = null, tint = labelColor, modifier = Modifier.size(24.dp))
            }
            when (val badge = tab.badge) {
                is TabBadge.Count -> Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 14.dp, y = (-8).dp)
                        .background(c.badgeRing, CircleShape)
                        .padding(2.dp)
                        .heightIn(min = 20.dp)
                        .widthIn(min = 20.dp)
                        .background(t.paints.badgeFill, CircleShape)
                        .padding(horizontal = 6.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(badge.text, style = t.type.captionStrong, color = c.onBadge, maxLines = 1)
                }
                is TabBadge.Dot -> Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = 4.dp, y = (-2).dp)
                        .size(13.dp)
                        .background(c.badgeRing, CircleShape)
                        .padding(2.dp)
                        .background(c.like, CircleShape),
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
