package app.core.feature.explore

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.model.ExploreKind
import app.core.model.ExploreTab
import app.core.ui.components.pressScale
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Tint
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.flow.first

/**
 * Explore's collections as cards in one row that runs off the screen's
 * edge, each in its own tint with its own picture; the chosen one turns its
 * colours round. A locked one says so and opens the plans.
 */
@Composable
internal fun CollectionCards(tabs: List<ExploreTab>, selected: String?, row: ScrollState, onTab: (ExploreTab) -> Unit) {
    if (tabs.isEmpty()) return
    val haptics = rememberHaptics()
    val density = LocalDensity.current
    val still = LocalReducedMotion.current
    // Wider with large text, so a name still takes two lines at most.
    val width = CollectionLayout.width * density.fontScale.coerceIn(1f, CollectionLayout.WIDER)
    // A chosen card at the edge comes in whole, the page's gutter beside it. Only the row moves, and only for a new choice:
    // a card asking to be brought into view would also pull the list back to its top.
    var shown by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(selected, tabs) {
        val place = tabs.indexOfFirst { it.id == selected }
        if (place < 0 || shown == selected) return@LaunchedEffect
        val wide = snapshotFlow { row.viewportSize }.first { it > 0 }
        val start = with(density) { ((width + CollectionLayout.gap) * place).roundToPx() }
        val end = start + with(density) { (width + Space.gutter * 2).roundToPx() }
        val to = row.value.coerceIn((end - wide).coerceIn(0, start), start)
        if (still) row.scrollTo(to) else row.animateScrollTo(to)
        shown = selected
    }
    CollectionRow(Modifier.horizontalScroll(row).selectableGroup()) {
        for (tab in tabs) {
            CollectionCard(tab, tab.id == selected, width) {
                if (!tab.locked && tab.id != selected) haptics(Touch.Select)
                onTab(tab)
            }
        }
    }
}

/** The cards' places while the panel's collections are read, and the line under them. */
@Composable
internal fun CollectionPlaces() {
    val shape = RoundedCornerShape(AppTheme.template.radii.card)
    Column {
        CollectionRow(Modifier.horizontalScroll(rememberScrollState(), enabled = false)) { repeat(PLACES) { Box(Modifier.width(CollectionLayout.width).height(CollectionLayout.height).skeleton(shape)) } }
        Box(Modifier.padding(top = CollectionLayout.lineTop).height(CollectionLayout.lineHeight), contentAlignment = Alignment.CenterStart) {
            Box(Modifier.size(132.dp, 20.dp).skeleton())
        }
    }
}

/** The row runs from edge to edge of the screen inside the grid's own gutter. */
@Composable
private fun CollectionRow(modifier: Modifier = Modifier, cards: @Composable () -> Unit) {
    Row(
        Modifier.beyond(Space.gutter).then(modifier).padding(start = Space.gutter, end = Space.gutter, top = CollectionLayout.top).height(IntrinsicSize.Min),
        horizontalArrangement = Arrangement.spacedBy(CollectionLayout.gap),
    ) { cards() }
}

/** Wider than its place by [side] on both sides, so it reaches the screen's edges from inside a padded list. */
private fun Modifier.beyond(side: Dp): Modifier = layout { measurable, constraints ->
    val more = side.roundToPx()
    val placeable = measurable.measure(constraints.copy(minWidth = constraints.maxWidth + 2 * more, maxWidth = constraints.maxWidth + 2 * more))
    layout(constraints.maxWidth, placeable.height) { placeable.place(-more, 0) }
}

@Composable
private fun CollectionCard(tab: ExploreTab, chosen: Boolean, width: Dp, onClick: () -> Unit) {
    val t = AppTheme.template
    val look = lookOf(tab)
    val still = LocalReducedMotion.current
    val turn = tween<Color>(if (still) Motion.REDUCED_MS else Motion.MEDIUM_MS, easing = Motion.Standard)
    val ground by animateColorAsState(if (chosen) look.bold.fill else look.tint.fill, turn, label = "ground")
    val ink by animateColorAsState(if (chosen) look.bold.ink else look.tint.ink, turn, label = "ink")
    val shape = RoundedCornerShape(t.radii.card)
    val locked = brandString(R.string.explore_locked)
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    Box(
        Modifier
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .width(width)
            .fillMaxHeight()
            .heightIn(min = CollectionLayout.height)
            .clip(shape)
            // A light from the card's top corner, so the tint has some depth.
            .drawBehind {
                drawRect(ground)
                drawRect(Brush.radialGradient(listOf(lerp(ground, Color.White, if (t.dark) 0.1f else 0.4f), Color.Transparent), Offset(size.width * 0.3f, 0f), size.width * 0.9f))
            }
            .selectable(selected = chosen, interactionSource = interaction, indication = null, role = Role.Tab, onClick = onClick)
            .then(if (tab.locked) Modifier.semantics { stateDescription = locked } else Modifier),
    ) {
        // The picture under the name, not behind it: the card grows with large text and a long name.
        Column(Modifier.fillMaxSize()) {
            Text(
                tab.label.ifBlank { tab.id },
                style = t.type.h3,
                color = ink,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.fillMaxWidth().padding(start = 14.dp, end = if (tab.locked) 38.dp else 12.dp, top = 11.dp),
            )
            Spacer(Modifier.weight(1f))
            Icon(
                look.picture,
                contentDescription = null,
                tint = ink,
                modifier = Modifier
                    .align(Alignment.End)
                    .padding(end = CollectionLayout.pictureEnd, bottom = CollectionLayout.pictureEnd)
                    .size(CollectionLayout.picture)
                    .graphicsLayer { rotationZ = CollectionLayout.PICTURE_TILT },
            )
        }
        if (tab.locked) {
            Icon(AppIcons.Lock, contentDescription = null, tint = ink, modifier = Modifier.align(Alignment.TopEnd).padding(12.dp).size(18.dp))
        }
    }
}

/** A collection's colours at rest and chosen ([bold]), and its picture. */
private class CollectionLook(val tint: Tint, val picture: ImageVector, val bold: Tint = Tint(tint.ink, tint.fill))

/** What a sand card turns into when it is chosen: gold, where its own ink would be brown. */
private val Gold = Tint(fill = Color(0xFFF6B945), ink = Color(0xFF3A2400))

@Composable
private fun lookOf(tab: ExploreTab): CollectionLook {
    val tints = AppTheme.template.tints
    return when (tab.kind) {
        ExploreKind.Top -> CollectionLook(tints.sand, CollectionArt.Crown, Gold)
        ExploreKind.Online -> CollectionLook(tints.mint, CollectionArt.OnAir)
        ExploreKind.Nearby -> CollectionLook(tints.sky, CollectionArt.Pin)
        ExploreKind.New -> CollectionLook(tints.violet, CollectionArt.Sparkle)
        ExploreKind.Goal -> CollectionLook(tints.rose, CollectionArt.Rings)
        ExploreKind.Birthday -> CollectionLook(tints.sand, CollectionArt.Cake, Gold)
        ExploreKind.Collection -> CollectionLook(tints.violet, CollectionArt.Cards)
        ExploreKind.Visitors -> CollectionLook(tints.sky, AppIcons.Eye)
        ExploreKind.Unknown -> CollectionLook(tints.mint, AppIcons.People)
    }
}

/**
 * The cards' pictures, in the app icons' own hand (a 24 dp grid, 1.8 dp
 * lines, round ends) but in two tones: each shape filled lightly behind its
 * line, which a picture of this size can carry.
 */
private object CollectionArt {
    val Crown: ImageVector by lazy {
        val band = "M4,9.2l4,3.5l4,-6.2l4,6.2l4,-3.5l-1.3,8.6h-13.4z"
        art("crown", shades = listOf(band), lines = listOf(band, "M6.2,20.8h11.6"), solids = listOf(dot(12f, 3.9f, 1.3f), dot(3.7f, 6.7f, 1.1f), dot(20.3f, 6.7f, 1.1f)))
    }

    /** Someone there now: a dot with waves going out from it. */
    val OnAir: ImageVector by lazy {
        art(
            "onAir",
            shades = listOf(dot(12f, 12f, 10.7f), dot(12f, 12f, 6.2f)),
            lines = listOf(
                "M7.6,7.6a6.2,6.2 0 0,0 0,8.8",
                "M16.4,7.6a6.2,6.2 0 0,1 0,8.8",
                "M4.4,4.4a10.7,10.7 0 0,0 0,15.2",
                "M19.6,4.4a10.7,10.7 0 0,1 0,15.2",
            ),
            solids = listOf(dot(12f, 12f, 2.6f)),
        )
    }

    val Pin: ImageVector by lazy {
        val drop = "M12,20.6c0,0 -6.3,-5.4 -6.3,-10.6a6.3,6.3 0 0,1 12.6,0c0,5.2 -6.3,10.6 -6.3,10.6z"
        art("pin", shades = listOf(drop), lines = listOf(drop, "M7.6,21.8h8.8"), solids = listOf(dot(12f, 10f, 2.4f)))
    }

    val Sparkle: ImageVector by lazy {
        val large = "M10.4,3.2l2,5.6l5.6,2l-5.6,2l-2,5.6l-2,-5.6l-5.6,-2l5.6,-2z"
        val small = "M18.6,14.6l0.9,2.5l2.5,0.9l-2.5,0.9l-0.9,2.5l-0.9,-2.5l-2.5,-0.9l2.5,-0.9z"
        art("sparkle", shades = listOf(large), lines = listOf(large), solids = listOf(small, dot(19f, 4.6f, 1.2f)))
    }

    /** Two rings, the stone on the first. */
    val Rings: ImageVector by lazy {
        val first = dot(8.6f, 14.6f, 5.8f)
        val second = dot(15.4f, 14.6f, 5.8f)
        art("rings", shades = listOf(first, second), lines = listOf(first, second), solids = listOf("M6.4,4.4l1.2,-1.6h2l1.2,1.6l-2.2,3z"))
    }

    val Cake: ImageVector by lazy {
        val body = "M5,20.5v-6a2.5,2.5 0 0,1 2.5,-2.5h9a2.5,2.5 0 0,1 2.5,2.5v6"
        art(
            "cake",
            shades = listOf(body + "z"),
            lines = listOf(body, "M3.4,20.5h17.2", "M5,16.2c1.2,1.3 2.3,1.3 3.5,0s2.3,-1.3 3.5,0s2.3,1.3 3.5,0s2.3,-1.3 3.5,0", "M12,12v-3.4"),
            solids = listOf("M12,2.8c1.3,1.4 1.7,2.2 1.7,3a1.7,1.7 0 0,1 -3.4,0c0,-0.8 0.4,-1.6 1.7,-3z"),
        )
    }

    /** A hand of people picked for the week: two cards, a heart on the first. */
    val Cards: ImageVector by lazy {
        val first = "M3.8,9.4a2.4,2.4 0 0,1 2.4,-2.4h8a2.4,2.4 0 0,1 2.4,2.4v8.8a2.4,2.4 0 0,1 -2.4,2.4h-8a2.4,2.4 0 0,1 -2.4,-2.4z"
        art(
            "cards",
            shades = listOf(first),
            lines = listOf("M9,3.6h8.6a2.6,2.6 0 0,1 2.6,2.6v9.6", first),
            solids = listOf("M10.2,17.2c-2.6,-1.7 -3.6,-3 -3.6,-4.4a1.9,1.9 0 0,1 3.6,-0.9a1.9,1.9 0 0,1 3.6,0.9c0,1.4 -1,2.7 -3.6,4.4z"),
        )
    }

    /** A circle as path data. */
    private fun dot(x: Float, y: Float, r: Float) = "M${x - r},${y}a$r,$r 0 1,0 ${2 * r},0a$r,$r 0 1,0 ${-2 * r},0z"

    private fun art(name: String, shades: List<String>, lines: List<String>, solids: List<String>): ImageVector {
        val builder = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f)
        for (d in shades) builder.addPath(addPathNodes(d), fill = SolidColor(Color.Black), fillAlpha = SHADE)
        for (d in lines) {
            builder.addPath(addPathNodes(d), stroke = SolidColor(Color.Black), strokeLineWidth = 1.7f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
        }
        for (d in solids) builder.addPath(addPathNodes(d), fill = SolidColor(Color.Black))
        return builder.build()
    }

    private const val SHADE = 0.2f
}

private const val PLACES = 4

internal object CollectionLayout {
    val top = 8.dp
    val gap = 10.dp

    /** Two cards and most of a third on a phone: the row says it goes on. */
    val width = 136.dp
    val height = 104.dp
    const val WIDER = 1.3f

    /** The picture in the card's lower end, turned a little. */
    val picture = 56.dp
    val pictureEnd = 10.dp
    const val PICTURE_TILT = -8f

    /** The chosen collection's name with the filters beside it. */
    val lineTop = 14.dp
    val lineHeight = 48.dp
}
