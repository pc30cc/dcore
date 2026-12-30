package app.core.feature.profile

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.ClipOp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.core.graphics.scale
import app.core.media.SourceVideo
import app.core.ui.theme.AppTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn

/**
 * A long clip from its start to its end as small pictures, and over them a
 * frame around the part that is kept: it is dragged along the film, or comes
 * to where the film is tapped. [share] of the clip fits the frame, [fraction]
 * is where it stands between its first and its last place, as on a slider,
 * and [at] is where in the clip it plays now (0 to 1; null while nothing
 * does). TalkBack has it as a slider called [name] that says [said].
 */
@Composable
internal fun FilmStrip(
    frames: List<ImageBitmap?>,
    share: Float,
    fraction: Float,
    onFraction: (Float) -> Unit,
    at: () -> Float?,
    name: String,
    said: String,
    modifier: Modifier = Modifier,
) {
    val t = AppTheme.template
    var width by remember { mutableIntStateOf(0) }
    val density = LocalDensity.current
    val place by rememberUpdatedState(fraction)
    val moved by rememberUpdatedState(onFraction)
    val part by rememberUpdatedState(share)

    fun frameWidth(): Float = with(density) { (width * part).coerceAtLeast(FilmLayout.least.toPx()).coerceAtMost(width.toFloat()) }
    fun room(): Float = (width - frameWidth()).coerceAtLeast(1f)
    val drag = rememberDraggableState { delta -> moved((place + delta / room()).coerceIn(0f, 1f)) }
    val veil = t.colors.surfaceSheet.copy(alpha = FilmLayout.VEIL)
    val frame = t.paints.sliderFill
    Row(
        modifier
            .fillMaxWidth()
            .height(FilmLayout.high)
            .onSizeChanged { width = it.width }
            .pointerInput(Unit) { detectTapGestures { moved(((it.x - frameWidth() / 2f) / room()).coerceIn(0f, 1f)) } }
            .draggable(drag, Orientation.Horizontal)
            .semantics {
                contentDescription = name
                stateDescription = said
                progressBarRangeInfo = ProgressBarRangeInfo(fraction, 0f..1f)
                setProgress { target ->
                    moved(target.coerceIn(0f, 1f))
                    true
                }
            }
            .drawWithContent {
                val wide = frameWidth()
                val kept = Rect(Offset(room() * place, 0f), Size(wide, size.height))
                val round = CornerRadius(FilmLayout.corner.toPx())
                val hole = Path().apply { addRoundRect(RoundRect(kept, round)) }
                drawContent()
                clipPath(hole, ClipOp.Difference) { drawRect(veil) }
                around(kept, round, frame)
                at()?.let { playing(kept, it) }
            }
            .clip(RoundedCornerShape(FilmLayout.corner)),
    ) {
        frames.forEach { picture ->
            val cell = Modifier.weight(1f).fillMaxHeight()
            if (picture != null) {
                Image(picture, contentDescription = null, contentScale = ContentScale.Crop, modifier = cell)
            } else {
                Box(cell.background(t.colors.photoPlaceholder))
            }
        }
    }
}

/** The frame, its line inside the part it keeps. */
private fun DrawScope.around(kept: Rect, round: CornerRadius, paint: Brush) {
    val line = FilmLayout.line.toPx()
    drawRoundRect(paint, kept.topLeft + Offset(line / 2f, line / 2f), Size(kept.width - line, kept.height - line), round, style = Stroke(line))
}

/** Where it plays: a white line that stays inside the frame. */
private fun DrawScope.playing(kept: Rect, at: Float) {
    val width = FilmLayout.needle.toPx()
    val inset = FilmLayout.line.toPx() + width
    val x = (size.width * at).coerceIn(kept.left + inset, (kept.right - inset).coerceAtLeast(kept.left + inset))
    drawRoundRect(Color.White, Offset(x - width / 2f, inset), Size(width, kept.height - 2 * inset), CornerRadius(width / 2f))
}

/** Pictures of [source] spread over its length, enough for a strip [width] px wide; each is there as soon as it is read, null until then. */
@Composable
internal fun rememberFilm(source: Uri, video: SourceVideo, width: Int): List<ImageBitmap?> {
    val context = LocalContext.current
    val high = with(LocalDensity.current) { FilmLayout.high.roundToPx() }
    val count = (width / (high * FilmLayout.CELL)).toInt().coerceIn(1, FilmLayout.MOST)
    val frames = remember(source, count) { mutableStateListOf(*arrayOfNulls<ImageBitmap>(count)) }
    LaunchedEffect(source, count) {
        film(context.applicationContext, source, video, count, high).collect { (index, picture) -> frames[index] = picture.asImageBitmap() }
    }
    return frames
}

/** [count] frames of [source], each at the middle of its share of it, read off the main thread; none from a file that cannot be read. */
private fun film(context: Context, source: Uri, video: SourceVideo, count: Int, high: Int): Flow<Pair<Int, Bitmap>> = flow {
    val retriever = MediaMetadataRetriever()
    try {
        if (runCatching { retriever.setDataSource(context, source) }.isFailure) return@flow
        repeat(count) { index ->
            val at = video.durationMs * 1_000 * (2 * index + 1) / (2 * count)
            runCatching { frameAt(retriever, at, high) }.getOrNull()?.let { emit(index to it) }
        }
    } finally {
        runCatching { retriever.release() }
    }
}.flowOn(Dispatchers.IO)

/** The frame nearest to [at] (microseconds) that stands on its own, no larger than a cell of the strip needs. */
private fun frameAt(retriever: MediaMetadataRetriever, at: Long, high: Int): Bitmap? {
    val near = MediaMetadataRetriever.OPTION_CLOSEST_SYNC
    val side = high * 2
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) return retriever.getScaledFrameAtTime(at, near, side, side)
    val whole = retriever.getFrameAtTime(at, near) ?: return null
    val scale = side.toFloat() / maxOf(whole.width, whole.height)
    if (scale >= 1f) return whole
    return whole.scale((whole.width * scale).toInt().coerceAtLeast(1), (whole.height * scale).toInt().coerceAtLeast(1))
}

private object FilmLayout {
    val high = 56.dp
    val corner = 12.dp
    val line = 3.dp
    val needle = 2.dp

    /** The frame is never thinner than a finger, however long the clip. */
    val least = 48.dp

    /** A cell's width by its height, and the most of them. */
    const val CELL = 0.75f
    const val MOST = 14

    /** How much of what is left out is covered. */
    const val VEIL = 0.66f
}
