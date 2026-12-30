package app.core.feature.verify

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.core.LocalAppGraph
import app.core.R
import app.core.common.Clock
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.feature.call.openAppSettings
import app.core.feature.call.openNotificationSettings
import app.core.feature.paywall.wordsShade
import app.core.feature.settings.notificationsBlocked
import app.core.i18n.brandString
import app.core.ui.components.AppDialog
import app.core.ui.components.AppIconButton
import app.core.ui.components.IconButtonKind
import app.core.ui.components.LocalVerifiedBadges
import app.core.ui.components.aurora
import app.core.ui.icons.AppIcons
import app.core.ui.theme.BarIcons
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.SystemBarsOverride
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant

/**
 * «نشون بده خودتی»: a few seconds of film that the team compares with the
 * person's photos, and the badge that comes of it. [onPhotos] leads to the
 * photo editor, for who has no approved main photo to compare with.
 *
 * The camera's permission is asked for only behind «شروع», where the page
 * has said what for, and behind another film where it was given for one time
 * only; refused for good, the way to the phone's settings stands there, and
 * coming back with it given goes on by itself.
 */
@Composable
fun FaceCheckRoute(
    onBack: () -> Unit,
    onPhotos: () -> Unit,
    camera: @Composable (bitRate: Int, allowed: Boolean) -> FaceCamera = { bitRate, allowed -> rememberFrontCamera(bitRate, allowed) },
) {
    val graph = LocalAppGraph.current
    val context = LocalContext.current
    val activity = LocalActivity.current
    val seconds = rememberControl(AppControls.FaceSeconds)
    val model = viewModel {
        FaceCheckModel(graph.api, graph.faceCheck, graph.faceSender, graph.faceClips, graph.clock, createSavedStateHandle())
    }
    val ui by model.ui.collectAsStateWithLifecycle()
    var allowed by remember { mutableStateOf(context.mayUseCamera()) }
    // When the system was asked for the camera; 0 once it has answered.
    var askedAt by rememberSaveable { mutableLongStateOf(0L) }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { given ->
        val waited = SystemClock.uptimeMillis() - askedAt
        askedAt = 0
        allowed = given
        if (given) {
            model.toCamera()
        } else {
            model.cameraRefused(explain = activity?.shouldShowRequestPermissionRationale(Manifest.permission.CAMERA) == true, waited = waited)
        }
    }
    // In front of the camera, past the system's question where it has to be put. A slow phone takes its time to
    // show it, and answers a second one with a no of its own: tapped again meanwhile, nothing more is asked.
    val toCamera = {
        allowed = context.mayUseCamera()
        val now = SystemClock.uptimeMillis()
        when {
            allowed -> model.toCamera()
            askedAt != 0L && now - askedAt in 0 until ASKS_AGAIN_MS -> Unit
            else -> {
                askedAt = now
                ask.launch(Manifest.permission.CAMERA)
            }
        }
    }
    LifecycleStartEffect(model) {
        graph.push.notifications.clearVerification()
        allowed = context.mayUseCamera()
        when (model.ui.value.place) {
            // Back from the phone's settings.
            is FacePlace.NoCamera -> if (allowed) model.toCamera()
            // Taken away meanwhile: the system ends the process then, and the page came back without it.
            is FacePlace.Filming -> if (!allowed) model.back()
            else -> model.look()
        }
        onStopOrDispose { model.cut() }
    }
    // Another film, and the permission was for one time only.
    val filming = ui.place is FacePlace.Filming
    LaunchedEffect(filming) { if (filming && model.ui.value.place is FacePlace.Filming && !context.mayUseCamera()) toCamera() }
    // Switched off in the panel meanwhile: said at once, and not after a film that nobody would look at.
    val inUse = LocalVerifiedBadges.current
    var wasInUse by remember { mutableStateOf(inUse) }
    LaunchedEffect(inUse) {
        if (wasInUse && !inUse) model.close()
        wasInUse = inUse
    }
    // The super like that came with the yes counts at once.
    LaunchedEffect(ui.joy) { if (ui.joy?.superLike == true) graph.entitlements.refresh() }
    SystemBarsOverride(BarIcons(lightStatus = true, lightNavigation = true))
    FaceCheckScreen(
        ui = ui,
        now = rememberNow(graph.clock, listOfNotNull(ui.said?.nextStartAt, ui.until).maxOrNull()),
        muted = notificationsBlocked(),
        tools = StageTools(camera = { camera(FaceCheckModel.bitRate(seconds, ui.light), allowed) }),
        onFilm = { model.film(it, seconds) },
        actions = FaceActions(
            onLeave = onBack,
            onStart = { if (model.mayFilm()) toCamera() },
            onLater = {
                model.later()
                onBack()
            },
            onRead = model::read,
            onPhotos = onPhotos,
            onUpdate = { activity?.let(graph.store.info::openAppPage) },
            onSettings = { openAppSettings(context) },
            onNotifications = { openNotificationSettings(context) },
            onStepBack = { model.back() },
            onReady = model::ready,
            onAgain = model::again,
            onSend = model::send,
        ),
    )
}

/** The page of [ui], at [now]. [muted]: word of the answer would not reach them, the phone keeps the app's notifications away. */
@Composable
internal fun FaceCheckScreen(
    ui: FaceCheckUi,
    now: Instant,
    tools: StageTools,
    actions: FaceActions,
    onFilm: (FaceCamera) -> Unit,
    modifier: Modifier = Modifier,
    muted: Boolean = false,
) {
    // Leaving would delete it.
    val film = ui.place.held != null
    var leaving by rememberSaveable { mutableStateOf(false) }
    val back = {
        when {
            film -> leaving = true
            ui.place is FacePlace.Filming || ui.place is FacePlace.NoCamera -> actions.onStepBack()
            else -> actions.onLeave()
        }
    }
    BackHandler(enabled = film || ui.place is FacePlace.Filming || ui.place is FacePlace.NoCamera, onBack = back)
    val scene = Scene(ui, ui.page(now))
    val calm = LocalReducedMotion.current
    Box(modifier.fillMaxSize().aurora().wordsShade()) {
        AnimatedContent(
            targetState = scene,
            transitionSpec = {
                val time = if (calm) Motion.REDUCED_MS else Motion.MEDIUM_MS
                fadeIn(tween(time)) togetherWith fadeOut(tween(if (calm) Motion.REDUCED_MS else Motion.SHORT_MS))
            },
            contentKey = { it.key },
            label = "face check",
        ) { shown -> SceneAt(shown, now, muted, tools, actions, onFilm) }
        Row(Modifier.statusBarsPadding().padding(start = Space.sm, top = Space.xs)) {
            AppIconButton(AppIcons.Back, brandString(R.string.action_back), back, kind = IconButtonKind.Glass)
        }
    }
    if (leaving && film) {
        AppDialog(
            title = brandString(R.string.verify_leave_title),
            body = brandString(R.string.verify_leave_body),
            confirm = brandString(R.string.verify_leave_go),
            onConfirm = {
                leaving = false
                actions.onLeave()
            },
            dismiss = brandString(R.string.verify_leave_stay),
            onDismiss = { leaving = false },
        )
    }
    // Sent, or gone, while the question stood there: it is not asked again of the next film.
    LaunchedEffect(film) { if (!film) leaving = false }
}

@Composable
private fun SceneAt(scene: Scene, now: Instant, muted: Boolean, tools: StageTools, actions: FaceActions, onFilm: (FaceCamera) -> Unit) {
    when (val place = scene.ui.place) {
        is FacePlace.Filming, is FacePlace.Looking, is FacePlace.Sending, is FacePlace.Held -> FaceStage(place, scene.ui.trouble, tools, actions, onFilm)
        is FacePlace.NoCamera -> PhonePage(
            glyph = AppIcons.Camera,
            title = brandString(R.string.verify_camera_title),
            line = brandString(if (place.asks) R.string.verify_camera_asks else R.string.verify_camera_refused),
            go = brandString(if (place.asks) R.string.verify_camera_allow else R.string.action_open_settings),
            onGo = if (place.asks) actions.onStart else actions.onSettings,
            other = brandString(R.string.verify_later),
            onOther = actions.onLater,
        )
        FacePlace.OldApp -> PhonePage(
            glyph = AppIcons.Rotate,
            title = brandString(R.string.verify_title),
            line = brandString(R.string.verify_old_line),
            go = brandString(R.string.update_required_action),
            onGo = actions.onUpdate,
            other = brandString(R.string.verify_later),
            onOther = actions.onLater,
        )
        FacePlace.Closed -> PhonePage(
            glyph = AppIcons.Shield,
            title = brandString(R.string.verify_title),
            line = brandString(R.string.verify_other_line),
            go = brandString(R.string.action_ok),
            onGo = actions.onLeave,
        )
        FacePlace.NoPhoto -> FaceAnswer(scene.ui, FacePage.NoPhoto(waiting = scene.ui.mainPhoto == MainPhoto.InReview), now, muted, actions)
        FacePlace.Standing -> FaceAnswer(scene.ui, scene.page, now, muted, actions)
    }
}

/** What is on the page; one with another [key] takes its place, the same one only changes. */
private class Scene(val ui: FaceCheckUi, val page: FacePage) {
    val key: Any = when (ui.place) {
        // The oval stays where it is from the camera to the last byte.
        is FacePlace.Filming, is FacePlace.Looking, is FacePlace.Sending, is FacePlace.Held -> "stage"
        FacePlace.Standing -> page::class
        // The same page, whoever said that the photo is missing.
        FacePlace.NoPhoto -> FacePage.NoPhoto::class
        else -> ui.place::class
    }
}

/** Now; once more when the page is come back to, and when [until] is over and the next film may be made. */
@Composable
internal fun rememberNow(clock: Clock, until: Instant?): Instant {
    var now by remember { mutableStateOf(clock.now()) }
    val scope = rememberCoroutineScope()
    LifecycleResumeEffect(clock, until) {
        now = clock.now()
        val wait = until?.let { Duration.between(now, it).toMillis() } ?: 0L
        val waiting = if (wait <= 0) null else scope.launch {
            delay(wait + 1)
            now = clock.now()
        }
        onPauseOrDispose { waiting?.cancel() }
    }
    return now
}

/** A question of the system that has not come up after this long may be put again. */
private const val ASKS_AGAIN_MS = 3_000L

private fun Context.mayUseCamera(): Boolean = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
