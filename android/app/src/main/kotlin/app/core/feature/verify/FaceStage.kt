package app.core.feature.verify

import android.view.WindowManager
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.GenericShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.toRect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.paywall.SHADE
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.VerificationPrompt
import app.core.ui.components.LightAction
import app.core.ui.components.LightButton
import app.core.ui.components.aurora
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.delay
import java.io.File
import kotlin.math.roundToInt

/** What the stage films with and shows a film with: the phone's own, or a test's. */
internal class StageTools(
    val camera: @Composable () -> FaceCamera,
    val film: @Composable (File, Modifier) -> Unit = { film, modifier -> FaceFilm(film, modifier) },
)

/**
 * In front of the camera, and the film that came of it: the same page for
 * both, so the oval stays where the face was. [onFilm] is asked for once
 * for each take, with the camera to film it.
 */
@Composable
internal fun FaceStage(place: FacePlace, trouble: FaceTrouble?, tools: StageTools, actions: FaceActions, onFilm: (FaceCamera) -> Unit, modifier: Modifier = Modifier) {
    BoxWithConstraints(modifier.fillMaxSize()) {
        val plan = rememberStagePlan(constraints.maxWidth, constraints.maxHeight)
        when (place) {
            is FacePlace.Filming -> CameraStage(plan, place, trouble, tools.camera(), actions, onFilm)
            is FacePlace.Looking -> FilmStage(plan, { tools.film(place.film, it) }, 1f, brandString(if (place.left) R.string.verify_left_title else R.string.verify_look_title)) {
                Hint(brandString(if (place.left) R.string.verify_left_line else R.string.verify_look_line))
                SendOr(brandString(R.string.verify_send), actions)
            }
            is FacePlace.Held -> FilmStage(plan, { tools.film(place.film, it) }, 0f, brandString(R.string.verify_left_title)) {
                if (trouble != null) FacePill(sendingTrouble(trouble), icon = if (trouble == FaceTrouble.Offline) AppIcons.WifiOff else AppIcons.Clock, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                SendOr(brandString(R.string.verify_send_again), actions)
            }
            is FacePlace.Sending -> FilmStage(plan, { tools.film(place.film, it) }, place.share, brandString(R.string.verify_sending), sending = true) {
                Hint(brandString(R.string.verify_sending_line))
                Spacer(Modifier.height(StageRoom.buttons))
            }
            else -> Unit
        }
    }
}

// MARK: - The camera

@Composable
private fun CameraStage(plan: StagePlan, place: FacePlace.Filming, trouble: FaceTrouble?, camera: FaceCamera, actions: FaceActions, onFilm: (FaceCamera) -> Unit) {
    if (camera.sight == FaceSight.Missing) {
        return PhonePage(
            glyph = AppIcons.VideoOff,
            title = brandString(R.string.verify_camera_missing_title),
            line = brandString(R.string.verify_camera_missing_line),
            go = brandString(R.string.action_ok),
            onGo = actions.onStepBack,
            modifier = Modifier.aurora(),
        )
    }
    val shot = place.shot
    LaunchedEffect(place.take) { if (shot is Shot.Counting) onFilm(camera) }
    BrightAndAwake()
    ShotTouch(shot)
    val still = LocalReducedMotion.current
    val open by animateFloatAsState(
        if (camera.sight == FaceSight.Ready) 1f else 0f,
        if (still) tween(Motion.REDUCED_MS) else spring(dampingRatio = 0.72f, stiffness = 240f),
        label = "open",
    )
    camera.Picture(Modifier.fillMaxSize())
    Cover(plan.oval) { open }
    OvalRing(plan.oval, PARTS, filmed(shot))
    InOval(plan) {
        when {
            camera.sight == FaceSight.Taken -> InsideWords(AppIcons.VideoOff, brandString(R.string.verify_camera_taken))
            camera.sight != FaceSight.Ready -> Opening()
            shot is Shot.Counting -> Count(shot.left)
        }
    }
    StageWordsAt(plan, shotWords(shot))
    StageDock(plan) {
        when (shot) {
            Shot.Framing, Shot.Asking -> {
                if (trouble != null) FacePill(troubleText(trouble), icon = if (trouble == FaceTrouble.Offline) AppIcons.WifiOff else AppIcons.Clock, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
                else Hint(brandString(R.string.verify_tip))
                LightButton(brandString(R.string.verify_ready), actions.onReady, enabled = camera.sight == FaceSight.Ready, loading = shot == Shot.Asking)
                Spacer(Modifier.height(Space.minTouch))
            }
            is Shot.Counting, is Shot.Moving, Shot.Ending -> {
                FacePill(brandString(R.string.verify_rolling), mark = { RedDot(shot is Shot.Moving) })
                Spacer(Modifier.height(StageRoom.buttons))
            }
        }
    }
}

/** How much of the film there is, 0 to 1: a movement's part of the ring fills in the time the movement has. */
@Composable
private fun filmed(shot: Shot): () -> Float {
    val share = remember { Animatable(0f) }
    LaunchedEffect(shot) {
        when (shot) {
            is Shot.Moving -> {
                share.snapTo(shot.index / shot.count.toFloat())
                share.animateTo((shot.index + 1) / shot.count.toFloat(), tween(shot.millis.toInt(), easing = LinearEasing))
            }
            Shot.Ending -> share.animateTo(1f, tween(Motion.SHORT_MS))
            else -> share.animateTo(0f, tween(Motion.MEDIUM_MS))
        }
    }
    return { share.value }
}

/** What stands over the oval at [shot]. */
@Composable
private fun shotWords(shot: Shot): StageWords = when (shot) {
    Shot.Framing, Shot.Asking -> StageWords("frame", brandString(R.string.verify_frame)) { RestingFace(it) }
    is Shot.Counting -> StageWords("steady", brandString(R.string.verify_steady)) { RestingFace(it) }
    is Shot.Moving -> StageWords(shot.index, movementText(shot.prompt)) { MovingFace(shot.prompt, it) }
    Shot.Ending -> StageWords("done", brandString(R.string.verify_done)) { MedalSign(AppIcons.CheckHeavy, it * 0.8f, Modifier.padding(it * 0.1f)) }
}

/** The hand feels each number, each change of movement and the end: the eyes are somewhere else. */
@Composable
private fun ShotTouch(shot: Shot) {
    val haptics = rememberHaptics()
    LaunchedEffect(shot) {
        when (shot) {
            is Shot.Counting -> haptics(Touch.Select)
            is Shot.Moving -> haptics(Touch.Threshold)
            Shot.Ending -> haptics(Touch.Success)
            Shot.Framing, Shot.Asking -> Unit
        }
    }
}

/** The screen as bright as it goes, to light the face, and awake; both as they were before once this goes. */
@Composable
private fun BrightAndAwake() {
    val view = LocalView.current
    val window = LocalActivity.current?.window
    DisposableEffect(view, window) {
        val before = window?.attributes?.screenBrightness
        fun shine(bright: Float) = window?.run { attributes = attributes.apply { screenBrightness = bright } }
        view.keepScreenOn = true
        shine(WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_FULL)
        onDispose {
            view.keepScreenOn = false
            shine(before ?: WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE)
        }
    }
}

/** Three, two, one: each number comes large and settles. */
@Composable
private fun Count(left: Int) {
    val still = LocalReducedMotion.current
    AnimatedContent(
        left,
        transitionSpec = {
            if (still) fadeIn(tween(Motion.REDUCED_MS)) togetherWith fadeOut(tween(Motion.REDUCED_MS))
            else (scaleIn(spring(0.6f, 260f), initialScale = 1.6f) + fadeIn(tween(Motion.SHORT_MS))) togetherWith (scaleOut(tween(Motion.SHORT_MS), targetScale = 0.7f) + fadeOut(tween(Motion.SHORT_MS)))
        },
        contentAlignment = Alignment.Center,
        label = "count",
    ) { n ->
        Box(Modifier.size(StageRoom.count).background(SHADE.copy(alpha = 0.46f), CircleShape), contentAlignment = Alignment.Center) {
            LargeNumber(Numerals.format(n, screenLanguage()), Modifier.semantics { liveRegion = LiveRegionMode.Assertive })
        }
    }
}

@Composable
private fun Opening() {
    var slow by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(SLOW_MS)
        slow = true
    }
    if (slow) InsideWords(null, brandString(R.string.verify_camera_opens))
    else CircularProgressIndicator(color = Color.White, trackColor = Color.White.copy(alpha = 0.24f), strokeWidth = 3.dp, modifier = Modifier.size(StageRoom.wait))
}

/** Words in the oval while there is no picture in it. */
@Composable
private fun InsideWords(icon: ImageVector?, text: String) {
    Column(Modifier.padding(horizontal = Space.xl), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(Space.md)) {
        if (icon != null) Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(StageRoom.wait))
        else CircularProgressIndicator(color = Color.White, trackColor = Color.White.copy(alpha = 0.24f), strokeWidth = 3.dp, modifier = Modifier.size(StageRoom.wait))
        Text(text, style = AppTheme.template.type.body.evenLines(), color = Color.White, textAlign = TextAlign.Center, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
    }
}

// MARK: - The film

/** The film in the oval, the ring filled as far as [share]; while [sending], how much is up stands over it. */
@Composable
private fun FilmStage(plan: StagePlan, film: @Composable (Modifier) -> Unit, share: Float, title: String, sending: Boolean = false, dock: @Composable ColumnScope.() -> Unit) {
    val up by animateFloatAsState(share, tween(Motion.MEDIUM_MS), label = "up")
    film(Modifier.fillMaxSize())
    Cover(plan.oval) { 1f }
    OvalRing(plan.oval, if (sending) 1 else PARTS, { up })
    if (sending) {
        InOval(plan) {
            Box(Modifier.fillMaxSize().clip(OVAL).background(SHADE.copy(alpha = 0.5f)), contentAlignment = Alignment.Center) {
                LargeNumber(percentAlone((up * 100).roundToInt()))
            }
        }
    }
    StageWordsAt(plan, StageWords(title, title) { if (sending) MovingFace(VerificationPrompt.Smile, it) else RestingFace(it) })
    StageDock(plan, content = dock)
}

/** A number over a face, read from an arm's length. */
@Composable
private fun LargeNumber(text: String, modifier: Modifier = Modifier) {
    val display = AppTheme.template.type.display
    Text(text, style = display.copy(fontSize = display.fontSize * NUMBER, lineHeight = display.lineHeight * NUMBER), color = Color.White, modifier = modifier)
}

/** «۴۲٪» on its own: the mark keeps the Persian sign after its number, as in a sentence. */
@Composable
private fun percentAlone(share: Int): String = Numerals.percent(share, screenLanguage()).replace("٪", "\u200F٪")

@Composable
private fun SendOr(send: String, actions: FaceActions) {
    LightButton(send, actions.onSend)
    LightAction(brandString(R.string.verify_retake), actions.onAgain)
}

/** Why it did not get through: the film is still there, so what is missing is the network and not another try at filming. */
@Composable
private fun sendingTrouble(why: FaceTrouble): String =
    if (why == FaceTrouble.Offline) brandString(R.string.verify_trouble_unsent) else troubleText(why)

// MARK: - Both

/** The dark over everything but the oval. */
@Composable
private fun Cover(oval: Rect, open: () -> Float) =
    Box(Modifier.fillMaxSize().cutOut(oval, open).aurora().background(SHADE.copy(alpha = COVER)))

/** A face that does nothing yet. */
@Composable
private fun RestingFace(size: Dp) = MovingFace(VerificationPrompt.Unknown, size)

@Composable
private fun Hint(text: String) =
    Text(text, style = AppTheme.template.type.bodySm.evenLines(), color = Color.White.copy(alpha = QUIET), textAlign = TextAlign.Center)

@Composable
private fun RedDot(lit: Boolean) =
    Box(Modifier.size(StageRoom.dot).background(if (lit) RECORDING else Color.White.copy(alpha = 0.5f), CircleShape))

private object StageRoom {
    val buttons = 56.dp
    val count = 116.dp
    val wait = 36.dp
    val dot = 10.dp
}

private val OVAL = GenericShape { size, _ -> addOval(size.toRect()) }

/** The parts of the ring: one for each movement a check asks for. */
private const val PARTS = 2

/** A number over the face, against the largest type there is. */
private const val NUMBER = 1.5f

/** How dark the aurora is around the face, so the face is what one sees. */
private const val COVER = 0.52f
private const val SLOW_MS = 1_600L
private val RECORDING = Color(0xFFFF4D5E)
