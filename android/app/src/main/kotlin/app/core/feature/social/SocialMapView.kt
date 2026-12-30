package app.core.feature.social

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.rememberNumbers
import app.core.i18n.brandString
import app.core.media.ImageLoading
import app.core.media.LocalRemoteImages
import app.core.model.LatLng
import app.core.model.SocialMapCell
import app.core.model.SocialMapTiles
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.glassSource
import app.core.ui.components.pressScale
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.Space
import coil3.compose.AsyncImage
import kotlinx.coroutines.delay
import kotlin.math.PI
import kotlin.math.atan
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.ln
import kotlin.math.log2
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

/** Web Mercator, as raster tile servers cut the world: positions to pixels of a world [world] pixels wide. */
internal object Mercator {
    private const val MAX_LAT = 85.05112878

    fun x(lng: Double, world: Double): Double = (lng + 180.0) / 360.0 * world

    fun y(lat: Double, world: Double): Double {
        val s = sin(lat.coerceIn(-MAX_LAT, MAX_LAT) * PI / 180.0)
        return (0.5 - ln((1 + s) / (1 - s)) / (4 * PI)) * world
    }

    fun lng(x: Double, world: Double): Double = x / world * 360.0 - 180.0

    fun lat(y: Double, world: Double): Double {
        val n = PI - 2.0 * PI * y / world
        return 180.0 / PI * atan(0.5 * (exp(n) - exp(-n)))
    }
}

/** Where the map looks: its centre and a zoom (tile levels, fractional while pinching). */
@Immutable
data class MapCamera(val lat: Double, val lng: Double, val zoom: Double) {
    companion object {
        val Saver: Saver<MapCamera?, List<Double>> = Saver(
            save = { camera -> camera?.let { listOf(it.lat, it.lng, it.zoom) } ?: emptyList() },
            restore = { values -> if (values.size == 3) MapCamera(values[0], values[1], values[2]) else null },
        )
    }
}

/** The box a camera shows on a [widthPx] × [heightPx] view: west, south, east, north. */
internal fun MapCamera.bounds(widthPx: Float, heightPx: Float, tilePx: Float): DoubleArray {
    val world = tilePx * 2.0.pow(zoom)
    val cx = Mercator.x(lng, world)
    val cy = Mercator.y(lat, world)
    val west = Mercator.lng(cx - widthPx / 2, world).coerceIn(-180.0, 180.0)
    val east = Mercator.lng(cx + widthPx / 2, world).coerceIn(-180.0, 180.0)
    val north = Mercator.lat((cy - heightPx / 2).coerceAtLeast(0.0), world)
    val south = Mercator.lat((cy + heightPx / 2).coerceAtMost(world), world)
    return doubleArrayOf(west, south, east, north)
}

internal object MapLayout {
    /** A tile's side on the screen at a whole zoom (256 px tiles drawn at 256 dp: labels stay readable). */
    val tile: Dp = 256.dp
    const val MIN_ZOOM = 3.0
    const val START_ZOOM = 11.0
    val bubbleMin: Dp = 48.dp
    val bubbleMax: Dp = 76.dp

    /** How much a bubble grows each time its people double. */
    const val DOUBLING = 6f
    val ring = 1.5.dp

    /** The light around a bubble, wider than it by this much. */
    const val HALO = 1.7f
    val controls: Dp = 16.dp
    val zoomIcon = 22.dp
    val creditSide = 8.dp
    val creditRound = 8.dp
    val note = 14.dp

    /** The reader's own area is about this far from its middle to its edge, on the ground and at least (at most) on the screen. */
    const val AREA_METERS = 8_500.0
    val areaLeast = 56.dp
    val areaMost = 240.dp
}

/**
 * Social's map: raster tiles from the panel's template ([tiles]; none, or a
 * screen without remote images, draws a plain grid), the cells' counts as
 * bubbles of glass at the cells' centres (never a person), pinch and drag to
 * move, double tap and the buttons to zoom. Always laid out left to right: a
 * map is not mirrored in Persian. [onBounds] hears the visible box after
 * every move (the model waits for the map to settle).
 *
 * Its first [top] lie under the page's header: what it looks at is in the
 * middle of the rest. [me] is the middle of the reader's own area, as rough
 * as the server gives it: a light over it, never a point.
 */
@Composable
fun SocialMapView(
    tiles: SocialMapTiles?,
    cells: List<SocialMapCell>,
    start: LatLng?,
    onBounds: (west: Double, south: Double, east: Double, north: Double) -> Unit,
    onCell: (SocialMapCell) -> Unit,
    modifier: Modifier = Modifier,
    me: LatLng? = null,
    top: Dp = 0.dp,
    /** Said over the map: there is nobody in what it shows. */
    note: String? = null,
) {
    val maxZoom = (tiles?.maxZoom ?: DEFAULT_MAX_ZOOM).toDouble()
    var saved by rememberSaveable(stateSaver = MapCamera.Saver) { mutableStateOf<MapCamera?>(null) }
    val camera = saved ?: start?.let { MapCamera(it.lat, it.lng, MapLayout.START_ZOOM) }
    val glass = rememberGlassBackdrop()
    // Where two come to lie over each other, the small one is over the large.
    val bubbles = remember(cells) { cells.sortedByDescending { it.count } }
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        BoxWithConstraints(modifier.clipToBounds().testTag(MAP_TAG)) {
            val t = AppTheme.template
            val density = LocalDensity.current
            val tilePx = with(density) { MapLayout.tile.toPx() }
            val widthPx = constraints.maxWidth.toFloat()
            val heightPx = constraints.maxHeight.toFloat()
            val topPx = with(density) { top.toPx() }
            if (camera == null) {
                Box(Modifier.matchParentSize().background(t.colors.surface2).padding(top = top), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = t.colors.text3, strokeWidth = SocialListLayout.spinnerLine, modifier = Modifier.size(SocialListLayout.spinner))
                }
                return@BoxWithConstraints
            }
            val middle = Offset(widthPx / 2, (topPx + heightPx) / 2)
            val current by rememberUpdatedState(camera)
            val move: (MapCamera) -> Unit = { saved = it }
            val zoomAt: (Double, Offset) -> Unit = { factor, focus ->
                val from = current
                val zoom = (from.zoom + log2(factor)).coerceIn(MapLayout.MIN_ZOOM, maxZoom)
                val worldFrom = tilePx * 2.0.pow(from.zoom)
                val worldTo = tilePx * 2.0.pow(zoom)
                // The point under the fingers stays under them.
                val px = Mercator.x(from.lng, worldFrom) + (focus.x - middle.x)
                val py = Mercator.y(from.lat, worldFrom) + (focus.y - middle.y)
                val scale = worldTo / worldFrom
                val cx = px * scale - (focus.x - middle.x)
                val cy = py * scale - (focus.y - middle.y)
                move(MapCamera(Mercator.lat(cy.coerceIn(0.0, worldTo), worldTo), wrapLng(Mercator.lng(cx, worldTo)), zoom))
            }
            LaunchedEffect(camera, widthPx, heightPx, topPx) {
                // As far down from its middle as it reaches up under the header: the counts there are ready before they come out.
                val box = camera.bounds(widthPx, heightPx + topPx, tilePx)
                onBounds(box[0], box[1], box[2], box[3])
            }
            // While the map moves, glass over it keeps the blur it has.
            LaunchedEffect(camera, glass) {
                glass.held = saved != null
                delay(RESTS_MS)
                glass.held = false
            }

            val world = tilePx * 2.0.pow(camera.zoom)
            val left = Mercator.x(camera.lng, world) - middle.x
            val above = Mercator.y(camera.lat, world) - middle.y
            Box(
                Modifier
                    .matchParentSize()
                    .pointerInput(maxZoom, middle) {
                        detectTransformGestures { centroid, pan, zoomChange, _ ->
                            if (zoomChange != 1f) zoomAt(zoomChange.toDouble(), centroid)
                            if (pan != Offset.Zero) {
                                val from = current
                                val w = tilePx * 2.0.pow(from.zoom)
                                val cx = Mercator.x(from.lng, w) - pan.x
                                val cy = (Mercator.y(from.lat, w) - pan.y).coerceIn(0.0, w)
                                move(from.copy(lat = Mercator.lat(cy, w), lng = wrapLng(Mercator.lng(cx, w))))
                            }
                        }
                    }
                    .pointerInput(maxZoom, middle) { detectTapGestures(onDoubleTap = { zoomAt(2.0, it) }) },
            ) {
                Box(Modifier.matchParentSize().background(t.colors.surface2).glassSource(glass)) {
                    Tiles(tiles, camera.zoom, maxZoom, left, above, widthPx, heightPx, tilePx)
                    if (me != null) OwnArea(Offset((Mercator.x(me.lng, world) - left).toFloat(), (Mercator.y(me.lat, world) - above).toFloat()), me.lat, world)
                }
                bubbles.forEach { cell ->
                    val x = Mercator.x(cell.lng, world) - left
                    val y = Mercator.y(cell.lat, world) - above
                    if (x < -BUBBLE_MARGIN || y < -BUBBLE_MARGIN || x > widthPx + BUBBLE_MARGIN || y > heightPx + BUBBLE_MARGIN) return@forEach
                    key(cell.id) { Bubble(cell, Offset(x.toFloat(), y.toFloat()), glass, onCell) }
                }
            }
            val bottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding() + MapLayout.controls
            if (note != null) MapNote(note, glass, Modifier.align(Alignment.TopCenter).padding(top = top + MapLayout.note, start = Space.gutter, end = Space.gutter))
            ZoomButtons(
                glass,
                Modifier.align(Alignment.BottomEnd).padding(end = MapLayout.controls, bottom = bottom),
                onIn = { zoomAt(2.0, middle) }.takeIf { camera.zoom < maxZoom },
                onOut = { zoomAt(0.5, middle) }.takeIf { camera.zoom > MapLayout.MIN_ZOOM },
            )
            tiles?.attribution?.takeIf { tiles.usable }?.let { MapCredit(it, Modifier.align(Alignment.BottomStart).padding(start = MapLayout.creditSide, bottom = bottom)) }
        }
    }
}

/** Whose map it is, as its licence asks: small, and readable on every tile. */
@Composable
private fun MapCredit(text: String, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Text(
        text,
        style = t.type.caption,
        color = t.colors.text2,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier.background(t.colors.surface1.copy(alpha = 0.85f), RoundedCornerShape(MapLayout.creditRound)).padding(horizontal = Space.sm, vertical = Space.xxs),
    )
}

@Composable
private fun MapNote(text: String, glass: GlassBackdrop, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    GlassBox(CircleShape, bubbleGlass(), modifier, glass, allowed = LocalBlur.current) {
        Text(text, style = t.type.section, color = t.colors.text, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = Space.lg, vertical = Space.sm))
    }
}

/** Nearer and further, on one piece of glass. */
@Composable
private fun ZoomButtons(glass: GlassBackdrop, modifier: Modifier, onIn: (() -> Unit)?, onOut: (() -> Unit)?) {
    val t = AppTheme.template
    GlassBox(RoundedCornerShape(t.radii.md), bubbleGlass(), modifier.width(Space.minTouch), glass, allowed = LocalBlur.current) {
        Column {
            ZoomButton(AppIcons.Plus, brandString(R.string.social_map_zoom_in), onIn)
            HorizontalDivider(color = t.colors.line)
            ZoomButton(AppIcons.Minus, brandString(R.string.social_map_zoom_out), onOut)
        }
    }
}

@Composable
private fun ZoomButton(icon: ImageVector, label: String, onClick: (() -> Unit)?) {
    Box(
        Modifier.size(Space.minTouch).clickable(enabled = onClick != null, role = Role.Button) { onClick?.invoke() }.semantics { contentDescription = label }.alpha(if (onClick != null) 1f else 0.35f),
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = null, tint = AppTheme.template.colors.text, modifier = Modifier.size(MapLayout.zoomIcon)) }
}

/** The tiles that cover the view at the nearest whole zoom, scaled to the fractional one; a grid without a source. The dark template sees them by night. */
@Composable
private fun Tiles(tiles: SocialMapTiles?, zoom: Double, maxZoom: Double, left: Double, top: Double, widthPx: Float, heightPx: Float, tilePx: Float) {
    val t = AppTheme.template
    val remote = LocalRemoteImages.current && tiles?.usable == true
    val level = floor(zoom).coerceIn(MapLayout.MIN_ZOOM, maxZoom).toInt()
    val side = tilePx * 2.0.pow(zoom - level)
    val count = 1 shl level
    val firstX = floor(left / side).toInt()
    val lastX = floor((left + widthPx) / side).toInt()
    val firstY = floor(top / side).toInt().coerceAtLeast(0)
    val lastY = floor((top + heightPx) / side).toInt().coerceAtMost(count - 1)
    if (!remote) {
        val line = t.colors.line
        Canvas(Modifier.size(with(LocalDensity.current) { widthPx.toDp() }, with(LocalDensity.current) { heightPx.toDp() })) {
            for (x in firstX..lastX + 1) {
                val at = (x * side - left).toFloat()
                drawLine(line, Offset(at, 0f), Offset(at, size.height))
            }
            for (y in firstY..lastY + 1) {
                val at = (y * side - top).toFloat()
                drawLine(line, Offset(0f, at), Offset(size.width, at))
            }
        }
        return
    }
    val context = LocalContext.current
    val sideDp = with(LocalDensity.current) { side.toFloat().toDp() }
    val filter = if (t.dark) Night else null
    for (y in firstY..lastY) {
        for (x in firstX..lastX) {
            val wrapped = Math.floorMod(x, count)
            val url = tiles.url(level, wrapped, y)
            key(url, x) {
                val request = remember(url) { ImageLoading.request(context, url, crossfade = false) }
                AsyncImage(
                    model = request,
                    contentDescription = null,
                    imageLoader = ImageLoading.loader(context),
                    contentScale = ContentScale.FillBounds,
                    colorFilter = filter,
                    modifier = Modifier
                        .offset { IntOffset((x * side - left).roundToInt(), (y * side - top).roundToInt()) }
                        .requiredSize(sideDp + 1.dp),
                )
            }
        }
    }
}

/**
 * A map made for day as it looks by night: almost without its colours, its
 * light turned round, and never as dark as the page nor as bright as words.
 */
private val Night: ColorFilter = run {
    val keep = 0.25f
    val rest = 1f - keep
    val weights = floatArrayOf(0.2126f, 0.7152f, 0.0722f)
    val ground = floatArrayOf(24f, 20f, 36f)
    val reach = 0.62f
    val rows = FloatArray(20)
    for (row in 0 until 3) {
        for (column in 0 until 3) rows[row * 5 + column] = -reach * (weights[column] * rest + if (row == column) keep else 0f)
        rows[row * 5 + 4] = reach * 255f + ground[row]
    }
    rows[18] = 1f
    ColorFilter.colorMatrix(ColorMatrix(rows))
}

/** The reader's own area as a light over the map: as wide as the area is on the ground, and nothing in its middle to point at. */
@Composable
private fun OwnArea(at: Offset, lat: Double, world: Double) {
    val glow = AppTheme.template.colors.primary
    Box(
        Modifier.size(1.dp).drawBehind {
            val meters = EARTH_METERS * cos(lat * PI / 180.0) / world
            val radius = (MapLayout.AREA_METERS / meters).toFloat().coerceIn(MapLayout.areaLeast.toPx(), MapLayout.areaMost.toPx())
            drawCircle(Brush.radialGradient(0f to glow.copy(alpha = 0.26f), 0.55f to glow.copy(alpha = 0.18f), 1f to glow.copy(alpha = 0f), center = at, radius = radius), radius, at)
        },
    )
}

/** Glass over the map: the page's own colour, clear enough for the streets to show through. */
@Composable
private fun bubbleGlass(): GlassStyle {
    val t = AppTheme.template
    return GlassStyle(
        fill = t.colors.surface1.copy(alpha = 0.72f),
        fallback = t.colors.surface1.copy(alpha = 0.94f),
        blur = t.sizes.glassBlur,
        stroke = t.colors.line,
        shadow = t.shadows.glassShadow,
    )
}

/** A cell's count on glass, centred on the cell's centre: larger for more people, in a light of the accent. */
@Composable
private fun Bubble(cell: SocialMapCell, at: Offset, glass: GlassBackdrop, onCell: (SocialMapCell) -> Unit) {
    val t = AppTheme.template
    val grow = (log2(cell.count.toDouble().coerceAtLeast(1.0)) * MapLayout.DOUBLING).toFloat().dp
    val size = (MapLayout.bubbleMin + grow).coerceAtMost(MapLayout.bubbleMax)
    val half = with(LocalDensity.current) { (size / 2).roundToPx() }
    val number = rememberNumbers()(cell.count)
    val described = brandString(R.string.social_map_cell, number)
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    val accent = t.colors.primary
    Box(
        Modifier
            .offset { IntOffset(at.x.roundToInt() - half, at.y.roundToInt() - half) }
            .size(size)
            .drawBehind {
                val wide = this.size.minDimension / 2f * MapLayout.HALO
                drawCircle(Brush.radialGradient(0.5f to accent.copy(alpha = 0.3f), 1f to accent.copy(alpha = 0f), radius = wide), wide)
            }
            .graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            }
            .clickable(interactionSource = interaction, indication = null, role = Role.Button) { onCell(cell) }
            .semantics { contentDescription = described }
            .testTag(BUBBLE_TAG_PREFIX + cell.id),
        contentAlignment = Alignment.Center,
    ) {
        GlassBox(CircleShape, bubbleGlass().copy(stroke = accent.copy(alpha = 0.55f)), Modifier.matchParentSize(), glass, allowed = LocalBlur.current) {
            Text(number, style = t.type.h3, color = accent, textAlign = TextAlign.Center, maxLines = 1)
        }
    }
}

private fun wrapLng(lng: Double): Double = ((lng + 180.0) % 360.0 + 360.0) % 360.0 - 180.0

private const val DEFAULT_MAX_ZOOM = 16
private const val BUBBLE_MARGIN = 80.0
private const val EARTH_METERS = 40_075_016.7

/** The map has come to rest: nothing moved it for this long. */
private const val RESTS_MS = 140L

const val MAP_TAG = "social.map"
const val BUBBLE_TAG_PREFIX = "social.cell."
