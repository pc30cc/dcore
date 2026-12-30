package app.core.feature.profile

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.card.CardVideoFrame
import app.core.feature.card.CardVideoPlayback
import app.core.feature.card.rememberCardVideoState
import app.core.feature.card.rememberVideoAutoplay
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.media.CaptureProfileVideo
import app.core.media.ClipResult
import app.core.media.PhotoImage
import app.core.media.SourceVideo
import app.core.media.TransformerClips
import app.core.media.VideoClipMaker
import app.core.media.VideoTrim
import app.core.model.OwnVideo
import app.core.model.Photo
import app.core.model.PhotoStatus
import app.core.model.ProfileVideoConfig
import app.core.ui.components.AppDialog
import app.core.ui.components.AppIconButton
import app.core.ui.components.HelperLine
import app.core.ui.components.IconButtonKind
import app.core.ui.components.SecondaryButton
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** What the editor's video section shows: itself, the way to add one, and the notice that videos are off. */
internal data class VideoSectionUi(val shown: Boolean, val canAdd: Boolean, val offNotice: Boolean)

/**
 * The section shows while videos are on, while the person has one (to see
 * its state, replace or delete it), and while something is on its way or
 * the server has just said videos are off ([ProfileVideoWork.State.offAt]:
 * until a newer configuration turns them back on).
 */
internal fun videoSectionUi(config: ProfileVideoConfig, configV: Long, video: OwnVideo?, work: ProfileVideoWork.State): VideoSectionUi {
    val offAt = work.offAt
    val off = offAt != null && (configV <= offAt || !config.enabled)
    val shown = config.enabled || video != null || off || work.step != VideoStep.Idle
    return VideoSectionUi(shown = shown, canAdd = config.enabled && !off && !work.busy && !work.deleting, offNotice = off)
}

/** What can be done with the account's video. */
internal enum class OwnVideoAction { Replace, Delete }

/**
 * Replace and Delete in every state, processing and review included: the
 * server takes a delete at any time, and a new upload's completion replaces
 * the video whatever its state. Replace only while a video can be added.
 */
internal fun ownVideoActions(canAdd: Boolean): List<OwnVideoAction> =
    listOfNotNull(OwnVideoAction.Replace.takeIf { canAdd }, OwnVideoAction.Delete)

/** The line under a video's tile: its state, and why when it was not approved. */
@Composable
internal fun ownVideoStatus(video: OwnVideo): String? = when (video.status) {
    PhotoStatus.Processing -> brandString(R.string.edit_video_processing)
    PhotoStatus.Review -> brandString(R.string.edit_video_review)
    PhotoStatus.Approved -> brandString(R.string.edit_video_approved)
    PhotoStatus.Rejected -> video.rejectReason?.takeIf { it.isNotBlank() }?.let { brandString(R.string.edit_video_rejected, it) }
        ?: brandString(R.string.edit_video_rejected_plain)
    else -> null
}

@Composable
internal fun videoProblemText(problem: VideoProblem): String = brandString(
    when (problem) {
        VideoProblem.TooLarge -> R.string.edit_video_too_large
        VideoProblem.TooShort -> R.string.edit_video_too_short
        VideoProblem.Unreadable, VideoProblem.Unsupported, VideoProblem.Refused -> R.string.edit_video_unreadable
        VideoProblem.DailyLimit -> R.string.edit_video_daily_limit
        VideoProblem.Offline -> R.string.edit_video_offline
        VideoProblem.Failed -> R.string.edit_video_failed
    },
)

/** A clip picked or recorded, read, waiting for its part to be chosen. */
private class TrimRequest(val source: Uri, val video: SourceVideo, val capture: File?)

/** A pending trim kept through the activity being made again (its address and the recording's path as text). */
private val TrimSaver = Saver<TrimRequest?, List<Any>>(
    save = { request ->
        request?.let { listOf(it.source.toString(), it.video.durationMs, it.video.width, it.video.height, it.capture?.path.orEmpty()) }
    },
    restore = { saved ->
        TrimRequest(
            source = (saved[0] as String).toUri(),
            video = SourceVideo(saved[1] as Long, saved[2] as Int, saved[3] as Int),
            capture = (saved[4] as String).takeIf { it.isNotEmpty() }?.let(::File),
        )
    },
)

/**
 * «ویدیو»: a card with the video's own tile (3:4), beside it what the video
 * is doing, and under both what can be done.
 *
 * - None: «یه ویدیوی کوتاه بذار», its length limit, Record (the system camera,
 *   stopping at the limit, once the camera is allowed) and Choose (the
 *   photo picker, videos only). A clip longer than the limit opens the trim
 *   step ([VideoTrimSheet]) first.
 * - On its way: preparing, then the upload's share; a failure the network
 *   may get over keeps the clip: try again or discard. A video the account
 *   already has can be deleted meanwhile.
 * - The server's states: processing, in review, approved (playing muted in
 *   the tile by the cards' rule, while the tile is on screen and nothing
 *   covers it), not approved with the reason; in each, Replace and Delete
 *   (Delete asks first; Replace waits for a delete on its way).
 * - Videos off: a notice in place of the way to add one.
 */
@Composable
internal fun VideoSection(
    video: OwnVideo?,
    config: ProfileVideoConfig,
    configV: Long,
    work: ProfileVideoWork.State,
    clips: VideoClipMaker?,
    playInline: Boolean,
    onAdd: (make: suspend () -> ClipResult) -> Unit,
    onRetry: () -> Unit,
    onDiscard: () -> Unit,
    onDelete: suspend () -> SaveOutcome,
    modifier: Modifier = Modifier,
) {
    val ui = videoSectionUi(config, configV, video, work)
    if (!ui.shown) return
    val t = AppTheme.template
    val context = LocalContext.current
    val activity = LocalActivity.current
    val scope = rememberCoroutineScope()
    val maxSeconds by rememberUpdatedState(config.maxSeconds)
    var notice by remember { mutableStateOf<Int?>(null) }
    var confirmDelete by rememberSaveable { mutableStateOf(false) }
    val deleting = work.deleting
    var trim by rememberSaveable(stateSaver = TrimSaver) { mutableStateOf<TrimRequest?>(null) }
    // The camera's file outlives the activity being made again while the camera app is in front.
    var capturePath by rememberSaveable { mutableStateOf<String?>(null) }
    var choosing by rememberSaveable { mutableStateOf(false) }
    var tileShown by remember { mutableStateOf(true) }

    // A recording waiting on the trim step goes with the editor (not with the activity being made again).
    val pendingTrim by rememberUpdatedState(trim)
    DisposableEffect(clips) {
        onDispose {
            if (activity?.isChangingConfigurations != true) pendingTrim?.capture?.let { clips?.discard(it) }
        }
    }

    // A clip picked or recorded: read, then trimmed first when it runs past the limit. The recording
    // is let go here unless the trim step or the work took it.
    suspend fun take(maker: VideoClipMaker, source: Uri, capture: File?) {
        var handedOver = false
        try {
            val read = runCatchingUnlessCancelled { maker.probe(source) }.getOrNull()
            when {
                read == null -> onAdd { ClipResult.Unreadable }
                VideoTrim.needsTrim(read.durationMs, config.maxMs) -> {
                    trim = TrimRequest(source, read, capture)
                    handedOver = true
                }
                else -> {
                    onAdd {
                        try {
                            maker.make(source, read, VideoTrim.window(read.durationMs, config.maxMs))
                        } finally {
                            capture?.let(maker::discard)
                        }
                    }
                    handedOver = true
                }
            }
        } finally {
            if (!handedOver) capture?.let(maker::discard)
        }
    }

    val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        val maker = clips
        if (uri != null && maker != null) scope.launch { take(maker, uri, null) }
    }
    val capture = rememberLauncherForActivityResult(remember { CaptureProfileVideo { maxSeconds } }) { outcome ->
        val file = capturePath?.let(::File)
        capturePath = null
        val maker = clips ?: return@rememberLauncherForActivityResult
        scope.launch {
            var handedOver = false
            try {
                if (!outcome.recorded) return@launch
                val size = file?.let { withContext(Dispatchers.IO) { it.length() } } ?: 0L
                // A camera app that kept the video elsewhere says where.
                val elsewhere = outcome.data?.takeIf { it.authority != TransformerClips.authority(context) }
                when {
                    file != null && size > 0 -> {
                        handedOver = true
                        take(maker, Uri.fromFile(file), file)
                    }
                    elsewhere != null -> take(maker, elsewhere, null)
                    else -> onAdd { ClipResult.Unreadable }
                }
            } finally {
                if (!handedOver) file?.let(maker::discard)
            }
        }
    }
    fun record() {
        val maker = clips ?: return
        scope.launch {
            val (file, uri) = maker.newCapture() ?: return@launch
            capturePath = file.path
            try {
                capture.launch(uri)
            } catch (e: ActivityNotFoundException) {
                capturePath = null
                maker.discard(file)
                notice = R.string.edit_video_no_camera
            } catch (e: SecurityException) {
                capturePath = null
                maker.discard(file)
                notice = R.string.edit_video_no_camera
            }
        }
    }
    val askCamera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) record() else notice = R.string.edit_video_camera_refused
    }
    val onRecord: () -> Unit = {
        notice = null
        choosing = false
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) record() else askCamera.launch(Manifest.permission.CAMERA)
    }
    val onChoose: () -> Unit = {
        notice = null
        choosing = false
        pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly))
    }
    val actions = videoActions(work.step, video, ui.canAdd, choosing, deleting = deleting) { action ->
        when (action) {
            VideoAction.Record -> onRecord()
            VideoAction.Choose -> onChoose()
            VideoAction.Replace -> choosing = !choosing
            VideoAction.Delete -> confirmDelete = true
            VideoAction.Retry -> onRetry()
            VideoAction.Discard -> onDiscard()
        }
    }

    Column(modifier.fillMaxWidth()) {
        EditorHeading(brandString(R.string.edit_video))
        Column(
            Modifier.fillMaxWidth().templateCard(RoundedCornerShape(t.radii.xl)).padding(EditorLayout.pad),
            verticalArrangement = Arrangement.spacedBy(EditorLayout.pad),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(EditorLayout.pad), verticalAlignment = Alignment.CenterVertically) {
                VideoTile(
                    video,
                    work.step,
                    playInline = playInline && tileShown && trim == null && !confirmDelete,
                    modifier = Modifier
                        .width(VideoSectionLayout.tile)
                        .onGloballyPositioned { tile ->
                            // Plays only while at least half of it is on screen.
                            val height = tile.size.height
                            tileShown = height > 0 && tile.boundsInWindow().height >= height * VideoSectionLayout.SHOWN_SHARE
                        },
                )
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(VideoSectionLayout.gap)) {
                    VideoWords(video, work.step, config.maxSeconds.takeIf { ui.canAdd })
                }
            }
            if (actions.isNotEmpty()) VideoButtons(actions)
        }
        val failed = (work.step as? VideoStep.Failed)?.takeIf { !it.canRetry }
        val line = when {
            ui.offNotice -> brandString(R.string.edit_video_off)
            failed != null -> videoProblemText(failed.problem)
            notice != null -> brandString(notice!!)
            else -> null
        }
        if (line != null) HelperLine(line, Modifier.padding(top = EditLayout.errorTop), error = !ui.offNotice)
    }

    if (confirmDelete) {
        AppDialog(
            title = brandString(R.string.edit_video_delete_title),
            body = brandString(R.string.edit_video_delete_body),
            confirm = brandString(R.string.edit_video_delete),
            onConfirm = {
                confirmDelete = false
                notice = null
                // The delete itself runs in the app's scope (EditProfileModel.deleteVideo): leaving the
                // editor stops only the wait for its answer here.
                scope.launch {
                    val outcome = onDelete()
                    notice = (outcome as? SaveOutcome.Failed)?.text
                }
            },
            dismiss = brandString(R.string.action_cancel),
            onDismiss = { confirmDelete = false },
        )
    }

    trim?.let { request ->
        VideoTrimSheet(
            source = request.source,
            video = request.video,
            maxMs = config.maxMs,
            onUse = { window ->
                trim = null
                val maker = clips
                if (maker != null) {
                    onAdd {
                        try {
                            maker.make(request.source, request.video, window)
                        } finally {
                            request.capture?.let(maker::discard)
                        }
                    }
                } else {
                    request.capture?.let { clips?.discard(it) }
                }
            },
            onDismiss = {
                trim = null
                request.capture?.let { clips?.discard(it) }
            },
        )
    }
}

/** What the video is doing, beside its tile, and what comes of it: on its way, not there yet, or where it stands with the team. [upTo] seconds may be added. */
@Composable
private fun VideoWords(video: OwnVideo?, step: VideoStep, upTo: Int?) {
    val language = screenLanguage()
    when {
        step == VideoStep.Preparing -> VideoState(brandString(R.string.edit_video_preparing), brandString(R.string.edit_video_goes_on))
        step is VideoStep.Uploading ->
            VideoState(brandString(R.string.edit_video_uploading, Numerals.percent((step.progress * 100).toInt(), language)), brandString(R.string.edit_video_goes_on))
        step is VideoStep.Failed && step.canRetry -> VideoState(videoProblemText(step.problem), error = true)
        video != null -> ownVideoStatus(video)?.let { VideoState(it, whatComesOf(video.status)?.let { next -> brandString(next) }, error = video.status == PhotoStatus.Rejected) }
        else -> VideoState(brandString(R.string.edit_video_add), upTo?.let { brandString(R.string.edit_video_hint, Numerals.format(it, language)) })
    }
}

/** What a video in [status] is going to do, or does; null where its state says it all. */
private fun whatComesOf(status: PhotoStatus): Int? = when (status) {
    PhotoStatus.Processing, PhotoStatus.Review -> R.string.edit_video_after_review
    PhotoStatus.Approved -> R.string.edit_video_on_card
    PhotoStatus.Rejected, PhotoStatus.Unknown -> null
}

@Composable
private fun VideoState(text: String, note: String? = null, error: Boolean = false) {
    val t = AppTheme.template
    Text(text, style = if (error) t.type.bodyStrong else t.type.h3, color = if (error) t.colors.error else t.colors.text)
    if (note != null) Text(note, style = t.type.bodySm, color = t.colors.text2)
}

/** Everything a button under the video can do. */
internal enum class VideoAction { Record, Choose, Replace, Delete, Retry, Discard }

/** One button under the video. */
private class VideoButton(val action: VideoAction, val enabled: Boolean, val onClick: () -> Unit)

/**
 * The buttons for what the video is doing, two in a line: how to add one, or
 * for one that is there Replace (which opens the two ways to add,
 * [choosing]) and Delete, or for one that did not get there try again and
 * discard. One already on the profile can be deleted at any time.
 */
private fun videoActions(step: VideoStep, video: OwnVideo?, canAdd: Boolean, choosing: Boolean, deleting: Boolean, onAction: (VideoAction) -> Unit): List<VideoButton> {
    val add = listOf(VideoAction.Record, VideoAction.Choose)
    val delete = listOfNotNull(VideoAction.Delete.takeIf { video != null })
    val actions = when {
        step == VideoStep.Preparing || step is VideoStep.Uploading -> delete
        step is VideoStep.Failed && step.canRetry -> listOf(VideoAction.Retry, VideoAction.Discard) + delete
        video != null -> ownVideoActions(canAdd).map { if (it == OwnVideoAction.Replace) VideoAction.Replace else VideoAction.Delete } + if (choosing && canAdd) add else emptyList()
        canAdd -> add
        else -> emptyList()
    }
    return actions.map { VideoButton(it, enabled = it != VideoAction.Delete || !deleting) { onAction(it) } }
}

@Composable
private fun VideoButtons(buttons: List<VideoButton>) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val inLine = if (maxWidth.value / LocalDensity.current.fontScale >= VideoSectionLayout.TWO_BUTTONS) 2 else 1
        Column(verticalArrangement = Arrangement.spacedBy(VideoSectionLayout.gap)) {
            buttons.chunked(inLine).forEach { line ->
                Row(horizontalArrangement = Arrangement.spacedBy(VideoSectionLayout.gap)) {
                    line.forEach { button ->
                        val label = brandString(button.action.text)
                        when (button.action) {
                            // What takes something away is said in words beside the button.
                            VideoAction.Delete -> TextAction(label, button.onClick, Modifier.weight(1f), kind = TextActionKind.Destructive, enabled = button.enabled)
                            VideoAction.Discard -> TextAction(label, button.onClick, Modifier.weight(1f), kind = TextActionKind.Neutral)
                            else -> SecondaryButton(
                                label,
                                button.onClick,
                                Modifier.weight(1f),
                                small = true,
                                fullWidth = true,
                                icon = button.action.icon?.let { { ButtonIcon(it) } },
                            )
                        }
                    }
                }
            }
        }
    }
}

private val VideoAction.text: Int
    get() = when (this) {
        VideoAction.Record -> R.string.edit_video_record
        VideoAction.Choose -> R.string.edit_video_choose
        VideoAction.Replace -> R.string.edit_video_replace
        VideoAction.Delete -> R.string.edit_video_delete
        VideoAction.Retry -> R.string.edit_video_retry
        VideoAction.Discard -> R.string.edit_video_discard
    }

private val VideoAction.icon: ImageVector?
    get() = when (this) {
        VideoAction.Record -> AppIcons.Camera
        VideoAction.Choose -> AppIcons.Image
        else -> null
    }

@Composable
private fun ButtonIcon(icon: ImageVector) {
    Icon(icon, contentDescription = null, tint = AppTheme.template.colors.text, modifier = Modifier.size(VideoSectionLayout.buttonIcon))
}

/**
 * The tile: no picture yet (the video glyph), the poster, or the approved
 * video playing muted ([playInline], by the cards' autoplay rule; else the
 * poster with a play button), with a ring while it is on its way. TalkBack
 * reads it as the person's video and its state.
 */
@Composable
private fun VideoTile(video: OwnVideo?, step: VideoStep, playInline: Boolean, modifier: Modifier) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.tile)
    val label = brandString(R.string.edit_video_yours)
    val state = when {
        step == VideoStep.Preparing -> brandString(R.string.edit_video_preparing)
        step is VideoStep.Uploading -> brandString(R.string.edit_video_uploading, Numerals.percent((step.progress * 100).toInt(), screenLanguage()))
        video != null -> ownVideoStatus(video)
        else -> brandString(R.string.edit_video_add)
    }
    val still = video?.takeIf { !it.posterUrl.isNullOrBlank() }
    val violet = t.tints.violet
    Box(
        modifier
            .aspectRatio(VideoSectionLayout.TILE_SHAPE)
            .clip(shape)
            .background(if (still == null) violet.fill else t.colors.photoPlaceholder, shape),
        contentAlignment = Alignment.Center,
    ) {
        val playable = video?.takeIf { it.status == PhotoStatus.Approved }?.asSeenByOthers()
        val semantics = Modifier.fillMaxSize().clearAndSetSemantics {
            contentDescription = label
            if (state != null) stateDescription = state
        }
        when {
            playable != null && step !is VideoStep.Uploading && step != VideoStep.Preparing -> {
                val own = rememberCardVideoState(OWN_VIDEO_KEY, playable)
                val autoplay = rememberVideoAutoplay()
                CardVideoPlayback(own, visible = playInline, autoplay = autoplay)
                CardVideoFrame(own, semantics)
                if (!own.plays(playInline, autoplay)) {
                    AppIconButton(
                        AppIcons.Play,
                        contentDescription = brandString(R.string.card_video_play),
                        onClick = own::play,
                        kind = IconButtonKind.Glass,
                        size = VideoSectionLayout.tilePlay,
                        iconSize = VideoSectionLayout.tilePlayIcon,
                    )
                }
            }
            still != null -> {
                val poster = remember(still) { Photo(still.id, still.w ?: 0, still.h ?: 0, still.blurhash.orEmpty(), still.posterUrl.orEmpty()) }
                PhotoImage(
                    poster,
                    contentDescription = null,
                    modifier = semantics.then(if (still.status == PhotoStatus.Rejected) Modifier.alpha(VideoSectionLayout.REJECTED_ALPHA) else Modifier),
                )
            }
            else -> Box(semantics, contentAlignment = Alignment.Center) {
                Icon(AppIcons.Video, contentDescription = null, tint = violet.ink, modifier = Modifier.size(VideoSectionLayout.glyph))
            }
        }
        val progress = when {
            step is VideoStep.Uploading -> step.progress
            step == VideoStep.Preparing || (video?.status == PhotoStatus.Processing && step == VideoStep.Idle) -> 0f
            else -> null
        }
        if (progress != null) if (still != null) UploadRing(progress) else WorkRing(progress, violet.ink, Modifier.size(VideoSectionLayout.ring))
    }
}

private const val OWN_VIDEO_KEY = "own-video"

internal object VideoSectionLayout {
    val tile = 104.dp
    const val TILE_SHAPE = 3f / 4f
    val gap = 8.dp

    /** The least width two buttons share at the usual size of type. */
    const val TWO_BUTTONS = 220f
    val buttonIcon = 18.dp
    val glyph = 28.dp

    /** Around the glyph while the video is on its way. */
    val ring = 60.dp
    val tilePlay = 40.dp
    val tilePlayIcon = 20.dp
    const val REJECTED_ALPHA = 0.55f

    /** The share of the tile that has to be on screen for it to play. */
    const val SHOWN_SHARE = 0.5f
}
