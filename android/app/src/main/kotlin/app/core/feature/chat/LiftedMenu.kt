package app.core.feature.chat

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.insetShadow
import app.core.ui.theme.outerShadow
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

/**
 * What a long press picked up from its page: a row of the list, a bubble of
 * the thread. While it is up, the element draws into [layer] and leaves its
 * own place empty, and [LiftedMenu] draws that layer over the dimmed page, so
 * the thing itself rises and not a copy of it.
 */
@Stable
internal class Lift(val layer: GraphicsLayer) {
    /** The lifted element's key; null while everything lies in its place. */
    var key by mutableStateOf<Any?>(null)
        private set

    /** Where it lay, in the window. */
    var bounds: Rect = Rect.Zero
        private set

    /** Whether [spot]'s element could be picked up (it is on the screen). */
    fun take(key: Any, spot: LiftSpot): Boolean {
        val place = spot.bounds() ?: return false
        bounds = place
        this.key = key
        return true
    }

    fun putBack() {
        key = null
    }
}

@Composable
internal fun rememberLift(): Lift {
    val layer = rememberGraphicsLayer()
    return remember(layer) { Lift(layer) }
}

/** Where an element that can be lifted lies now. */
internal class LiftSpot {
    private var coordinates: LayoutCoordinates? = null

    fun placed(at: LayoutCoordinates) {
        coordinates = at
    }

    fun bounds(): Rect? = coordinates?.takeIf { it.isAttached }?.let { Rect(it.positionInWindow(), it.size.toSize()) }
}

/** This element can be lifted: known by [key], its place kept in [spot]. */
internal fun Modifier.liftable(lift: Lift, key: Any, spot: LiftSpot): Modifier = this
    .onGloballyPositioned(spot::placed)
    .drawWithContent {
        if (lift.key == key) lift.layer.record { this@drawWithContent.drawContent() } else drawContent()
    }

/** One line of a lifted thing's menu. */
internal class LiftAction(val text: String, val icon: ImageVector, val danger: Boolean = false, val onClick: () -> Unit)

/** The ground drawn behind a lifted element that has none of its own (a row of the list). */
internal class LiftGround(val color: Color, val radius: Dp, val inset: Dp)

/** What the parts of a [LiftedMenu] can ask of it. */
@Stable
internal class LiftedScope internal constructor(
    /** 0 while it lies in its place, 1 when it is up. */
    val progress: () -> Float,
    /** The menu goes, and the element back to its place. */
    val close: () -> Unit,
)

/**
 * What is lifted, over the dimmed page, with [above] on it (the reactions)
 * and the [actions] under it. It stays where it lay when there is room, and
 * moves (or shrinks, when it is taller than the screen lets it) only as far
 * as it must for all of it to show. Both parts line up with the side the
 * element leans to ([atRight]; null: the reading side's start). [hangs] is
 * what the element lets hang under its own edge. [title] is what TalkBack
 * calls it.
 */
@Composable
internal fun LiftedMenu(
    lift: Lift,
    title: String,
    actions: List<LiftAction>,
    onClosed: () -> Unit,
    modifier: Modifier = Modifier,
    atRight: Boolean? = null,
    ground: LiftGround? = null,
    hangs: Dp = 0.dp,
    above: (@Composable LiftedScope.() -> Unit)? = null,
) {
    val t = AppTheme.template
    val reduced = LocalReducedMotion.current
    val up = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    val closed by rememberUpdatedState(onClosed)
    var leaving by remember { mutableStateOf(false) }
    val parts = remember(up, scope) {
        LiftedScope(progress = { up.value }) {
            if (!leaving) {
                leaving = true
                scope.launch {
                    up.animateTo(0f, tween(if (reduced) Motion.REDUCED_MS else Motion.SHORT_MS, easing = Motion.Standard))
                    lift.putBack()
                    closed()
                }
            }
        }
    }
    LaunchedEffect(up) { up.animateTo(1f, if (reduced) tween(Motion.REDUCED_MS) else spring(dampingRatio = 0.78f, stiffness = 480f)) }
    BackHandler(onBack = parts.close)
    val top = WindowInsets.statusBars
    val bottom = WindowInsets.ime.union(WindowInsets.navigationBars)
    val scrim = t.colors.scrim
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    val right = atRight ?: rtl
    Layout(
        content = {
            Box { above?.invoke(parts) }
            LiftedActions(actions, parts.close)
            // The element itself, drawn by its own layer.
            Box(
                Modifier.drawBehind {
                    if (ground != null) {
                        val inset = ground.inset.toPx()
                        drawRoundRect(ground.color, Offset(inset, 0f), Size(size.width - 2 * inset, size.height), CornerRadius(ground.radius.toPx()), alpha = up.value.coerceIn(0f, 1f))
                    }
                    drawLayer(lift.layer)
                },
            )
        },
        modifier = modifier
            .fillMaxSize()
            .drawBehind { drawRect(scrim, alpha = up.value.coerceIn(0f, 1f)) }
            .pointerInput(parts) { detectTapGestures { parts.close() } }
            .semantics {
                paneTitle = title
                dismiss { parts.close(); true }
            },
    ) { measurables, constraints ->
        val gap = LiftLayout.gap.roundToPx()
        val under = gap + hangs.roundToPx()
        val side = LiftLayout.side.roundToPx()
        val loose = Constraints(maxWidth = (constraints.maxWidth - 2 * side).coerceAtLeast(0))
        val head = measurables[0].measure(loose)
        val foot = measurables[1].measure(loose)
        val from = lift.bounds
        val thing = measurables[2].measure(Constraints.fixed(from.width.roundToInt(), from.height.roundToInt()))
        // The edge the parts line up with: the element's own, or the ground's under it.
        val inset = (ground?.inset ?: 0.dp).roundToPx()
        // What is as wide as the window has no room to grow.
        val rise = if ((thing.width - 2 * inset) * LiftLayout.RISE > constraints.maxWidth - 2 * inset) 1f else LiftLayout.RISE
        layout(constraints.maxWidth, constraints.maxHeight) {
            val origin = coordinates?.positionInWindow() ?: Offset.Zero
            val roof = top.getTop(this@Layout) + LiftLayout.edge.roundToPx() + if (head.height > 0) head.height + gap else 0
            val floor = constraints.maxHeight - bottom.getBottom(this@Layout) - LiftLayout.edge.roundToPx() - if (foot.height > 0) foot.height + under else 0
            val fit = if (thing.height == 0) 1f else ((floor - roof).toFloat() / thing.height).coerceIn(LiftLayout.LEAST, 1f)
            val tall = thing.height * fit
            val x = from.left - origin.x
            val lay = from.top - origin.y
            val y = lay.coerceIn(roof.toFloat(), maxOf(roof.toFloat(), floor - tall))
            val pivot = TransformOrigin(if (right) 1f else 0f, 0f)
            thing.placeWithLayer(x.roundToInt(), 0) {
                val p = up.value
                translationY = if (reduced) y else lay + (y - lay) * p
                val s = if (reduced) fit else 1f + (fit * rise - 1f) * p
                scaleX = s
                scaleY = s
                transformOrigin = pivot
            }
            fun edge(width: Int): Int =
                (if (right) (x + thing.width).roundToInt() - inset - width else x.roundToInt() + inset).coerceIn(side, maxOf(side, constraints.maxWidth - side - width))
            val partPivot = if (right) 1f else 0f
            if (head.height > 0) {
                head.placeWithLayer(edge(head.width), (y - gap - head.height).roundToInt()) { alpha = up.value.coerceIn(0f, 1f) }
            }
            if (foot.height > 0) {
                foot.placeWithLayer(edge(foot.width), (y + tall * rise + under).roundToInt()) {
                    val p = up.value
                    alpha = p.coerceIn(0f, 1f)
                    val s = if (reduced) 1f else 0.72f + 0.28f * p
                    scaleX = s
                    scaleY = s
                    transformOrigin = TransformOrigin(partPivot, 0f)
                }
            }
        }
    }
}

/** The menu under what is lifted: an icon and a word on each line, what cannot be undone in red. */
@Composable
private fun LiftedActions(actions: List<LiftAction>, close: () -> Unit) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(LiftLayout.radius)
    if (actions.isEmpty()) return
    Column(
        Modifier
            .width(IntrinsicSize.Max)
            .widthIn(min = LiftLayout.menuMin, max = LiftLayout.menuMax)
            .outerShadow(shape, t.shadows.raisedShadow)
            .clip(shape)
            .background(if (t.dark) t.colors.surface2 else t.colors.surface1)
            .insetShadow(shape, t.shadows.cardShadow)
            .pointerInput(Unit) { detectTapGestures { } }
            .padding(vertical = LiftLayout.menuPad),
    ) {
        for (action in actions) {
            val color = if (action.danger) t.colors.error else t.colors.text
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable(role = Role.Button) {
                        action.onClick()
                        close()
                    }
                    .heightIn(min = Space.minTouch)
                    .padding(horizontal = LiftLayout.rowPad),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(LiftLayout.rowGap),
            ) {
                Icon(action.icon, contentDescription = null, tint = if (action.danger) color else t.colors.text2, modifier = Modifier.size(LiftLayout.icon))
                Text(action.text, style = t.type.bodyStrong, color = color, modifier = Modifier.weight(1f).padding(vertical = Space.sm))
            }
        }
    }
}

private object LiftLayout {
    val gap = 8.dp

    /** What stays free at the window's sides, top and bottom. */
    val side = 12.dp
    val edge = 12.dp
    val radius = 20.dp
    val menuMin = 212.dp
    val menuMax = 300.dp
    val menuPad = 6.dp
    val rowPad = 16.dp
    val rowGap = 14.dp
    val icon = 21.dp

    /** How much larger what is lifted looks. */
    const val RISE = 1.03f

    /** The least a very long message shrinks to. */
    const val LEAST = 0.34f
}
