package app.core.feature.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitVerticalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.core.R
import app.core.i18n.brandString
import app.core.media.BlurHashImage
import app.core.media.ImageLoading
import app.core.media.PhotoImage
import app.core.model.MessageKind
import app.core.model.MessageMedia
import app.core.model.Photo
import app.core.sync.ChatMessage
import app.core.ui.components.AppIconButton
import app.core.ui.components.DialogMotion
import app.core.ui.components.PhotoInFlight
import app.core.ui.components.PhotoOrigin
import app.core.ui.components.bubbleShape
import app.core.ui.components.photoOrigin
import app.core.ui.components.rememberPhotoFlight
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DialogBarIcons
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import coil3.request.crossfade
import java.io.File
import kotlin.math.abs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import net.engawapg.lib.zoomable.ScrollGesturePropagation
import net.engawapg.lib.zoomable.rememberZoomState
import net.engawapg.lib.zoomable.toggleScale
import net.engawapg.lib.zoomable.zoomable

/** Where a photo message's picture stands: on its way to this screen, here, or not to be had right now. */
internal sealed interface PhotoLoad {
    data object Loading : PhotoLoad
    data class Ready(val file: File) : PhotoLoad
    data object Failed : PhotoLoad
}

/**
 * The picture of [message] ([LocalChatPhotoFiles]): its own file while it is
 * on its way, the shown copy, else fetched through a short-lived link. Asked
 * again whenever [attempt] changes. Without a source (previews) it stays
 * [PhotoLoad.Loading]: the blurhash alone.
 */
@Composable
internal fun rememberPhotoLoad(message: ChatMessage, attempt: Int): PhotoLoad {
    val media = message.media
    val source = LocalChatPhotoFiles.current
    // Kept across the send: the picture on screen stays while the shown copy replaces this phone's own file.
    var load by remember(message.localId) { mutableStateOf<PhotoLoad>(PhotoLoad.Loading) }
    LaunchedEffect(media?.id, media?.local, attempt, source) {
        if (source == null || media == null) return@LaunchedEffect
        if (load !is PhotoLoad.Ready) load = PhotoLoad.Loading
        load = try {
            source(message.conversationId, media)?.let { PhotoLoad.Ready(it) } ?: PhotoLoad.Failed
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            PhotoLoad.Failed
        }
    }
    return load
}

/** A picture's width over its height, kept between a tall and a wide strip so a bubble never becomes a line. */
internal fun photoRatio(media: MessageMedia): Float = realRatio(media)?.coerceIn(MIN_RATIO, MAX_RATIO) ?: 1f

private fun realRatio(media: MessageMedia): Float? {
    val w = media.w ?: 0
    val h = media.h ?: 0
    return if (w > 0 && h > 0) w.toFloat() / h else null
}

private const val MIN_RATIO = 0.5f
private const val MAX_RATIO = 2f

/**
 * A photo or a GIF in the thread: the picture is its own bubble, without a
 * frame, in one of two widths (upright, and lying), with its time on a small
 * dark glass in the corner. The blurhash is there at once and the picture
 * over it as soon as it is here; one that could not be had shows the retry
 * mark, and a tap opens it full screen, which asks again.
 */
@Composable
internal fun PictureMessage(message: ChatMessage, attempt: Int, tail: Boolean, most: Dp, origin: PhotoOrigin, ends: BubbleEnd?) {
    val t = AppTheme.template
    val media = message.media ?: return
    val ratio = photoRatio(media)
    val width = minOf(most, if (ratio > 1f) PhotoLayout.lying else PhotoLayout.upright)
    Box(
        Modifier
            .width(width)
            .aspectRatio(ratio)
            .photoOrigin(origin, t.radii.lg)
            .clip(bubbleShape(message.mine, tail, t.radii.lg, t.radii.bubbleTail))
            .testTag(PHOTO_BUBBLE_TAG),
        contentAlignment = Alignment.Center,
    ) {
        if (message.kind == MessageKind.Gif) GifPicture(message, media) else PhotoPicture(message, media, attempt)
        if (ends != null) {
            Box(
                Modifier
                    .align(Alignment.BottomEnd)
                    .padding(PhotoLayout.chipInset)
                    .background(Color.Black.copy(alpha = PhotoLayout.CHIP), CircleShape)
                    .padding(horizontal = PhotoLayout.chipPadH, vertical = PhotoLayout.chipPadV),
            ) { ends(Color.White, Color.Unspecified) }
        }
    }
}

/** It moves, unless motion is reduced: its still then. */
@Composable
private fun GifPicture(message: ChatMessage, media: MessageMedia) {
    val url = media.url.orEmpty().let { if (LocalReducedMotion.current) gifStill(it) else it }
    PhotoImage(
        photo = Photo(id = message.localId, w = media.w ?: 0, h = media.h ?: 0, blurhash = media.blurhash.orEmpty(), url = url),
        contentDescription = brandString(R.string.chat_gif),
        modifier = Modifier.fillMaxSize(),
    )
}

@Composable
private fun PhotoPicture(message: ChatMessage, media: MessageMedia, attempt: Int) {
    val t = AppTheme.template
    val load = rememberPhotoLoad(message, attempt)
    BlurHashImage(media.blurhash, Modifier.fillMaxSize())
    when (load) {
        is PhotoLoad.Ready -> FilePicture(load.file, ContentScale.Crop, Modifier.fillMaxSize(), fades = true)
        PhotoLoad.Failed -> Box(Modifier.size(PhotoLayout.mark).background(t.colors.scrim, CircleShape), contentAlignment = Alignment.Center) {
            Icon(AppIcons.Rotate, contentDescription = null, tint = Color.White, modifier = Modifier.size(PhotoLayout.markIcon))
        }
        PhotoLoad.Loading -> Unit
    }
}

/** The picture in [file]; nothing in a preview. */
@Composable
private fun FilePicture(file: File, scale: ContentScale, modifier: Modifier, fades: Boolean = false, onSize: (Size) -> Unit = {}) {
    if (LocalInspectionMode.current) return
    val context = LocalContext.current
    val request = remember(file) { ImageRequest.Builder(context).data(file).crossfade(fades).build() }
    AsyncImage(
        model = request,
        contentDescription = null,
        imageLoader = ImageLoading.loader(context),
        contentScale = scale,
        onSuccess = { onSize(it.painter.intrinsicSize) },
        modifier = modifier,
    )
}

/** Where a picture held by the finger is: how far it was pulled from its place. */
@Stable
private class Pull {
    val by = Animatable(Offset.Zero, Offset.VectorConverter)

    /** How much of the way to letting go it is, over [height]: 0 in its place, 1 half a screen down. */
    fun share(height: Float): Float = (abs(by.value.y) / (height * PhotoLayout.PULL_FULL).coerceAtLeast(1f)).coerceIn(0f, 1f)

    fun scale(height: Float): Float = 1f - PhotoLayout.PULL_SHRINKS * share(height)
}

/**
 * A photo message full screen: it grows out of its bubble, onto black. Two
 * fingers or two taps bring it closer; pulled down it shrinks and lets the
 * thread through, and let go far enough down it flies back to its bubble, as
 * it does on close. One tap hides the button over it. A picture that could
 * not be had says so, and a tap asks again.
 */
@Composable
internal fun ChatPhotoViewer(message: ChatMessage, onDismiss: () -> Unit) {
    val media = message.media ?: return
    var attempt by remember { mutableIntStateOf(0) }
    val load = rememberPhotoLoad(message, attempt)
    var closing by remember { mutableStateOf(false) }
    Dialog(onDismissRequest = { closing = true }, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        DialogBarIcons(onDark = true)
        // The picture's own way in and out is all the motion there is.
        DialogMotion(0)
        val flight = rememberPhotoFlight()
        val zoom = rememberZoomState(maxScale = PhotoLayout.MOST_ZOOM)
        val pull = remember { Pull() }
        val dismiss by rememberUpdatedState(onDismiss)
        LaunchedEffect(closing) {
            if (!closing) return@LaunchedEffect
            zoom.reset()
            flight.close()
            dismiss()
        }
        var full by remember { mutableStateOf(Rect.Zero) }
        var ratio by remember { mutableFloatStateOf(realRatio(media) ?: 1f) }
        var chrome by remember { mutableStateOf(true) }
        val label = brandString(R.string.chat_photo)
        Box(
            Modifier
                .fillMaxSize()
                .onPlaced { full = Rect(it.positionInWindow(), it.size.toSize()) }
                .drawBehind { drawRect(Color.Black, alpha = flight.page * (1f - pull.share(size.height) * PhotoLayout.PULL_CLEARS)) }
                .testTag(PHOTO_VIEWER_TAG),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier
                    .fillMaxSize()
                    .pullToClose(pull, zoomed = { zoom.scale > 1.01f }) { closing = true }
                    .graphicsLayer {
                        translationX = pull.by.value.x
                        translationY = pull.by.value.y
                        val s = pull.scale(size.height)
                        scaleX = s
                        scaleY = s
                        alpha = if (flight.flying) 0f else 1f
                    }
                    .zoomable(
                        zoom,
                        scrollGesturePropagation = ScrollGesturePropagation.NotZoomed,
                        onTap = { chrome = !chrome },
                        onDoubleTap = { at -> zoom.toggleScale(PhotoLayout.TAP_ZOOM, at) },
                    )
                    .semantics { contentDescription = label },
                contentAlignment = Alignment.Center,
            ) {
                when (load) {
                    is PhotoLoad.Ready -> FilePicture(load.file, ContentScale.Fit, Modifier.fillMaxSize()) { size ->
                        if (size.isSpecified && size.width > 0f && size.height > 0f) {
                            zoom.setContentSize(size)
                            ratio = size.width / size.height
                        }
                    }
                    PhotoLoad.Loading -> Box(Modifier.aspectRatio(ratio, matchHeightConstraintsFirst = ratio < full.width / full.height.coerceAtLeast(1f))) {
                        BlurHashImage(media.blurhash, Modifier.fillMaxSize())
                        CircularProgressIndicator(color = Color.White, strokeWidth = 2.dp, modifier = Modifier.size(PhotoLayout.mark).align(Alignment.Center))
                    }
                    PhotoLoad.Failed -> PhotoFailed { attempt++ }
                }
            }
            PhotoInFlight(flight, to = { pulled(fitted(full, ratio), full, pull) }) { modifier ->
                Box(modifier.fillMaxSize()) {
                    BlurHashImage(media.blurhash, Modifier.fillMaxSize())
                    if (load is PhotoLoad.Ready) FilePicture(load.file, ContentScale.Crop, Modifier.fillMaxSize())
                }
            }
            AnimatedVisibility(chrome, Modifier.align(Alignment.TopStart), enter = fadeIn(tween(Motion.SHORT_MS)), exit = fadeOut(tween(Motion.SHORT_MS))) {
                Box(
                    Modifier
                        .graphicsLayer { alpha = flight.page * (1f - pull.share(full.height)) }
                        .windowInsetsPadding(WindowInsets.safeDrawing)
                        .padding(PhotoLayout.closeInset),
                    contentAlignment = Alignment.Center,
                ) {
                    // White on a dark disc: it is seen over a bright picture too.
                    Box(Modifier.size(PhotoLayout.close).background(Color.Black.copy(alpha = PhotoLayout.CHIP), CircleShape))
                    AppIconButton(AppIcons.Close, brandString(R.string.chat_photo_close), { closing = true }, tint = Color.White)
                }
            }
        }
    }
}

/** The picture could not be had: a tap asks for it again. */
@Composable
private fun PhotoFailed(onRetry: () -> Unit) {
    Column(
        Modifier.clickable(role = Role.Button, onClick = onRetry).padding(PhotoLayout.failedPad),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(PhotoLayout.failedGap),
    ) {
        Icon(AppIcons.Rotate, contentDescription = null, tint = Color.White, modifier = Modifier.size(PhotoLayout.markIcon))
        Text(brandString(R.string.chat_photo_failed), style = AppTheme.template.type.body, color = Color.White, textAlign = TextAlign.Center)
    }
}

/** A picture of [ratio], whole and in the middle of [full]. */
private fun fitted(full: Rect, ratio: Float): Rect {
    if (full.isEmpty) return full
    val wide = full.width / full.height > ratio
    val size = if (wide) Size(full.height * ratio, full.height) else Size(full.width, full.width / ratio)
    return Rect(full.center - Offset(size.width / 2, size.height / 2), size)
}

/** Where [rect] is on the screen while the finger holds it. */
private fun pulled(rect: Rect, full: Rect, pull: Pull): Rect {
    val s = pull.scale(full.height)
    val center = full.center + (rect.center - full.center) * s + pull.by.value
    return Rect(center - Offset(rect.width * s / 2, rect.height * s / 2), Size(rect.width * s, rect.height * s))
}

/** One finger pulls the picture down while it is not [zoomed]; let go far or fast enough, it closes. */
private fun Modifier.pullToClose(pull: Pull, zoomed: () -> Boolean, onClose: () -> Unit): Modifier = pointerInput(pull) {
    coroutineScope {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            if (zoomed()) return@awaitEachGesture
            val speed = VelocityTracker()
            val start = awaitVerticalTouchSlopOrCancellation(down.id) { change, over ->
                // Two fingers are a pinch, and a picture is closed downwards.
                if (over > 0f && currentEvent.changes.count { it.pressed } == 1) change.consume()
            } ?: return@awaitEachGesture
            var by = Offset.Zero
            val let = drag(start.id) { change ->
                by += change.positionChange()
                speed.addPosition(change.uptimeMillis, change.position)
                change.consume()
                launch { pull.by.snapTo(by) }
            }
            val fast = speed.calculateVelocity().y > PhotoLayout.fling.toPx()
            if (let && (by.y > PhotoLayout.letGo.toPx() || fast && by.y > 0f)) onClose() else launch { pull.by.animateTo(Offset.Zero, Motion.snapBack()) }
        }
    }
}

internal object PhotoLayout {
    /** The two widths of a picture in the thread. */
    val upright = 220.dp
    val lying = 260.dp

    /** The dark glass under a picture's time, and under the close button. */
    const val CHIP = 0.42f
    val chipInset = 6.dp
    val chipPadH = 8.dp
    val chipPadV = 3.dp

    val mark = 40.dp
    val markIcon = 20.dp
    val failedPad = 24.dp
    val failedGap = 12.dp
    val closeInset = 4.dp
    val close = 40.dp

    const val MOST_ZOOM = 4f
    const val TAP_ZOOM = 2.5f

    /** Pulled this share of the screen it is as small and the page as clear as they get. */
    const val PULL_FULL = 0.5f
    const val PULL_SHRINKS = 0.3f
    const val PULL_CLEARS = 0.85f
    val letGo = 110.dp
    val fling = 900.dp
}

internal const val PHOTO_BUBBLE_TAG = "chat.photo.bubble"
internal const val PHOTO_VIEWER_TAG = "chat.photo.viewer"
