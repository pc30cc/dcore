package app.core.feature.social

import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.feature.chat.barEdge
import app.core.feature.chat.barGlass
import app.core.i18n.brandString
import app.core.model.SocialPurpose
import app.core.ui.components.AppIconButton
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.SegmentedControl
import app.core.ui.components.overPagePhoto
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.flow.first

/** What the mode shows under its header, in the order of the bar; [purposes] says whether it can be narrowed to one. */
enum class SocialView(@param:StringRes internal val label: Int, internal val purposes: Boolean = true) {
    Plans(R.string.social_view_plans),
    List(R.string.social_view_list),
    Waves(R.string.social_view_waves, purposes = false),
    Map(R.string.social_view_map),
}

/**
 * How high the header is: [full] while the page rests at its top, and
 * [small] once the page runs under it: the title in a bar, the views, and no
 * purposes any more.
 */
@Immutable
internal class TopHeights(val room: Dp, val title: Dp, val views: Dp, val purposes: Dp) {
    val full: Dp get() = room + title + views + purposes
    val small: Dp get() = room + SocialTopLayout.bar + views

    /** How far the page scrolls until the header is small: what it gives up, so the page's first row stays right under it. */
    val way: Dp get() = (full - small).coerceAtLeast(SocialTopLayout.shortest)
}

@Composable
internal fun topHeights(purposes: Boolean): TopHeights {
    val status = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val line = with(LocalDensity.current) { AppTheme.template.type.h1.lineHeight.toDp() }
    return remember(status, line, purposes) {
        TopHeights(
            room = status.coerceAtLeast(SocialTopLayout.status),
            title = (line + SocialTopLayout.titleAir).coerceAtLeast(SocialTopLayout.titleRow),
            views = SocialTopLayout.viewsTop + Space.minTouch + SocialTopLayout.viewsEnd,
            purposes = if (purposes) Space.minTouch + SocialTopLayout.purposesEnd else 0.dp,
        )
    }
}

/**
 * How far the header of [view] has gone up, 0 to 1, as its page is scrolled
 * ([gone]); from one view to the next it glides from where it stood.
 */
@Composable
internal fun headerCollapse(view: SocialView, gone: (SocialView) -> Float): State<Float> {
    val still = LocalReducedMotion.current
    val now by rememberUpdatedState(gone)
    val last = remember { FloatArray(1) }
    val from = remember(view) { last[0] }
    val glide = remember(view) { Animatable(0f) }
    LaunchedEffect(glide) { if (still) glide.snapTo(1f) else glide.animateTo(1f, tween(Motion.MEDIUM_MS, easing = Motion.Standard)) }
    return remember(view) { derivedStateOf { lerp(from, now(view), glide.value).also { last[0] = it } } }
}

/**
 * The mode's header over its page: the way back, the title and the settings,
 * the views, and what somebody is up for as small chips. It gives way as the
 * page runs under it ([collapse]): the title shrinks into a bar of glass and
 * the chips slip away behind the views, which stay. Over the map ([solid])
 * the glass is there from the start and as high as the whole header.
 */
@Composable
internal fun SocialTop(
    heights: TopHeights,
    collapse: State<Float>,
    glass: GlassBackdrop,
    solid: Boolean,
    views: List<SocialView>,
    view: SocialView,
    onView: (SocialView) -> Unit,
    purposes: List<SocialPurpose>,
    purpose: Int?,
    onPurpose: (Int?) -> Unit,
    onBack: () -> Unit,
    onSettings: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val under by remember(collapse, solid) { derivedStateOf { solid || collapse.value > BARELY } }
    val narrows by remember(collapse) { derivedStateOf { collapse.value < 1f } }
    val chips = rememberScrollState()
    Box(modifier.fillMaxWidth().height(heights.full)) {
        val seen: @Composable () -> Unit = {
            AnimatedVisibility(
                view.purposes && purposes.isNotEmpty() && narrows,
                Modifier.align(Alignment.BottomStart).graphicsLayer {
                    val p = collapse.value
                    translationY = -heights.way.toPx() * p
                    alpha = (1f - p * CHIPS_GO).coerceIn(0f, 1f)
                },
                enter = fadeIn(tween(Motion.SHORT_MS)),
                exit = fadeOut(tween(Motion.INSTANT_MS)),
            ) { PurposeChips(purposes, purpose, onPurpose, chips, Modifier.overPagePhoto().padding(bottom = SocialTopLayout.purposesEnd)) }
        }
        // Under the bar's glass on their way out, on it over the map.
        if (!solid) seen()
        if (under) {
            GlassBox(
                RectangleShape,
                barGlass(),
                Modifier
                    .fillMaxWidth()
                    .height(if (solid) heights.full else heights.small)
                    .graphicsLayer { alpha = if (solid) 1f else collapse.value }
                    // What lies under the bar is not touched through it.
                    .pointerInput(Unit) {}
                    .barEdge(),
                backdrop = glass,
                allowed = LocalBlur.current,
            ) {}
        }
        if (solid) seen()
        TitleRow(heights, collapse, onBack, onSettings)
        SegmentedControl(
            options = views.map { brandString(it.label) },
            selected = views.indexOf(view),
            onSelect = { onView(views[it]) },
            modifier = Modifier
                .padding(top = heights.room + heights.title + SocialTopLayout.viewsTop, start = Space.gutter, end = Space.gutter)
                .graphicsLayer { translationY = -(heights.title - SocialTopLayout.bar).toPx() * collapse.value }
                .overPagePhoto(),
        )
    }
}

/** The way back, the title and, once the mode is on, its settings; the title is large while the page rests and small in the bar. */
@Composable
internal fun TitleRow(heights: TopHeights, collapse: State<Float>, onBack: () -> Unit, onSettings: (() -> Unit)?) {
    val t = AppTheme.template
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    Row(
        Modifier
            .padding(top = heights.room, start = SocialTopLayout.start, end = SocialTopLayout.end)
            .fillMaxWidth()
            .height(heights.title)
            .graphicsLayer { translationY = -(heights.title - SocialTopLayout.bar).toPx() / 2 * collapse.value },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AppIconButton(AppIcons.Back, brandString(R.string.action_back), onBack)
        Text(
            brandString(R.string.social_title),
            style = t.type.h1,
            color = t.colors.text,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .weight(1f)
                .padding(start = SocialTopLayout.titleStart)
                .graphicsLayer {
                    val s = lerp(1f, SocialTopLayout.SMALL, collapse.value)
                    scaleX = s
                    scaleY = s
                    transformOrigin = TransformOrigin(if (rtl) 1f else 0f, 0.5f)
                }
                .semantics { heading() },
        )
        if (onSettings != null) AppIconButton(AppIcons.Settings, brandString(R.string.social_edit), onSettings)
    }
}

/** Everybody's, then what the panel offers, each with its icon in its own colour; they run on past the page's edge. */
@Composable
private fun PurposeChips(purposes: List<SocialPurpose>, chosen: Int?, onChoose: (Int?) -> Unit, scroll: ScrollState, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(
        modifier.fillMaxWidth().horizontalScroll(scroll).padding(horizontal = Space.gutter).selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(SocialTopLayout.chipGap),
    ) {
        PurposeChip(brandString(R.string.social_all), null, Tint(t.colors.primaryTint, t.colors.primary), chosen == null, { onChoose(null) }, Modifier.comesIn(chosen == null))
        purposes.forEach { purpose ->
            // A second tap on the chosen one gives everybody's back.
            PurposeChip(
                purpose.label,
                purposeIcon(purpose.id),
                t.purposeTint(purpose.id),
                chosen == purpose.id,
                { onChoose(purpose.id.takeIf { it != chosen }) },
                Modifier.comesIn(chosen == purpose.id),
            )
        }
    }
}

/** The [chosen] chip of a row is seen whole, with a part of its neighbour beside it. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Modifier.comesIn(chosen: Boolean): Modifier {
    val here = remember { BringIntoViewRequester() }
    val width = remember { mutableIntStateOf(0) }
    val beside = with(LocalDensity.current) { SocialTopLayout.beside.toPx() }
    LaunchedEffect(chosen) {
        if (!chosen) return@LaunchedEffect
        val wide = snapshotFlow { width.intValue }.first { it > 0 }
        here.bringIntoView(Rect(-beside, 0f, wide + beside, 1f))
    }
    return bringIntoViewRequester(here).onSizeChanged { width.intValue = it.width }
}

/** One purpose: small and quiet until it is the chosen one, then in its own colour with a ring round it. */
@Composable
internal fun PurposeChip(label: String, icon: ImageVector?, tint: Tint, chosen: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, role: Role = Role.Tab) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val swap = tween<Color>(if (LocalReducedMotion.current) 0 else Motion.SHORT_MS)
    val ground by animateColorAsState(if (chosen) tint.fill else t.colors.surface2, swap, label = "chip")
    val ring by animateColorAsState(if (chosen) tint.ink else tint.ink.copy(alpha = 0f), swap, label = "chip ring")
    val ink by animateColorAsState(if (chosen) tint.ink else t.colors.text2, swap, label = "chip ink")
    Box(
        modifier.heightIn(min = Space.minTouch).selectable(selected = chosen, interactionSource = null, indication = null, role = role) {
            haptics(Touch.Select)
            onClick()
        },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier
                .heightIn(min = SocialTopLayout.chip)
                .background(ground, CircleShape)
                .border(SocialTopLayout.chipRing, ring, CircleShape)
                .padding(start = if (icon != null) SocialTopLayout.chipIconSide else SocialTopLayout.chipSide, end = SocialTopLayout.chipSide),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(SocialTopLayout.chipIconGap),
        ) {
            if (icon != null) Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(SocialTopLayout.chipIcon))
            Text(label, style = if (chosen) t.type.chipStrong else t.type.labelSm, color = ink, maxLines = 1)
        }
    }
}

/** The header's outline while the mode is read: the views and the purposes where they will be. */
@Composable
internal fun TopOutline(heights: TopHeights) {
    Column(Modifier.padding(top = heights.room + heights.title + SocialTopLayout.viewsTop, start = Space.gutter, end = Space.gutter)) {
        Box(Modifier.fillMaxWidth().height(Space.minTouch).skeleton(CircleShape))
        Spacer(Modifier.height(SocialTopLayout.viewsEnd + (Space.minTouch - SocialTopLayout.chip) / 2))
        Row(horizontalArrangement = Arrangement.spacedBy(SocialTopLayout.chipGap)) {
            SocialTopLayout.waiting.forEach { Box(Modifier.size(it, SocialTopLayout.chip).skeleton(CircleShape)) }
        }
    }
}

/** From here on something of the bar is seen. */
private const val BARELY = 0.01f

/** The chips are gone before they lie behind the views. */
private const val CHIPS_GO = 1.7f

/** The header (dp). */
internal object SocialTopLayout {
    /** The design's status bar; a phone's own is used when it is taller. */
    val status = 32.dp
    val start = 6.dp
    val end = 8.dp
    val titleStart = 2.dp

    /** The title's row at rest: taller with large letters, by the same air over and under them. */
    val titleRow = 56.dp
    val titleAir = 8.dp

    /** The bar the title shrinks into, and how small it gets there. */
    val bar = 48.dp
    const val SMALL = 0.7f
    val viewsTop = 4.dp
    val viewsEnd = 8.dp
    val purposesEnd = 4.dp

    /** The least the page scrolls until the header is small, or its glass would come at once. */
    val shortest = 32.dp
    val chip = 36.dp
    val chipSide = 14.dp
    val chipIconSide = 10.dp
    val chipIcon = 19.dp
    val chipIconGap = 6.dp
    val chipGap = 8.dp

    /** What is seen of the chips on either side of the chosen one. */
    val beside = 28.dp
    val chipRing = 1.5.dp

    /** The places of the first chips while they are not there. */
    val waiting = listOf(52.dp, 82.dp, 108.dp)
}
