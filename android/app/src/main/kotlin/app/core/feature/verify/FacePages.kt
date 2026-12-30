package app.core.feature.verify

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.isolate
import app.core.feature.card.rememberNumbers
import app.core.feature.card.rememberTimeOfDay
import app.core.feature.settings.PageIcons
import app.core.i18n.brandString
import app.core.model.VerificationRefusal
import app.core.ui.components.Celebration
import app.core.ui.components.CelebrationKind
import app.core.ui.components.LightAction
import app.core.ui.components.LightButton
import app.core.ui.components.NameLine
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId

/** What can be pressed on the face check's page. */
@Immutable
internal class FaceActions(
    /** Leaves the page. */
    val onLeave: () -> Unit = {},
    /** To the camera, past the permission if it is needed. */
    val onStart: () -> Unit = {},
    /** Not now: Home does not offer it for a while. */
    val onLater: () -> Unit = {},
    val onRead: () -> Unit = {},
    val onPhotos: () -> Unit = {},
    val onUpdate: () -> Unit = {},
    val onSettings: () -> Unit = {},
    /** To the phone's own switch for the app's notifications. */
    val onNotifications: () -> Unit = {},
    /** One step back from the camera, to how things stand. */
    val onStepBack: () -> Unit = {},
    val onReady: () -> Unit = {},
    val onAgain: () -> Unit = {},
    val onSend: () -> Unit = {},
)

/** How things stand at [now], as a page of its own for each answer. [muted]: the phone keeps the app's notifications away. */
@Composable
internal fun FaceAnswer(ui: FaceCheckUi, page: FacePage, now: Instant, muted: Boolean, actions: FaceActions, modifier: Modifier = Modifier) {
    when (page) {
        FacePage.Reading -> ReadingPage(modifier)
        is FacePage.Unread -> PhonePage(
            glyph = if (page.why == FaceTrouble.Offline) AppIcons.WifiOff else AppIcons.Clock,
            title = brandString(R.string.verify_unread_title),
            line = troubleText(page.why),
            go = brandString(R.string.action_try_again),
            onGo = actions.onRead,
            modifier = modifier,
        )
        is FacePage.Why -> WhyPage(ui, page, actions, modifier)
        FacePage.Half -> Again(ui, brandString(R.string.verify_half_title), brandString(R.string.verify_half_line), brandString(R.string.verify_half_go), null, actions, modifier) { MedalSign(AppIcons.Video, it) }
        is FacePage.Unseen -> Again(ui, brandString(R.string.verify_unseen_title), brandString(R.string.verify_unseen_line), brandString(R.string.verify_retake), page.until?.let { Opens(it, now) }, actions, modifier) { HollowBadge(it) }
        is FacePage.Lapsed -> Again(ui, brandString(R.string.verify_lapsed_title), brandString(R.string.verify_lapsed_line), brandString(R.string.verify_start), page.until?.let { Opens(it, now) }, actions, modifier) { HollowBadge(it) }
        is FacePage.TooMany -> Again(ui, brandString(R.string.verify_many_title), brandString(R.string.verify_many_line), brandString(R.string.verify_retake), Opens(page.until, now), actions, modifier) { MedalSign(AppIcons.Clock, it) }
        is FacePage.Waiting -> WaitingPage(ui, page, muted, actions, modifier)
        is FacePage.Yes -> if (page.joy == null) WornPage(ui, actions, modifier) else YesPage(ui, page.joy, actions, modifier)
        is FacePage.No -> NoPage(ui, page, page.until?.let { Opens(it, now) }, actions, modifier)
        is FacePage.NoPhoto -> NoPhotoPage(ui, page.waiting, actions, modifier)
        is FacePage.Other -> PhonePage(
            glyph = AppIcons.Shield,
            title = brandString(R.string.verify_title),
            line = page.text ?: brandString(R.string.verify_other_line),
            go = brandString(R.string.action_ok),
            onGo = actions.onLeave,
            modifier = modifier,
        )
    }
}

/** Nothing for a moment, so an answer that is already on its way just appears; then a ring that turns. */
@Composable
private fun ReadingPage(modifier: Modifier = Modifier) {
    var slow by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(SLOW_MS)
        slow = true
    }
    val loading = brandString(R.string.ui_loading)
    Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        if (slow) {
            CircularProgressIndicator(
                color = Color.White,
                trackColor = Color.White.copy(alpha = 0.24f),
                strokeWidth = 3.dp,
                modifier = Modifier.size(36.dp).semantics { contentDescription = loading },
            )
        }
    }
}

/** What it is, how it goes and what becomes of the film: before anybody is asked for a camera. */
@Composable
private fun WhyPage(ui: FaceCheckUi, page: FacePage.Why, actions: FaceActions, modifier: Modifier = Modifier) {
    val tints = AppTheme.template.tints
    FaceFrame(
        title = brandString(R.string.verify_title),
        line = brandString(if (page.superLike) R.string.verify_why_gift else R.string.verify_why_line),
        picture = { size -> FaceMedal(ui.photo, size, MedalRing.Open) { LargeBadge(size * FaceLayout.BADGE) } },
        modifier = modifier,
        dock = {
            LightButton(brandString(R.string.verify_start), actions.onStart)
            LightAction(brandString(R.string.verify_later), actions.onLater)
        },
    ) {
        FacePanel {
            FaceFact(AppIcons.Video, tints.violet, brandString(R.string.verify_film_title), brandString(R.string.verify_film_line))
            FaceFact(AppIcons.Person, tints.rose, brandString(R.string.verify_team_title), brandString(R.string.verify_team_line))
            FaceFact(AppIcons.Trash, tints.mint, brandString(R.string.verify_gone_title), brandString(R.string.verify_gone_line))
        }
        Quiet(AppIcons.Lock, brandString(R.string.verify_private), Modifier.padding(top = Space.lg))
    }
}

/** A quiet line with its icon, under everything else. */
@Composable
private fun Quiet(icon: ImageVector, text: String, modifier: Modifier = Modifier) {
    Row(modifier.widthIn(max = FaceLayout.words), horizontalArrangement = Arrangement.spacedBy(Space.sm, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, contentDescription = null, tint = Color.White.copy(alpha = QUIET), modifier = Modifier.size(FaceLayout.pillIcon))
        Text(text, style = AppTheme.template.type.bodySm.evenLines(), color = Color.White.copy(alpha = QUIET), modifier = Modifier.weight(1f, fill = false))
    }
}

/** When the next film may be made, seen from [now]. */
private class Opens(val at: Instant, val now: Instant)

/** A page that asks for a film again ([go]), or says from when on it may be made ([opens]). */
@Composable
private fun Again(
    ui: FaceCheckUi,
    title: String,
    line: String,
    go: String,
    opens: Opens?,
    actions: FaceActions,
    modifier: Modifier = Modifier,
    sign: @Composable (Dp) -> Unit,
) = FaceFrame(
    title = title,
    line = line,
    picture = { size -> FaceMedal(ui.photo, size, MedalRing.Open) { sign(size * FaceLayout.SIGN) } },
    modifier = modifier,
    dock = { StartDock(go, opens, actions) },
)

/** The way to the camera; while it is closed, when it opens. */
@Composable
private fun StartDock(go: String, opens: Opens?, actions: FaceActions) {
    if (opens == null) {
        LightButton(go, actions.onStart)
        LightAction(brandString(R.string.verify_later), actions.onLater)
    } else {
        FacePill(opensText(opens.at, opens.now), icon = AppIcons.Clock)
        LightAction(brandString(R.string.action_ok), actions.onLeave, Modifier.padding(top = Space.xs))
    }
}

/** «فردا ساعت ۱۴:۳۰ دوباره می‌تونی»: the three starts of a day come back within the next one. */
@Composable
internal fun opensText(at: Instant, now: Instant): String {
    val time = rememberTimeOfDay()(at)
    val zone = ZoneId.systemDefault()
    val today = at.atZone(zone).toLocalDate() == now.atZone(zone).toLocalDate()
    return brandString(R.string.verify_opens, brandString(if (today) R.string.verify_opens_today else R.string.verify_opens_tomorrow, time))
}

/**
 * The team has it: the hand feels it arrive, as a message that is sent. The
 * ring turns while they look; nothing here is waited for with the screen on:
 * the page promises word of the answer, and says so where the phone would
 * keep that word away ([muted]).
 */
@Composable
private fun WaitingPage(ui: FaceCheckUi, page: FacePage.Waiting, muted: Boolean, actions: FaceActions, modifier: Modifier = Modifier) {
    val haptics = rememberHaptics()
    LaunchedEffect(page.just) { if (page.just) haptics(Touch.Success) }
    FaceFrame(
        title = brandString(if (page.just) R.string.verify_sent_title else R.string.verify_waits_title),
        line = brandString(if (page.just) R.string.verify_sent_line else R.string.verify_waits_line),
        picture = { size -> FaceMedal(ui.photo, size, MedalRing.Turning) { MedalSign(if (page.just) AppIcons.CheckHeavy else AppIcons.Clock, size * FaceLayout.SIGN) } },
        modifier = modifier,
        dock = { LightButton(brandString(R.string.action_ok), actions.onLeave) },
    ) {
        FacePill(brandString(R.string.verify_waits_tip), icon = AppIcons.Image)
        if (muted) {
            FacePanel(Modifier.padding(top = Space.md)) {
                FaceFact(
                    PageIcons.BellOff,
                    AppTheme.template.tints.sand,
                    brandString(R.string.settings_notify_blocked),
                    brandString(R.string.verify_waits_bell),
                    onClick = actions.onNotifications,
                    label = brandString(R.string.action_open_settings),
                )
            }
        }
    }
}

/** The kind no: the team's own words for it, what helps, and the way back to the camera. */
@Composable
private fun NoPage(ui: FaceCheckUi, page: FacePage.No, opens: Opens?, actions: FaceActions, modifier: Modifier = Modifier) {
    FaceFrame(
        title = brandString(R.string.verify_no_title),
        line = page.text ?: brandString(R.string.verify_no_line),
        picture = { size -> FaceMedal(ui.photo, size, MedalRing.Open) { MedalSign(AppIcons.Rotate, size * FaceLayout.SIGN) } },
        modifier = modifier,
        dock = { StartDock(brandString(R.string.verify_retake), opens, actions) },
    ) {
        Helps(page.reason, actions.onPhotos)
    }
}

/** What makes the next film a yes: first what this one lacked. */
@Composable
private fun Helps(reason: VerificationRefusal, onPhotos: () -> Unit) {
    val tints = AppTheme.template.tints
    FacePanel {
        when (reason) {
            VerificationRefusal.NotSamePerson -> FaceFact(AppIcons.Image, tints.violet, brandString(R.string.verify_help_photo), onClick = onPhotos, label = brandString(R.string.verify_no_photos))
            VerificationRefusal.PromptsNotFollowed -> FaceFact(FaceIcons.Slow, tints.violet, brandString(R.string.verify_help_slow))
            VerificationRefusal.SeveralPeople -> FaceFact(FaceIcons.Face, tints.violet, brandString(R.string.verify_help_alone))
            else -> Unit
        }
        FaceFact(FaceIcons.Sun, tints.sand, brandString(R.string.verify_help_light))
        if (reason != VerificationRefusal.PromptsNotFollowed) FaceFact(FaceIcons.Slow, tints.mint, brandString(R.string.verify_help_slow))
    }
}

/** Nothing to compare a film with yet: to the photos, or to wait for the team's yes on one. */
@Composable
private fun NoPhotoPage(ui: FaceCheckUi, waiting: Boolean, actions: FaceActions, modifier: Modifier = Modifier) = FaceFrame(
    title = brandString(if (waiting) R.string.verify_photo_waits_title else R.string.verify_no_photo_title),
    line = brandString(if (waiting) R.string.verify_photo_waits_line else R.string.verify_no_photo_line),
    picture = { size -> FaceMedal(ui.photo.takeIf { waiting }, size, if (waiting) MedalRing.Turning else MedalRing.Open, glyph = AppIcons.Image.takeIf { !waiting }) { MedalSign(if (waiting) AppIcons.Clock else AppIcons.Plus, size * FaceLayout.SIGN) } },
    modifier = modifier,
    dock = {
        if (waiting) {
            LightButton(brandString(R.string.action_ok), actions.onLeave)
        } else {
            LightButton(brandString(R.string.verify_no_photo_go), actions.onPhotos)
            LightAction(brandString(R.string.verify_later), actions.onLater)
        }
    },
)

/** A page about the phone and not about the person: its [glyph] stands in the ring. */
@Composable
internal fun PhonePage(
    glyph: ImageVector,
    title: String,
    line: String?,
    go: String,
    onGo: () -> Unit,
    modifier: Modifier = Modifier,
    other: String? = null,
    onOther: () -> Unit = {},
) = FaceFrame(
    title = title,
    line = line,
    picture = { size -> FaceMedal(null, size, MedalRing.Open, glyph = glyph) },
    modifier = modifier,
    dock = {
        LightButton(go, onGo)
        if (other != null) LightAction(other, onOther)
    },
)

/** The badge is theirs already. */
@Composable
private fun WornPage(ui: FaceCheckUi, actions: FaceActions, modifier: Modifier = Modifier) = FaceFrame(
    title = brandString(R.string.verify_badge_title),
    line = brandString(R.string.verify_badge_line),
    picture = { size -> FaceMedal(ui.photo, size, MedalRing.Whole) { LargeBadge(size * FaceLayout.BADGE) } },
    modifier = modifier,
    dock = { LightButton(brandString(R.string.action_ok), actions.onLeave) },
) { SeenSo(ui) }

/**
 * A yes that is news: the ring round their photo closes, the badge springs
 * onto it with hearts and paper flying from there, and their name stands
 * below as everybody sees it from now on. One strong tick in the hand, once.
 */
@Composable
private fun YesPage(ui: FaceCheckUi, joy: OwnFaceCheck.Joy, actions: FaceActions, modifier: Modifier = Modifier) {
    val still = LocalReducedMotion.current
    val haptics = rememberHaptics()
    val ring = remember { Animatable(if (still) 1f else 0f) }
    val badge = remember { Animatable(if (still) 1f else 0f) }
    val wave = remember { Animatable(if (still) 1f else 0f) }
    var landed by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        ring.animateTo(1f, tween(Motion.EMPHASIZED_MS, easing = Motion.EmphasizedDecelerate))
        landed = true
        haptics(Touch.Success)
        launch { badge.animateTo(1f, spring(dampingRatio = 0.46f, stiffness = 210f)) }
        wave.animateTo(1f, tween(WAVE_MS, easing = Motion.EmphasizedDecelerate))
    }
    // Where the medal came to stand, as a share of the page: the hearts fly out from there.
    var height by remember { mutableFloatStateOf(0f) }
    var burst by remember { mutableFloatStateOf(0.3f) }
    Box(modifier.fillMaxSize().onPlaced { height = it.size.height.toFloat() }) {
        FaceFrame(
            title = brandString(R.string.verify_yes_title),
            line = brandString(R.string.verify_yes_line),
            titleStyle = AppTheme.template.type.display,
            picture = { size ->
                Box(Modifier.onPlaced { if (height > 0f && !landed) burst = (it.positionInRoot().y + it.size.height / 2f) / height }, contentAlignment = Alignment.Center) {
                    Canvas(Modifier.size(size).clearAndSetSemantics {}) {
                        val out = wave.value
                        if (out > 0f && out < 1f) drawCircle(Color.White.copy(alpha = 0.5f * (1f - out)), this.size.width * (0.5f + 0.7f * out), style = Stroke(6.dp.toPx() * (1f - out) + 0.5f))
                    }
                    FaceMedal(ui.photo, size, MedalRing.Whole, closed = { ring.value }) {
                        LargeBadge(
                            size * YES_BADGE,
                            Modifier.graphicsLayer {
                                val shown = badge.value
                                scaleX = shown
                                scaleY = shown
                                rotationZ = -48f * (1f - shown)
                                alpha = (shown * 3f).coerceIn(0f, 1f)
                            },
                        )
                    }
                }
            },
            dock = { LightButton(brandString(R.string.verify_yes_go), actions.onLeave) },
        ) {
            SeenSo(ui)
            if (joy.superLike) FacePill(brandString(R.string.verify_yes_gift), Modifier.padding(top = Space.md), icon = AppIcons.Star)
        }
        if (landed) Celebration(CelebrationKind.Burst(0.5f, burst), Modifier.fillMaxSize())
    }
}

/** The person's name with the badge after it, as everybody else has it before them. */
@Composable
private fun ColumnScope.SeenSo(ui: FaceCheckUi) {
    if (ui.name.isBlank()) return
    val t = AppTheme.template
    val number = rememberNumbers()
    FacePanel(Modifier.semantics(mergeDescendants = true) {}) {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(brandString(R.string.verify_yes_seen), style = t.type.bodySm, color = Color.White.copy(alpha = QUIET), textAlign = TextAlign.Center)
            Box(Modifier.heightIn(min = SEEN_LINE), contentAlignment = Alignment.Center) {
                NameLine(isolate(ui.name), ui.age?.let(number), verified = true, online = false, onPhoto = true)
            }
        }
    }
}

/** What went wrong, and what to do about it. */
@Composable
internal fun troubleText(why: FaceTrouble): String = brandString(
    when (why) {
        FaceTrouble.Offline -> R.string.verify_trouble_offline
        FaceTrouble.Busy -> R.string.verify_trouble_busy
        FaceTrouble.TooFast -> R.string.verify_trouble_fast
        FaceTrouble.NotArrived -> R.string.verify_trouble_not_arrived
        FaceTrouble.TooHeavy -> R.string.verify_trouble_heavy
        FaceTrouble.Unreadable -> R.string.verify_trouble_unreadable
        FaceTrouble.Late -> R.string.verify_trouble_late
        FaceTrouble.CutOff -> R.string.verify_trouble_cut
    },
)

/** The badge on the yes: larger than on the first page, it is what came. */
private const val YES_BADGE = 0.42f
private const val WAVE_MS = 700

/** An answer slower than this is worth a sign that it is on its way. */
private const val SLOW_MS = 450L
private val SEEN_LINE = 52.dp
