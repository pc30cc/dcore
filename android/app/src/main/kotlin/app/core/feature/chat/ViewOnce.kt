package app.core.feature.chat

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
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
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.SecureFlagPolicy
import androidx.core.net.toUri
import app.core.R
import app.core.i18n.brandString
import app.core.media.ImageLoading
import app.core.media.LocalRemoteImages
import app.core.model.MessageMedia
import app.core.sync.ChatMessage
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.AppIconButton
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PrimaryButton
import app.core.ui.components.RowEnd
import app.core.ui.components.SettingsRow
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DialogBarIcons
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import coil3.compose.AsyncImage
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import kotlinx.coroutines.delay

/** What opening a view-once photo gave: its short link, or why there is none. */
sealed interface ViewOnceOpen {
    data class Ready(val url: String) : ViewOnceOpen

    /** Opened before (here, or on another phone of this account). */
    data object Used : ViewOnceOpen

    /** Not opened in time, or no longer in the conversation. */
    data object Gone : ViewOnceOpen

    /** The network or the server failed: worth another try. */
    data object Failed : ViewOnceOpen
}

/** Whether the recipient can still open [media] from this phone. */
internal fun viewOnceOpenable(message: ChatMessage): Boolean {
    val media = message.media ?: return false
    return media.viewOnce && !message.mine && message.sent && !media.opened && !media.expired
}

/**
 * A view-once photo's bubble: never the picture (it has no size or
 * blurhash either), a card that says what it is and where it stands.
 */
@Composable
internal fun ViewOnceCard(message: ChatMessage, media: MessageMedia, ends: BubbleEnd?) {
    val openable = viewOnceOpenable(message)
    DiscMessage(
        icon = if (media.opened || media.expired) AppIcons.Check else AppIcons.Eye,
        title = brandString(R.string.chat_view_once),
        under = when {
            media.expired -> brandString(R.string.chat_view_once_expired)
            media.opened -> brandString(R.string.chat_view_once_opened)
            openable -> brandString(R.string.chat_view_once_tap)
            else -> null
        },
        mine = message.mine,
        tone = if (openable) DiscTone.Acts else DiscTone.Quiet,
        ends = ends,
        modifier = Modifier.testTag(VIEW_ONCE_BUBBLE_TAG),
        acts = openable,
    )
}

/**
 * The recipient's one look: full screen on black, never in a screenshot or a
 * screen recording ([SecureFlagPolicy.SecureOn]), decoded in memory only (no
 * cache on disk or in memory), closed by the person or after a minute.
 */
@Composable
internal fun ViewOnceViewer(open: suspend () -> ViewOnceOpen, onReport: () -> Unit, onDismiss: () -> Unit) {
    val t = AppTheme.template
    var attempt by remember { mutableIntStateOf(0) }
    var result by remember { mutableStateOf<ViewOnceOpen?>(null) }
    val dismiss by rememberUpdatedState(onDismiss)
    LaunchedEffect(attempt) {
        result = null
        result = open()
    }
    val shown = result
    LaunchedEffect(shown is ViewOnceOpen.Ready) {
        if (shown is ViewOnceOpen.Ready) {
            delay(VIEW_ONCE_SHOW_MS)
            dismiss()
        }
    }
    // The same minute as the ring round the way out shows it: by the second, as a clock does. In its last one the picture fades.
    var seconds by remember { mutableIntStateOf(VIEW_ONCE_SECONDS) }
    LaunchedEffect(shown is ViewOnceOpen.Ready) {
        while (shown is ViewOnceOpen.Ready && seconds > 0) {
            delay(1_000)
            seconds--
        }
    }
    val seen = animateFloatAsState(if (seconds > 1) 1f else 0f, tween(if (LocalReducedMotion.current) Motion.REDUCED_MS else ViewOnceLayout.FADE_MS), label = "seen")
    val context = LocalContext.current
    val remote = LocalRemoteImages.current && !LocalInspectionMode.current
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false, securePolicy = SecureFlagPolicy.SecureOn),
    ) {
        DialogBarIcons(onDark = true)
        Box(Modifier.fillMaxSize().background(Color.Black).testTag(VIEW_ONCE_VIEWER_TAG), contentAlignment = Alignment.Center) {
            val label = brandString(R.string.chat_view_once)
            Box(Modifier.fillMaxSize().semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
                when (shown) {
                    null -> CircularProgressIndicator(color = Color.White, strokeWidth = 2.dp, modifier = Modifier.size(PhotoLayout.mark))
                    is ViewOnceOpen.Ready -> if (remote) {
                        val request = remember(shown.url) {
                            ImageRequest.Builder(context)
                                .data(shown.url)
                                .memoryCachePolicy(CachePolicy.DISABLED)
                                .diskCachePolicy(CachePolicy.DISABLED)
                                .build()
                        }
                        AsyncImage(
                            model = request,
                            contentDescription = null,
                            imageLoader = ImageLoading.loader(context),
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxSize().graphicsLayer { alpha = seen.value },
                        )
                    }
                    ViewOnceOpen.Used -> ViewerNote(brandString(R.string.chat_view_once_used))
                    ViewOnceOpen.Gone -> ViewerNote(brandString(R.string.chat_view_once_gone))
                    ViewOnceOpen.Failed -> Column(
                        Modifier.clickable(role = Role.Button) { attempt++ }.padding(PhotoLayout.failedPad),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(PhotoLayout.failedGap),
                    ) {
                        Icon(AppIcons.Rotate, contentDescription = null, tint = Color.White, modifier = Modifier.size(PhotoLayout.markIcon))
                        Text(brandString(R.string.chat_photo_failed), style = t.type.body, color = Color.White, textAlign = TextAlign.Center)
                    }
                }
            }
            Row(
                Modifier.align(Alignment.TopCenter).fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing).padding(PhotoLayout.closeInset),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                AppIconButton(
                    AppIcons.Close,
                    brandString(R.string.chat_photo_close),
                    onDismiss,
                    modifier = if (shown is ViewOnceOpen.Ready) Modifier.timeLeft { seconds / VIEW_ONCE_SECONDS.toFloat() } else Modifier,
                    iconSize = ViewOnceLayout.close,
                    tint = Color.White,
                )
                if (shown is ViewOnceOpen.Ready) {
                    // White on black: the template's link colour is for its own surfaces.
                    Box(
                        Modifier.heightIn(min = ViewOnceLayout.target).clip(RoundedCornerShape(t.radii.button))
                            .clickable(role = Role.Button, onClick = onReport).padding(horizontal = Space.md),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(brandString(R.string.chat_action_report), style = t.type.link, color = Color.White)
                    }
                }
            }
        }
    }
}

/** A ring that runs down as [left] does, from the whole of it (1) to nothing. */
private fun Modifier.timeLeft(left: () -> Float): Modifier = drawBehind {
    val pen = Stroke(ViewOnceLayout.ringLine.toPx(), cap = StrokeCap.Round)
    val r = ViewOnceLayout.ring.toPx() / 2
    drawCircle(Color.White.copy(alpha = ViewOnceLayout.RING_REST), r, style = pen)
    drawArc(Color.White, -90f, 360f * left(), useCenter = false, topLeft = center - Offset(r, r), size = Size(r * 2, r * 2), style = pen)
}

@Composable
private fun ViewerNote(text: String) {
    val t = AppTheme.template
    Text(text, style = t.type.body, color = Color.White, textAlign = TextAlign.Center, modifier = Modifier.padding(PhotoLayout.failedPad))
}

/**
 * The picked picture before it goes: the picture in its own shape, the "view
 * once" switch (with what it means), and Send, which sends it at once while
 * the sheet slides away.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PhotoSendSheet(uri: String, onSend: (viewOnce: Boolean) -> Unit, onDismiss: () -> Unit) {
    val t = AppTheme.template
    val context = LocalContext.current
    val preview = LocalInspectionMode.current
    var viewOnce by remember { mutableStateOf(false) }
    var sent by remember { mutableStateOf(false) }
    AppBottomSheet(onDismissRequest = onDismiss, modifier = Modifier.testTag(PHOTO_SEND_TAG)) {
        val leave = LocalSheetClose.current
        Column(
            Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, bottom = ViewOnceLayout.bottom),
            verticalArrangement = Arrangement.spacedBy(Space.md),
        ) {
            Text(brandString(R.string.chat_photo_preview_title), style = t.type.h3, color = t.colors.text)
            // As tall as what stands under it lets it be: on a small phone, or with large letters, the picture gives way.
            Box(Modifier.fillMaxWidth().weight(1f, fill = false).height(ViewOnceLayout.preview), contentAlignment = Alignment.Center) {
                if (!preview) {
                    val request = remember(uri) { ImageRequest.Builder(context).data(uri.toUri()).diskCachePolicy(CachePolicy.DISABLED).build() }
                    AsyncImage(
                        model = request,
                        contentDescription = brandString(R.string.chat_photo),
                        imageLoader = ImageLoading.loader(context),
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.clip(RoundedCornerShape(t.radii.lg)),
                    )
                }
            }
            SettingsRow(
                title = brandString(R.string.chat_view_once_switch),
                subtitle = brandString(R.string.chat_view_once_hint),
                end = RowEnd.Switch(viewOnce) { viewOnce = it },
                modifier = Modifier.testTag(PHOTO_VIEW_ONCE_TAG),
            )
            PrimaryButton(
                brandString(R.string.chat_photo_preview_send),
                onClick = {
                    if (!sent) {
                        sent = true
                        onSend(viewOnce)
                        leave { }
                    }
                },
                modifier = Modifier.testTag(PHOTO_SEND_BUTTON_TAG),
            )
        }
    }
}

private object ViewOnceLayout {
    val preview = 320.dp

    /** Under the last button of the sheet, over the system's own bar. */
    val bottom = 30.dp
    val target = 48.dp

    /** The close button's sign, and the ring round it. */
    val close = 20.dp
    val ring = 40.dp
    val ringLine = 2.dp
    const val RING_REST = 0.28f
    const val FADE_MS = 800
}

/** How long the picture stays on screen at most (the link itself lasts about as long). */
private const val VIEW_ONCE_SHOW_MS = 60_000L
private const val VIEW_ONCE_SECONDS = (VIEW_ONCE_SHOW_MS / 1_000).toInt()

internal const val VIEW_ONCE_BUBBLE_TAG = "chat.viewonce.bubble"
internal const val VIEW_ONCE_VIEWER_TAG = "chat.viewonce.viewer"
internal const val PHOTO_SEND_TAG = "chat.photo.send"
internal const val PHOTO_VIEW_ONCE_TAG = "chat.photo.viewonce"
internal const val PHOTO_SEND_BUTTON_TAG = "chat.photo.send.button"
