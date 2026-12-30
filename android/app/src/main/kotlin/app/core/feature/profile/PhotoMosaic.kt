package app.core.feature.profile

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import app.core.R
import app.core.feature.card.HeroLayout
import app.core.feature.card.photoEdge
import app.core.feature.onboarding.LocalPreview
import app.core.feature.onboarding.PhotoTile
import app.core.feature.onboarding.PhotosState
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.model.Photo
import app.core.model.PhotoStatus
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.PILL_FONT_SCALE_MAX
import app.core.ui.components.PhotoOrigin
import app.core.ui.components.PhotoPill
import app.core.ui.components.Pill
import app.core.ui.components.photoOrigin
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlin.math.roundToInt

/**
 * One's photos as they lead the page: the first one large, two small ones
 * beside it and the others in rows of three under it ([MosaicGrid]), then
 * the places still free, the next one in violet. Hold a photo and it comes
 * along with the finger; the others make room, each growing or shrinking
 * into its new place, and where it is let go is where it stays ([onMove]).
 * TalkBack has the same as actions of each photo.
 *
 * What is on its way up lies after the photos the server has, with how far
 * it is; one that did not get there is sent again with a tap. [main] marks
 * the main photo's place for a page that opens out of it; [least] places
 * are there before the first photo is.
 */
@Composable
internal fun PhotoMosaic(
    photos: PhotosState,
    onAdd: () -> Unit,
    onRetry: (String) -> Unit,
    onMove: (Int, Int) -> Unit,
    onRemove: (String) -> Unit,
    modifier: Modifier = Modifier,
    main: PhotoOrigin? = null,
    least: Int = MosaicGrid.LEAST,
) {
    val uploaded = photos.tiles.filterIsInstance<PhotoTile.Uploaded>()
    val keys = uploaded.map { it.key }
    val hand = remember { MosaicHand() }
    LaunchedEffect(keys, hand.key) {
        // Gone while it was in the hand (taken away on another phone).
        if (hand.key?.let { it in keys } == false) hand.landed()
        // The order in the hand is the one on screen until the photos themselves have taken it.
        if (hand.key == null) hand.forgetOrder()
    }
    val order = hand.order?.takeIf { it.toSet() == keys.toSet() } ?: keys
    val byKey = photos.tiles.associateBy { it.key }
    val filled = order.mapNotNull { byKey[it] } + photos.tiles.filter { it !is PhotoTile.Uploaded }
    val slots = MosaicGrid.slots(filled.size, photos.max, least)
    val names = remember { TileNames() }
    val named = names.of(filled.map { it.key })
    // With a photo in the hand there are only photos: the crosses and the words come back when it is let go.
    val signs = animateFloatAsState(if (hand.key == null) 1f else 0f, if (LocalReducedMotion.current) snap() else tween(Motion.SHORT_MS, easing = Motion.Standard), label = "signs")

    BoxWithConstraints(modifier.fillMaxWidth()) {
        val density = LocalDensity.current
        val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
        val width = constraints.maxWidth.toFloat()
        val grid = remember(width, density, rtl) { MosaicGrid(width, with(density) { MosaicLayout.gap.toPx() }, rtl) }
        Box(
            Modifier.fillMaxWidth().height(with(density) { grid.height(slots).toDp() }).reorderable(grid, hand, keys, photos.busy, onMove),
            // The grid tells the places from the left, whatever way the page reads.
            contentAlignment = AbsoluteAlignment.TopLeft,
        ) {
            filled.forEachIndexed { index, tile ->
                key(named[index]) {
                    MosaicSpot(grid.slot(index), tile.key, hand) {
                        PictureTile(
                            tile, index, uploaded.size, { signs.value }, onMove,
                            onRetry = { onRetry(tile.key) },
                            onRemove = { onRemove(tile.key) },
                            modifier = if (index == 0 && main != null) Modifier.photoOrigin(main, AppTheme.template.radii.tile) else Modifier,
                        )
                    }
                }
            }
            for (index in filled.size until slots) {
                key("free:$index") {
                    MosaicSpot(grid.slot(index), null, hand) { FreeTile(next = index == filled.size, first = index == 0, onAdd = onAdd) }
                }
            }
        }
    }
}

/** The photo in the hand: which one, where the finger is, and the order it makes on its way. */
@Stable
private class MosaicHand {
    var key by mutableStateOf<String?>(null)
        private set
    var order by mutableStateOf<List<String>?>(null)
        private set

    /** The finger is off it; it stays where it was let go until its tile takes it from there. */
    var letGo by mutableStateOf(false)
        private set
    private var finger by mutableStateOf(Offset.Zero)

    /** Where in the tile the finger holds it, as shares of its size: it stays there when the tile shrinks. */
    private var grip = Offset.Zero
    private var from = -1

    fun take(index: Int, at: Offset, slot: Rect, keys: List<String>) {
        grip = Offset((at.x - slot.left) / slot.width, (at.y - slot.top) / slot.height)
        finger = at
        from = index
        order = keys
        letGo = false
        key = keys[index]
    }

    /** The finger is [at] now, over the place [slot] (-1 for none); true when the photo changed places with it. */
    fun move(at: Offset, slot: Int): Boolean {
        val held = key ?: return false
        val now = order ?: return false
        finger = at
        val here = now.indexOf(held)
        if (slot < 0 || slot == here) return false
        order = now.toMutableList().apply { add(slot, removeAt(here)) }
        return true
    }

    /** Off the finger: the move it made if it is [kept], or null for none. */
    fun release(kept: Boolean): Pair<Int, Int>? {
        val held = key ?: return null
        letGo = true
        val to = order?.indexOf(held) ?: from
        if (!kept) order = null
        return (from to to).takeIf { kept && to != from }
    }

    /** Its tile has it again. */
    fun landed() {
        key = null
        letGo = false
    }

    suspend fun forgetOrder() {
        repeat(2) { withFrameNanos { } }
        order = null
    }

    /** Where a tile of [size] is under the finger. */
    fun place(size: Size): Rect = Rect(Offset(finger.x - grip.x * size.width, finger.y - grip.y * size.height), size)
}

/** Hold and drag: the photo under the finger comes along, and takes the place it is held over. */
@Composable
private fun Modifier.reorderable(grid: MosaicGrid, hand: MosaicHand, keys: List<String>, busy: Boolean, onMove: (Int, Int) -> Unit): Modifier {
    val haptics = rememberHaptics()
    // The gesture outlives the compositions of a drag: it reads the latest of these.
    val photos by rememberUpdatedState(keys)
    val waiting by rememberUpdatedState(busy)
    val moved by rememberUpdatedState(onMove)
    return pointerInput(grid) {
        detectDragGesturesAfterLongPress(
            onDragStart = { at ->
                val index = grid.at(at, photos.size)
                if (index >= 0 && !waiting && hand.key == null) {
                    hand.take(index, at, grid.slot(index), photos)
                    haptics(Touch.Lift)
                }
            },
            onDrag = { change, _ ->
                if (hand.key != null && !hand.letGo) {
                    change.consume()
                    if (hand.move(change.position, grid.at(change.position, photos.size))) haptics(Touch.Select)
                }
            },
            onDragEnd = { hand.release(kept = true)?.let { (from, to) -> moved(from, to) } },
            onDragCancel = { hand.release(kept = false) },
        )
    }
}

/**
 * What lies at [slot], and on its way there from where it was: laid out once
 * for its new place and moved, grown or shrunk as it is drawn. In the hand
 * it follows the finger, a little lifted.
 */
@Composable
private fun MosaicSpot(slot: Rect, key: String?, hand: MosaicHand, content: @Composable () -> Unit) {
    val calm = LocalReducedMotion.current
    val way = remember { Animatable(slot, Rect.VectorConverter) }
    val held = key != null && hand.key == key
    val letGo = held && hand.letGo
    LaunchedEffect(slot, letGo) {
        when {
            // Out of the hand from where it is; the landing starts this anew, for the way to its place.
            letGo -> {
                way.snapTo(hand.place(way.value.size))
                hand.landed()
            }
            calm -> way.snapTo(slot)
            else -> way.animateTo(slot, spring(dampingRatio = 0.82f, stiffness = 520f))
        }
    }
    val lift = animateFloatAsState(if (held && !letGo) 1f else 0f, if (calm) snap() else tween(Motion.SHORT_MS, easing = Motion.Standard), label = "lift")
    val above by remember { derivedStateOf { lift.value > 0f } }
    val shape = RoundedCornerShape(AppTheme.template.radii.tile)
    Box(
        Modifier
            .zIndex(if (held || above) 1f else 0f)
            .layout { measurable, _ ->
                val placed = measurable.measure(Constraints.fixed(slot.width.roundToInt(), slot.height.roundToInt()))
                layout(placed.width, placed.height) { placed.place(0, 0) }
            }
            .graphicsLayer {
                val at = if (key != null && hand.key == key) hand.place(way.value.size) else way.value
                val up = 1f + MosaicLayout.LIFT * lift.value
                scaleX = at.width / size.width * up
                scaleY = at.height / size.height * up
                translationX = at.left - at.width * (up - 1f) / 2f
                translationY = at.top - at.height * (up - 1f) / 2f
                transformOrigin = TransformOrigin(0f, 0f)
                this.shape = shape
                shadowElevation = MosaicLayout.lifted.toPx() * lift.value
            },
    ) { content() }
}

/** A photo's tile: the picture, and over it ([signs] of 1, as clear as that) what the server or its way up says about it and the cross that takes it away. */
@Composable
private fun PictureTile(tile: PhotoTile, index: Int, count: Int, signs: () -> Float, onMove: (Int, Int) -> Unit, onRetry: () -> Unit, onRemove: () -> Unit, modifier: Modifier) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.tile)
    val refused = tile is PhotoTile.Failed || (tile is PhotoTile.Uploaded && tile.photo.status == PhotoStatus.Rejected)
    Box(
        modifier
            .fillMaxSize()
            .clip(shape)
            .background(t.colors.photoPlaceholder)
            .then(if (refused) Modifier.border(MosaicLayout.edge, t.colors.error, shape) else Modifier.photoEdge(shape))
            .then(
                when (tile) {
                    is PhotoTile.Uploaded -> Modifier.photoSaid(tile, index, count, onMove, onRemove)
                    is PhotoTile.Uploading -> brandString(R.string.photo_uploading).let { said -> Modifier.semantics { contentDescription = said } }
                    is PhotoTile.Failed -> Modifier.failureSaid(onRetry)
                },
            ),
    ) {
        Picture(tile)
        Box(Modifier.matchParentSize().graphicsLayer { alpha = signs() }) {
            when (tile) {
                is PhotoTile.Uploaded -> PhotoTags(main = index == 0, status = statusText(tile.photo.status))
                is PhotoTile.Uploading -> UploadRing(tile.progress)
                is PhotoTile.Failed -> RetrySign(onRetry)
            }
            RemoveCross(onRemove)
        }
    }
}

/** The picture itself, the same one while it goes up and once it is there: this phone's own copy, else the server's. */
@Composable
private fun BoxScope.Picture(tile: PhotoTile) {
    val (file, photo) = when (tile) {
        is PhotoTile.Uploaded -> tile.preview to tile.photo
        is PhotoTile.Uploading -> tile.preview to null
        is PhotoTile.Failed -> tile.preview to null
    }
    val shown = when (tile) {
        is PhotoTile.Uploaded -> 1f
        is PhotoTile.Uploading -> MosaicLayout.UPLOADING
        is PhotoTile.Failed -> MosaicLayout.FAILED
    }
    val clear = animateFloatAsState(shown, tween(Motion.MEDIUM_MS), label = "clear")
    val whole = Modifier.matchParentSize().graphicsLayer { alpha = clear.value }
    if (file != null || photo == null) {
        LocalPreview(file, whole, alignment = HeroLayout.cut)
    } else {
        PhotoImage(Photo(photo.id, photo.w, photo.h, photo.blurhash, photo.url.orEmpty()), contentDescription = null, modifier = whole, alignment = HeroLayout.cut)
    }
}

@Composable
private fun statusText(status: PhotoStatus): String? = when (status) {
    PhotoStatus.Processing, PhotoStatus.Review -> brandString(R.string.photo_status_review)
    PhotoStatus.Rejected -> brandString(R.string.photo_status_rejected)
    else -> null
}

/** Which photo it is and how it stands, and as actions what a finger does by holding and dragging. */
@Composable
private fun Modifier.photoSaid(tile: PhotoTile.Uploaded, index: Int, count: Int, onMove: (Int, Int) -> Unit, onRemove: () -> Unit): Modifier {
    val photo = tile.photo
    val said = buildString {
        append(brandString(R.string.photo_position, index + 1, count))
        if (index == 0) append(", ").append(brandString(R.string.photo_main))
        append(", ").append(statusText(photo.status) ?: brandString(R.string.photo_status_approved))
        photo.rejectReason?.takeIf { photo.status == PhotoStatus.Rejected }?.let { append(": ").append(it) }
    }
    val makeMain = brandString(R.string.photo_make_main)
    val earlier = brandString(R.string.photo_move_earlier)
    val later = brandString(R.string.photo_move_later)
    val remove = brandString(R.string.ui_remove_photo)
    return semantics {
        contentDescription = said
        customActions = buildList {
            if (index > 0) {
                add(CustomAccessibilityAction(makeMain) { onMove(index, 0); true })
                add(CustomAccessibilityAction(earlier) { onMove(index, index - 1); true })
            }
            if (index in 0 until count - 1) add(CustomAccessibilityAction(later) { onMove(index, index + 1); true })
            add(CustomAccessibilityAction(remove) { onRemove(); true })
        }
    }
}

@Composable
private fun Modifier.failureSaid(onRetry: () -> Unit): Modifier {
    val said = brandString(R.string.photo_upload_failed)
    val again = brandString(R.string.action_try_again)
    return semantics {
        contentDescription = said
        role = Role.Button
        customActions = listOf(CustomAccessibilityAction(again) { onRetry(); true })
    }
}

/** «اصلی» on the photo that leads the page, and over it how the server stands to it while it has not said yes. */
@Composable
private fun BoxScope.PhotoTags(main: Boolean, status: String?) {
    if (!main && status == null) return
    PhotoType {
        Column(Modifier.align(Alignment.BottomStart).padding(MosaicLayout.tag), verticalArrangement = Arrangement.spacedBy(MosaicLayout.tagGap)) {
            if (status != null) PhotoPill(status)
            if (main) Pill(brandString(R.string.photo_main))
        }
    }
}

/** How far it is on its way up, on a dark disc that a bright photo does not swallow. */
@Composable
internal fun BoxScope.UploadRing(progress: Float) {
    GlassBox(CircleShape, GlassStyle.photoChrome(), Modifier.align(Alignment.Center).size(MosaicLayout.sign), contentAlignment = Alignment.Center) {
        WorkRing(progress, AppTheme.template.colors.onGlass, Modifier.size(MosaicLayout.ring))
    }
}

/** A ring that fills with [progress]; it only turns while nobody can say how far that is. */
@Composable
internal fun WorkRing(progress: Float, color: Color, modifier: Modifier) {
    val track = color.copy(alpha = 0.3f)
    if (progress in 0.001f..0.999f) {
        CircularProgressIndicator(progress = { progress }, color = color, trackColor = track, strokeWidth = MosaicLayout.ringLine, modifier = modifier)
    } else {
        CircularProgressIndicator(color = color, trackColor = track, strokeWidth = MosaicLayout.ringLine, modifier = modifier)
    }
}

/** The whole tile sends it again; the sign says so. */
@Composable
private fun BoxScope.RetrySign(onRetry: () -> Unit) {
    val again = brandString(R.string.action_try_again)
    Box(Modifier.matchParentSize().clickable(onClickLabel = again, onClick = onRetry), contentAlignment = Alignment.Center) {
        GlassBox(CircleShape, GlassStyle.photoChrome(), Modifier.size(MosaicLayout.sign), contentAlignment = Alignment.Center) {
            Icon(AppIcons.Rotate, contentDescription = null, tint = AppTheme.template.colors.onGlass, modifier = Modifier.size(MosaicLayout.sign / 2))
        }
    }
}

/** A small cross in the corner, with room for a finger around it. */
@Composable
private fun BoxScope.RemoveCross(onRemove: () -> Unit) {
    val remove = brandString(R.string.ui_remove_photo)
    Box(
        Modifier
            .align(Alignment.TopEnd)
            .size(MosaicLayout.target)
            .clickable(interactionSource = null, indication = null, role = Role.Button, onClick = onRemove)
            .semantics { contentDescription = remove }
            .padding(MosaicLayout.crossInset),
        contentAlignment = Alignment.TopEnd,
    ) {
        GlassBox(CircleShape, GlassStyle.photoChip(), Modifier.size(MosaicLayout.cross), contentAlignment = Alignment.Center) {
            Icon(AppIcons.CloseBold, contentDescription = null, tint = AppTheme.template.colors.onPhoto, modifier = Modifier.size(MosaicLayout.cross / 2))
        }
    }
}

/** A place still free: the [next] one asks for a photo in violet, the others wait. The [first] of none is the main photo's. */
@Composable
private fun FreeTile(next: Boolean, first: Boolean, onAdd: () -> Unit) {
    val t = AppTheme.template
    val label = brandString(R.string.onboarding_photos_add)
    val shape = RoundedCornerShape(t.radii.tile)
    val ink = if (next) t.tints.violet.ink else t.colors.text3
    Column(
        Modifier
            .fillMaxSize()
            .pressable(onAdd)
            .semantics { contentDescription = label }
            .freePlace(shape, next),
        verticalArrangement = Arrangement.spacedBy(MosaicLayout.tagGap * 2, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier.size(if (first) MosaicLayout.addFirst else MosaicLayout.add).background(if (next) t.colors.surface1 else Color.Transparent, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(if (first) AppIcons.Camera else AppIcons.Plus, contentDescription = null, tint = ink, modifier = Modifier.size(MosaicLayout.addIcon))
        }
        if (first) PhotoType { Text(brandString(R.string.onboarding_photos_main), style = t.type.chipStrong, color = ink, textAlign = TextAlign.Center) }
    }
}

/** The ground of what is not filled in yet: tinted where it is the [next] thing to do, else quiet, with a dashed edge where the template draws one. */
@Composable
internal fun Modifier.freePlace(shape: RoundedCornerShape, next: Boolean = false): Modifier {
    val t = AppTheme.template
    val edge = if (next) t.tints.violet.ink.copy(alpha = MosaicLayout.NEXT_EDGE) else t.colors.tileEmptyLine
    return background(if (next) t.tints.violet.fill else t.colors.surfaceEmpty, shape).drawBehind {
        if (edge.alpha == 0f) return@drawBehind
        val line = MosaicLayout.dashLine.toPx()
        val dash = MosaicLayout.dash.toPx()
        drawRoundRect(
            edge,
            topLeft = Offset(line / 2f, line / 2f),
            size = Size(size.width - line, size.height - line),
            cornerRadius = CornerRadius(shape.topStart.toPx(size, this)),
            style = Stroke(line, pathEffect = PathEffect.dashPathEffect(floatArrayOf(dash, dash))),
        )
    }
}

/** The places of the first photos while they are read. */
@Composable
internal fun MosaicSkeleton() {
    val shape = RoundedCornerShape(AppTheme.template.radii.tile)
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val density = LocalDensity.current
        val grid = MosaicGrid(constraints.maxWidth.toFloat(), with(density) { MosaicLayout.gap.toPx() }, LocalLayoutDirection.current == LayoutDirection.Rtl)
        val slots = MosaicGrid.slots(0, MosaicLayout.SKELETON)
        Box(Modifier.fillMaxWidth().height(with(density) { grid.height(slots).toDp() }), contentAlignment = AbsoluteAlignment.TopLeft) {
            repeat(slots) { index ->
                val slot = grid.slot(index)
                Box(
                    Modifier
                        .absoluteOffset { IntOffset(slot.left.roundToInt(), slot.top.roundToInt()) }
                        .size(with(density) { slot.width.toDp() }, with(density) { slot.height.toDp() })
                        .skeleton(shape),
                )
            }
        }
    }
}

/** Words on a small photo follow the text size only as far as the photo has room for them. */
@Composable
private fun PhotoType(content: @Composable () -> Unit) {
    val density = LocalDensity.current
    CompositionLocalProvider(LocalDensity provides Density(density.density, minOf(density.fontScale, PILL_FONT_SCALE_MAX)), content = content)
}

private object MosaicLayout {
    val gap = 8.dp

    /** In the hand a photo is this much larger, and its shadow this high. */
    const val LIFT = 0.05f
    val lifted = 18.dp

    const val UPLOADING = 0.55f
    const val FAILED = 0.4f
    val edge = 2.dp

    val target = 48.dp
    val cross = 24.dp
    val crossInset = 7.dp

    val tag = 8.dp
    val tagGap = 4.dp
    val sign = 40.dp
    val ring = 26.dp
    val ringLine = 2.5.dp

    val add = 40.dp
    val addFirst = 56.dp
    val addIcon = 22.dp
    val dash = 5.dp
    val dashLine = 1.5.dp
    const val NEXT_EDGE = 0.45f
    const val SKELETON = 6
}
