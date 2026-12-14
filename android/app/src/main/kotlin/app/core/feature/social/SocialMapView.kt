package app.core.feature.social

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.key
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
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
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.media.ImageLoading
import app.core.media.LocalRemoteImages
import app.core.model.LatLng
import app.core.model.SocialMapCell
import app.core.model.SocialMapTiles
import app.core.ui.components.AppIconButton
import app.core.ui.components.IconButtonKind
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import coil3.compose.AsyncImage
import kotlin.math.PI
import kotlin.math.atan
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
    val bubbleMin: Dp = 40.dp
    val bubbleMax: Dp = 64.dp
    val controls: Dp = 12.dp
}

/**
 * Social's map: raster tiles from the panel's template ([tiles]; none, or a
 * screen without remote images, draws a plain grid), the cells' counts as
 * bubbles at the cells' centres (never a person), pinch and drag to move,
 * double tap and the buttons to zoom. Always laid out left to right: a map
 * is not mirrored in Persian. [onBounds] hears the visible box after every
 * move (the model waits for the map to settle).
 */
@Composable
fun SocialMapView(
    tiles: SocialMapTiles?,
    cells: List<SocialMapCell>,
    start: LatLng?,
    onBounds: (west: Double, south: Double, east: Double, north: Double) -> Unit,
    onCell: (SocialMapCell) -> Unit,
    modifier: Modifier = Modifier,
) {
    val maxZoom = (tiles?.maxZoom ?: DEFAULT_MAX_ZOOM).toDouble()
    var saved by rememberSaveable(stateSaver = MapCamera.Saver) { mutableStateOf<MapCamera?>(null) }
    val camera = saved ?: start?.let { MapCamera(it.lat, it.lng, MapLayout.START_ZOOM) }
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        BoxWithConstraints(modifier.clipToBounds().testTag(MAP_TAG)) {
            val t = AppTheme.template
            val density = LocalDensity.current
            val tilePx = with(density) { MapLayout.tile.toPx() }
            val widthPx = constraints.maxWidth.toFloat()
            val heightPx = constraints.maxHeight.toFloat()
            if (camera == null) {
                Box(Modifier.matchParentSize().background(t.colors.surface2))
                return@BoxWithConstraints
            }
            val current by rememberUpdatedState(camera)
            val move: (MapCamera) -> Unit = { saved = it }
            val zoomAt: (Double, Offset) -> Unit = { factor, focus ->
                val from = current
                val zoom = (from.zoom + log2(factor)).coerceIn(MapLayout.MIN_ZOOM, maxZoom)
                val worldFrom = tilePx * 2.0.pow(from.zoom)
                val worldTo = tilePx * 2.0.pow(zoom)
                // The point under the fingers stays under them.
                val px = Mercator.x(from.lng, worldFrom) + (focus.x - widthPx / 2)
                val py = Mercator.y(from.lat, worldFrom) + (focus.y - heightPx / 2)
                val scale = worldTo / worldFrom
                val cx = px * scale - (focus.x - widthPx / 2)
                val cy = py * scale - (focus.y - heightPx / 2)
                move(MapCamera(Mercator.lat(cy.coerceIn(0.0, worldTo), worldTo), wrapLng(Mercator.lng(cx, worldTo)), zoom))
            }
            LaunchedEffect(camera, widthPx, heightPx) {
                val box = camera.bounds(widthPx, heightPx, tilePx)
                onBounds(box[0], box[1], box[2], box[3])
            }

            val world = tilePx * 2.0.pow(camera.zoom)
            val left = Mercator.x(camera.lng, world) - widthPx / 2
            val top = Mercator.y(camera.lat, world) - heightPx / 2
            Box(
                Modifier
                    .matchParentSize()
                    .background(t.colors.surface2)
                    .pointerInput(maxZoom) {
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
                    .pointerInput(maxZoom) { detectTapGestures(onDoubleTap = { zoomAt(2.0, it) }) },
            ) {
                Tiles(tiles, camera.zoom, maxZoom, left, top, widthPx, heightPx, tilePx)
                cells.forEach { cell ->
                    val x = Mercator.x(cell.lng, world) - left
                    val y = Mercator.y(cell.lat, world) - top
                    if (x < -BUBBLE_MARGIN || y < -BUBBLE_MARGIN || x > widthPx + BUBBLE_MARGIN || y > heightPx + BUBBLE_MARGIN) return@forEach
                    Bubble(cell, Offset(x.toFloat(), y.toFloat()), onCell)
                }
            }
            Column(Modifier.align(Alignment.BottomEnd).padding(MapLayout.controls)) {
                AppIconButton(
                    icon = AppIcons.Plus,
                    contentDescription = brandString(R.string.social_map_zoom_in),
                    onClick = { zoomAt(2.0, Offset(widthPx / 2, heightPx / 2)) },
                    kind = IconButtonKind.Tonal,
                    enabled = camera.zoom < maxZoom,
                )
                AppIconButton(
                    icon = AppIcons.Minus,
                    contentDescription = brandString(R.string.social_map_zoom_out),
                    onClick = { zoomAt(0.5, Offset(widthPx / 2, heightPx / 2)) },
                    kind = IconButtonKind.Tonal,
                    enabled = camera.zoom > MapLayout.MIN_ZOOM,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }
            val attribution = tiles?.attribution?.takeIf { tiles.usable }
            if (attribution != null) {
                Text(
                    attribution,
                    style = t.type.labelSm,
                    color = t.colors.text2,
                    maxLines = 1,
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(6.dp)
                        .background(t.colors.surface1.copy(alpha = 0.85f), RoundedCornerShape(6.dp))
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                )
            }
        }
    }
}

/** The tiles that cover the view at the nearest whole zoom, scaled to the fractional one; a grid without a source. */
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
                    modifier = Modifier
                        .offset { IntOffset((x * side - left).roundToInt(), (y * side - top).roundToInt()) }
                        .requiredSize(sideDp + 1.dp),
                )
            }
        }
    }
}

/** A cell's count, centred on the cell's centre; bigger for more people. */
@Composable
private fun Bubble(cell: SocialMapCell, at: Offset, onCell: (SocialMapCell) -> Unit) {
    val t = AppTheme.template
    val grow = (log2(cell.count.toDouble().coerceAtLeast(1.0)) * 6).toFloat().dp
    val size = (MapLayout.bubbleMin + grow).coerceAtMost(MapLayout.bubbleMax)
    val half = with(LocalDensity.current) { (size / 2).roundToPx() }
    val number = app.core.i18n.Numerals.format(cell.count, app.core.i18n.screenLanguage())
    val described = brandString(R.string.social_map_cell, number)
    Box(
        Modifier
            .offset { IntOffset(at.x.roundToInt() - half, at.y.roundToInt() - half) }
            .size(size)
            .background(t.paints.primaryFill, CircleShape)
            .border(2.dp, t.colors.surface1, CircleShape)
            .clickable(role = Role.Button) { onCell(cell) }
            .semantics { contentDescription = described }
            .testTag(BUBBLE_TAG_PREFIX + cell.id),
        contentAlignment = Alignment.Center,
    ) {
        Text(number, style = t.type.label, color = t.colors.onPrimary, textAlign = TextAlign.Center, maxLines = 1)
    }
}

private fun wrapLng(lng: Double): Double = ((lng + 180.0) % 360.0 + 360.0) % 360.0 - 180.0

private const val DEFAULT_MAX_ZOOM = 16
private const val BUBBLE_MARGIN = 80.0

const val MAP_TAG = "social.map"
const val BUBBLE_TAG_PREFIX = "social.cell."
