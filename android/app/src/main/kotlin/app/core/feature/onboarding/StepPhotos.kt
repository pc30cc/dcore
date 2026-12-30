package app.core.feature.onboarding

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import app.core.feature.auth.brandPlural
import app.core.feature.profile.PhotoMosaic
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.media.PhotoPrep
import app.core.model.OwnPhoto
import app.core.model.PhotoStatus
import app.core.ui.components.HelperLine
import app.core.ui.components.PrimaryButton
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The photos: up to the catalogue's maximum, at least its minimum, picked
 * with the system photo picker (no storage permission), framed, compressed
 * and uploaded while the person carries on choosing. The grid is the profile
 * editor's own ([PhotoMosaic]): the first photo large, held and dragged to
 * another place, how far one is on its way up, «در بررسی» while the server
 * decides. Under it what is wrong with one (refused, could not be opened, …),
 * then what makes a good photo, in four small drawings ([PhotoExamples]); in
 * words it is behind «راهنمای عکس» in the title's line ([PhotoTipsSheet]).
 */
@Composable
fun PhotosStep(state: OnboardingUiState, model: OnboardingViewModel, chrome: StepChrome) {
    val photos by model.photos.state.collectAsStateWithLifecycle()
    val language = screenLanguage()
    var failedToOpen by remember { mutableStateOf(false) }
    var tips by rememberSaveable { mutableStateOf(false) }

    PhotoPicking(model.photos, onOpenFailed = { failedToOpen = it }) { pick ->
        val rejected = photos.uploaded.firstOrNull { it.status == PhotoStatus.Rejected }
        // The grid's own error goes right under it; the step's (a failed send), at the page's end.
        val photoError = if (failedToOpen) brandString(R.string.onboarding_photos_open_failed) else photosErrorText(photos, rejected)
        OnboardingPage(
            chrome = chrome,
            title = brandString(R.string.onboarding_photos_title),
            opening = StepOpening(brandString(R.string.onboarding_photos_kicker), R.drawable.signup_photos),
            subtitle = brandString(R.string.onboarding_photos_min, Numerals.format(photos.min, language)),
            link = LineLink(brandString(R.string.photo_guide_title)) { tips = true },
            error = if (photoError == null) stepErrorText(state.error) else null,
            actions = {
                if (photos.tiles.isEmpty()) {
                    PrimaryButton(brandString(R.string.onboarding_photos_choose), pick, enabled = photos.free > 0)
                } else {
                    PrimaryButton(
                        brandString(R.string.onboarding_continue),
                        model::submitPhotos,
                        enabled = photos.enough,
                        loading = state.busy || photos.uploading,
                    )
                }
            },
        ) {
            Gap(OnboardingLayout.gridTop)
            PhotoMosaic(
                photos,
                onAdd = pick,
                onRetry = model.photos::retry,
                onMove = model.photos::move,
                onRemove = model.photos::remove,
                modifier = Modifier.easesHeight(),
                least = FIRST_PLACES,
            )
            if (photoError != null) HelperLine(photoError, Modifier.padding(top = OnboardingLayout.errorTop), error = true)
            PhotoExamples(Modifier.padding(top = OnboardingLayout.examplesTop))
        }
    }
    if (tips) PhotoTipsSheet(drawings = false) { tips = false }
}

/** The main photo and two beside it: enough to begin with; more places come as these are taken. */
private const val FIRST_PLACES = 3

/**
 * Takes on a new height smoothly instead of at once, so that what stands
 * around it moves aside. What it has no room for yet is not seen; at rest
 * nothing is cut off (a photo in the hand reaches over the edge).
 */
@Composable
private fun Modifier.easesHeight(): Modifier {
    val still = LocalReducedMotion.current
    val scope = rememberCoroutineScope()
    val ease = remember(scope) { HeightEase(scope) }
    return graphicsLayer { clip = ease.tight }.layout { measurable, constraints ->
        val content = measurable.measure(constraints)
        layout(content.width, ease.towards(content.height, still)) { content.place(0, 0) }
    }
}

/** A height on its way to the one asked for last. */
@Stable
private class HeightEase(private val scope: CoroutineScope) {
    private var way: Animatable<Int, AnimationVector1D>? = null

    /** There is more than it has room for yet. */
    var tight by mutableStateOf(false)
        private set

    fun towards(height: Int, still: Boolean): Int {
        val now = way?.takeIf { !still || it.targetValue == height } ?: Animatable(height, Int.VectorConverter).also { way = it }
        if (now.targetValue != height) scope.launch { now.animateTo(height, spring(dampingRatio = 0.9f, stiffness = 420f)) }
        tight = now.value < height
        return now.value
    }
}

/** What the photo grid has to say: the minimum kept, the network, too many, a failed upload, a refused photo; null when nothing. */
@Composable
internal fun photosErrorText(photos: PhotosState, rejected: OwnPhoto? = photos.uploaded.firstOrNull { it.status == PhotoStatus.Rejected }): String? = when {
    photos.keepMinimum -> brandPlural(R.plurals.onboarding_photos_keep_min, photos.min, photos.min)
    photos.error == UploadError.Offline -> brandString(R.string.error_offline)
    photos.error == UploadError.TooMany -> brandPlural(R.plurals.onboarding_photos_too_many, photos.max, photos.max)
    photos.error == UploadError.Failed -> brandString(R.string.onboarding_photos_failed)
    rejected != null -> rejected.rejectReason?.takeIf { it.isNotBlank() } ?: brandString(R.string.photo_rejected)
    else -> null
}

/**
 * Picking and framing new photos for [controller]: [content] gets the
 * function that opens the system photo picker (several at once while there
 * is room, no storage permission); each picked picture is then framed in
 * turn ([PhotoCropDialog]), compressed and handed to the controller, which
 * uploads it while the next is framed. [onOpenFailed] says whether the last
 * picture could not be opened.
 */
@Composable
internal fun PhotoPicking(
    controller: PhotosController,
    onOpenFailed: (Boolean) -> Unit,
    /** Prepares a framed picture and adds it; the editor runs this where leaving the screen cannot cancel it. */
    add: suspend (prepare: suspend () -> ByteArray?) -> Boolean = { prepare -> prepare()?.let(controller::add) ?: false },
    content: @Composable (pick: () -> Unit) -> Unit,
) {
    val photos by controller.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val prep = remember { PhotoPrep(context.applicationContext) }

    // Picked pictures waiting to be framed, one after the other.
    val queue = rememberSaveable(saver = uriListSaver) { mutableStateListOf<Uri>() }
    var queued by rememberSaveable { mutableIntStateOf(0) }
    var preparing by remember { mutableStateOf(false) }

    val pickMany = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(maxItems = MAX_PICK)) { uris ->
        val room = controller.state.value.free - queue.size
        queue.addAll(uris.take(room.coerceAtLeast(0)))
        queued = queue.size
    }
    val pickOne = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) {
            queue.add(uri)
            queued += 1
        }
    }
    val request = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
    val pick = {
        val room = photos.free - queue.size
        if (room > 1) pickMany.launch(request) else if (room == 1) pickOne.launch(request)
    }

    content(pick)

    // Framing the next picked picture. Keyed by the picture, so a frame never shows the one before it.
    val next = queue.firstOrNull()
    if (next != null) {
        key(next) {
            val loaded by produceState<Bitmap?>(null) {
                value = runCatching { prep.load(next) }.getOrNull()
                if (value == null) {
                    onOpenFailed(true)
                    queue.remove(next)
                }
            }
            // Quarter turns asked for, kept across a configuration change; the turned picture is made from them
            // (the one shown stays until the next is ready).
            var turns by rememberSaveable { mutableIntStateOf(0) }
            val current by produceState<Bitmap?>(null, loaded, turns) {
                val base = loaded ?: return@produceState
                value = if (turns % QUARTERS == 0) base else withContext(Dispatchers.Default) { rotateLeft(base, turns) }
            }
            val shown = current
            if (shown != null && !preparing) {
                PhotoCropDialog(
                    bitmap = shown,
                    index = (queued - queue.size).coerceAtLeast(0),
                    total = queued,
                    onUse = { frame ->
                        preparing = true
                        onOpenFailed(false)
                        scope.launch {
                            var opened = true
                            add {
                                runCatchingUnlessCancelled { prep.prepare(shown, frame).bytes }.getOrNull().also { if (it == null) opened = false }
                            }
                            if (!opened) onOpenFailed(true)
                            queue.remove(next)
                            preparing = false
                        }
                    },
                    onRotate = { turns = (turns + 1) % QUARTERS },
                    onAnother = {
                        // This one goes; another is picked in its place.
                        queue.remove(next)
                        queued -= 1
                        if (photos.free - queue.size > 0) pickOne.launch(request)
                    },
                    // Close and back drop this picture only; the next one picked comes up («۲ از ۳»).
                    onClose = { queue.remove(next) },
                )
            }
        }
    } else if (queued != 0) {
        queued = 0
    }
}

/** [quarters] quarter turns to the left (the crop's rotate). */
private fun rotateLeft(bitmap: Bitmap, quarters: Int): Bitmap =
    Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, Matrix().apply { postRotate(-QUARTER_DEGREES * quarters) }, true)

private const val QUARTERS = 4
private const val QUARTER_DEGREES = 90f

private const val MAX_PICK = 9

private val uriListSaver = androidx.compose.runtime.saveable.listSaver<androidx.compose.runtime.snapshots.SnapshotStateList<Uri>, String>(
    save = { list -> list.map { it.toString() } },
    restore = { saved -> mutableStateListOf<Uri>().apply { addAll(saved.map(Uri::parse)) } },
)

/** A local JPEG, decoded small off the main thread; [placeholder] is drawn until it is (or when it cannot be). */
@Composable
internal fun LocalPreview(
    file: File?,
    modifier: Modifier,
    alignment: Alignment = Alignment.Center,
    placeholder: @Composable BoxScope.() -> Unit = {},
) {
    val image by produceState<ImageBitmap?>(null, file) {
        value = file?.let { f ->
            withContext(Dispatchers.IO) {
                runCatching {
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeFile(f.path, bounds)
                    val sample = PhotoPrep.sampleSize(bounds.outWidth, bounds.outHeight, PREVIEW_SIDE)
                    BitmapFactory.decodeFile(f.path, BitmapFactory.Options().apply { inSampleSize = sample })?.asImageBitmap()
                }.getOrNull()
            }
        }
    }
    val current = image
    if (current != null) {
        Image(current, contentDescription = null, contentScale = ContentScale.Crop, alignment = alignment, modifier = modifier)
    } else {
        Box(modifier.background(AppTheme.template.colors.photoPlaceholder)) { placeholder() }
    }
}

private const val PREVIEW_SIDE = 480
