package app.core.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.core.R
import app.core.i18n.brandString
import app.core.media.BlurHashImage
import app.core.media.ImageLoading
import app.core.model.MessageMedia
import app.core.sync.ChatMessage
import app.core.ui.components.AppIconButton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DialogBarIcons
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import coil3.request.crossfade
import kotlinx.coroutines.CancellationException
import java.io.File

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

/** A photo message's width over its height, kept between a tall and a wide strip so a bubble never becomes a line. */
internal fun photoRatio(media: MessageMedia): Float {
    val w = media.w ?: 0
    val h = media.h ?: 0
    return if (w > 0 && h > 0) (w.toFloat() / h).coerceIn(MIN_RATIO, MAX_RATIO) else 1f
}

private const val MIN_RATIO = 0.5f
private const val MAX_RATIO = 2f

/**
 * A photo in the transcript: its blurhash at once, the picture over it as
 * soon as it is here. A picture that could not be had shows the retry mark;
 * a tap on the bubble opens it full screen, which asks again.
 */
@Composable
internal fun ChatPhotoBubble(message: ChatMessage, attempt: Int, width: Dp, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val media = message.media ?: return
    val load = rememberPhotoLoad(message, attempt)
    val context = LocalContext.current
    val preview = LocalInspectionMode.current
    Box(
        modifier.width(width).aspectRatio(photoRatio(media)).clip(RoundedCornerShape(t.radii.md)).testTag(PHOTO_BUBBLE_TAG),
        contentAlignment = Alignment.Center,
    ) {
        BlurHashImage(media.blurhash, Modifier.fillMaxSize())
        when (load) {
            is PhotoLoad.Ready -> if (!preview) {
                val request = remember(load.file) { ImageRequest.Builder(context).data(load.file).crossfade(true).build() }
                AsyncImage(
                    model = request,
                    contentDescription = null,
                    imageLoader = ImageLoading.loader(context),
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
            }
            PhotoLoad.Failed -> Box(
                Modifier.size(PhotoLayout.mark).background(t.colors.scrim, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(AppIcons.Rotate, contentDescription = null, tint = Color.White, modifier = Modifier.size(PhotoLayout.markIcon))
            }
            PhotoLoad.Loading -> Unit
        }
    }
}

/**
 * A photo message full screen, on black: the whole picture, fitted, with
 * close. One that could not be had says so, and a tap asks again.
 */
@Composable
internal fun ChatPhotoViewer(message: ChatMessage, onDismiss: () -> Unit) {
    val t = AppTheme.template
    val media = message.media ?: return
    var attempt by remember { mutableIntStateOf(0) }
    val load = rememberPhotoLoad(message, attempt)
    val context = LocalContext.current
    val label = brandString(R.string.chat_photo)
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        DialogBarIcons(onDark = true)
        Box(Modifier.fillMaxSize().background(Color.Black).testTag(PHOTO_VIEWER_TAG), contentAlignment = Alignment.Center) {
            Box(Modifier.fillMaxSize().semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
                when (load) {
                    is PhotoLoad.Ready -> {
                        val request = remember(load.file) { ImageRequest.Builder(context).data(load.file).build() }
                        AsyncImage(
                            model = request,
                            contentDescription = null,
                            imageLoader = ImageLoading.loader(context),
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                    PhotoLoad.Loading -> Box(Modifier.aspectRatio(photoRatio(media), matchHeightConstraintsFirst = photoRatio(media) < 1f)) {
                        BlurHashImage(media.blurhash, Modifier.fillMaxSize())
                        CircularProgressIndicator(color = Color.White, strokeWidth = 2.dp, modifier = Modifier.size(PhotoLayout.mark).align(Alignment.Center))
                    }
                    PhotoLoad.Failed -> Column(
                        Modifier.clickable(role = Role.Button) { attempt++ }.padding(PhotoLayout.failedPad),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(PhotoLayout.failedGap),
                    ) {
                        Icon(AppIcons.Rotate, contentDescription = null, tint = Color.White, modifier = Modifier.size(PhotoLayout.markIcon))
                        Text(brandString(R.string.chat_photo_failed), style = t.type.body, color = Color.White, textAlign = TextAlign.Center)
                    }
                }
            }
            Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing), contentAlignment = Alignment.TopStart) {
                AppIconButton(AppIcons.Close, brandString(R.string.chat_photo_close), onDismiss, tint = Color.White, modifier = Modifier.padding(PhotoLayout.closeInset))
            }
        }
    }
}

internal object PhotoLayout {
    val mark = 40.dp
    val markIcon = 20.dp
    val failedPad = 24.dp
    val failedGap = 12.dp
    val closeInset = 4.dp
}

internal const val PHOTO_BUBBLE_TAG = "chat.photo.bubble"
internal const val PHOTO_VIEWER_TAG = "chat.photo.viewer"
