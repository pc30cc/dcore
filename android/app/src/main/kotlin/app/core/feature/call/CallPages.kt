package app.core.feature.call

import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.feature.card.isolate
import app.core.i18n.AppLanguage
import app.core.i18n.Digits
import app.core.i18n.brandString
import app.core.ui.components.ButtonTone
import app.core.ui.components.LightAction
import app.core.ui.components.LightButton
import app.core.ui.components.PrimaryButton
import app.core.ui.components.VerifiedBadge
import app.core.ui.components.evenLines
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import kotlinx.coroutines.delay
import java.time.Instant
import kotlin.math.ceil
import kotlin.math.floor

/**
 * The person, wherever their picture does not fill the screen: ringing,
 * talking, a video call without their camera, and the end. The photo in its
 * rings, the name, one line that says what is going on, and what should be
 * known about the call right now. In the middle of the room between the
 * status bar and the buttons ([PersonPlace]), or under this phone's own
 * picture where that stands at the top ([taken] of the room is its). On a
 * short screen it scrolls rather than push the buttons away, and on a very
 * short one (a phone on its side) the photo stays out. [onFetched]: the
 * photo is there.
 */
@Composable
internal fun FacePage(state: CallScreenState, now: () -> Instant, beat: CallBeat, rings: Rings, taken: Dp, onFetched: () -> Unit, onOpenSettings: () -> Unit, modifier: Modifier = Modifier) {
    BoxWithConstraints(modifier.fillMaxSize()) {
        // A wide page has room beside the small picture.
        val top = topInsets().asPaddingValues().calculateTopPadding() + if (maxWidth < PageLayout.wide) taken else 0.dp
        val room = maxHeight - top
        val nameTop = if (room < PageLayout.tight) PageLayout.nameTopTight else PageLayout.nameTop
        val face = if (room < PageLayout.leastForFace) null else minOf(PageLayout.face, room * PageLayout.FACE_SHARE)
        PersonPlace(
            // The room is kept inside what scrolls, so nothing cuts the rings.
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = maxHeight).padding(top = top).padding(horizontal = PageLayout.gutter),
            under = {
                // First what stays and can be pressed: the notices below it come and go.
                state.degraded?.takeUnless { state.phase.isOver }?.let { Problem(it, onOpenSettings) }
                NoticeChips(state.notices())
                state.replied?.let { SentReply(it) }
            },
        ) {
            if (face != null) RingedFace(state.peer, face, rings, beat, Modifier.padding(top = PageLayout.faceTop), onFetched)
            val talked = state.talked.takeIf { state.phase.isOver && state.replied == null }
            if (talked == null) PeerName(state.peer, Modifier.padding(top = if (face != null) nameTop else 0.dp))
            CallStatus(
                state,
                now,
                style = if (talked != null) AppTheme.template.type.h2 else AppTheme.template.type.h3.copy(fontWeight = FontWeight.Medium),
                modifier = Modifier.padding(top = if (talked != null) nameTop else PageLayout.statusTop),
            )
        }
    }
}

@Composable
private fun PeerName(peer: CallPeer, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(
        modifier.fillMaxWidth().padding(horizontal = Space.sm).semantics(mergeDescendants = true) { heading() },
        horizontalArrangement = Arrangement.spacedBy(PageLayout.badgeGap, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            peerName(peer.name),
            style = t.type.display.copy(fontSize = PageLayout.NAME.sp, lineHeight = PageLayout.NAME_LINE.sp),
            color = t.colors.onPhoto,
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            autoSize = TextAutoSize.StepBased(minFontSize = PageLayout.NAME_LEAST.sp, maxFontSize = PageLayout.NAME.sp, stepSize = 1.sp),
            modifier = Modifier.weight(1f, fill = false),
        )
        if (peer.verified) VerifiedBadge(PageLayout.badge)
    }
}

@Composable
internal fun peerName(name: String): String = name.ifBlank { brandString(R.string.call_peer_fallback) }

/**
 * Over a picture that fills the screen, on smoke of its own: the name and,
 * under it, the time or what is going on, there while [shown]. What should be
 * known about the call takes the time's place and keeps the name with it for
 * as long as it holds, so the page under it never moves. [mutedElsewhere]:
 * the card with one's own picture says that the microphone is off.
 */
@Composable
internal fun VideoHeader(state: CallScreenState, now: () -> Instant, shown: Boolean, mutedElsewhere: Boolean, onOpenSettings: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(PageLayout.header / 2)
    val notice = state.notices().firstOrNull { !(mutedElsewhere && it == Notice.Muted) }
    Column(modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Chrome(shown || notice != null, Modifier.fillMaxWidth()) {
            // Clear of the round buttons in the corners.
            Box(Modifier.fillMaxWidth().padding(horizontal = PageLayout.corner), contentAlignment = Alignment.TopCenter) {
                Column(
                    Modifier
                        .heightIn(min = PageLayout.header)
                        .background(ControlLayout.smoke, shape)
                        .border(1.dp, Color.White.copy(alpha = ControlLayout.QUIET_LINE), shape)
                        .padding(horizontal = PageLayout.headerSide, vertical = PageLayout.headerTop),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Text(peerName(state.peer.name), style = t.type.label.copy(fontWeight = FontWeight.Bold), color = t.colors.onPhoto, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
                    if (notice != null) NoticeLine(notice, t.type.captionStrong) else CallStatus(state, now, t.type.captionStrong, fills = false)
                }
            }
        }
        state.degraded?.let { Problem(it, onOpenSettings) }
    }
}

/**
 * The line that says what is going on, and under it a sentence where one
 * helps. "Calling…" gives way to "Ringing…", then to the time, whose seconds
 * change in place. Each change is read out; the time is not.
 */
@Composable
internal fun CallStatus(state: CallScreenState, now: () -> Instant, style: TextStyle, modifier: Modifier = Modifier, fills: Boolean = true) {
    val t = AppTheme.template
    val width = if (fills) Modifier.fillMaxWidth() else Modifier
    val phase = state.phase
    val timer = phase is CallPhase.Live && !phase.reconnecting && !phase.peerAway
    val text = if (timer) "" else statusText(state)
    Column(modifier.then(width), horizontalAlignment = Alignment.CenterHorizontally) {
        AnimatedContent(targetState = if (timer) null else text, transitionSpec = givesWay(), contentAlignment = Alignment.Center, label = "callStatus") { shown ->
            Text(
                if (shown == null && phase is CallPhase.Live) runningTime(phase.since, now) else shown.orEmpty(),
                style = style.copy(fontFeatureSettings = "tnum"),
                color = t.colors.onPhoto,
                textAlign = TextAlign.Center,
                modifier = width
                    .testTag(CallTags.STATUS)
                    .then(if (shown == null) Modifier else Modifier.semantics { liveRegion = LiveRegionMode.Polite }),
            )
        }
        val detail = (phase as? CallPhase.Ended)?.let { kindWord(it.end, state) }
        if (detail != null) {
            Text(
                brandString(detail),
                style = t.type.body.evenLines(),
                color = t.colors.onPhoto2,
                textAlign = TextAlign.Center,
                modifier = Modifier.widthIn(max = PageLayout.detailMax).padding(top = PageLayout.detailTop, start = Space.lg, end = Space.lg).testTag(CallTags.DETAIL),
            )
        }
    }
}

/** The time since [since], in the reader's digits, moving on with each full second. */
@Composable
internal fun runningTime(since: Instant, now: () -> Instant): String {
    var current by remember { mutableStateOf(now()) }
    LaunchedEffect(since) {
        while (true) {
            current = now()
            delay(1_000 - current.toEpochMilli() % 1_000)
        }
    }
    return callTimer((current.toEpochMilli() - since.toEpochMilli()) / 1_000, rememberLanguage())
}

@Composable
private fun statusText(state: CallScreenState): String = when (val phase = state.phase) {
    CallPhase.Placing -> brandString(R.string.call_status_calling)
    CallPhase.Ringing -> when {
        !state.incoming -> brandString(R.string.call_status_ringing)
        state.video -> brandString(R.string.call_status_incoming_video)
        else -> brandString(R.string.call_status_incoming_audio)
    }
    CallPhase.Connecting -> brandString(R.string.call_status_connecting)
    is CallPhase.Live -> if (phase.reconnecting) brandString(R.string.call_status_reconnecting) else brandString(R.string.call_status_peer_away, isolate(peerName(state.peer.name)))
    is CallPhase.Ended -> when {
        state.replied != null -> brandString(R.string.call_reply_sent)
        state.talked != null -> talkedText(state.talked, peerName(state.peer.name), rememberLanguage())
        phase.end == CallEnd.NO_MICROPHONE && state.microphoneAllowed -> brandString(R.string.call_end_microphone_ready)
        else -> brandString(phase.end.title(state.kind))
    }
}

/** «تماس ۱۲ دقیقه‌ای با مهسا»: how long the two talked, in the largest unit that says it. */
@Composable
internal fun talkedText(seconds: Long, name: String, language: AppLanguage): String {
    val who = isolate(name)
    fun n(amount: Long) = Digits.localize(amount.toString(), language)
    val minutes = seconds / 60
    return when {
        seconds < 60 -> brandString(R.string.call_talked_seconds, n(seconds.coerceAtLeast(1)), who)
        minutes < 60 -> brandString(R.string.call_talked_minutes, n(minutes), who)
        minutes % 60 == 0L -> brandString(R.string.call_talked_hours, n(minutes / 60), who)
        else -> brandString(R.string.call_talked_hours_minutes, n(minutes / 60), n(minutes % 60), who)
    }
}

/** The sentence under how a call ended: what can be done about it, or that it is nobody's fault. */
@StringRes
private fun kindWord(end: CallEnd, state: CallScreenState): Int? = when {
    state.replied != null -> null
    // The line over it says how long they talked: that nobody hung up is said here.
    state.talked != null -> R.string.call_end_dropped_body.takeIf { end == CallEnd.CONNECTION_LOST || end == CallEnd.FAILED }
    else -> when (end) {
        CallEnd.NO_ANSWER -> R.string.call_end_no_answer_body
        CallEnd.DECLINED -> R.string.call_end_declined_body
        CallEnd.MISSED -> R.string.call_end_missed_body
        CallEnd.NEEDS_PLAN -> if (state.video) R.string.call_end_needs_plan_video_body else R.string.call_end_needs_plan_audio_body
        CallEnd.NO_MICROPHONE -> R.string.call_end_no_microphone_body.takeUnless { state.microphoneAllowed }
        CallEnd.FAILED -> R.string.call_end_failed_body
        else -> null
    }
}

/** The answer that was sent instead of picking up, as it will stand in the chat. */
@Composable
private fun SentReply(text: String) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.xl)
    SnugText(
        text,
        t.type.body,
        Modifier
            .padding(top = Space.lg)
            .widthIn(max = PageLayout.detailMax)
            .background(Color.White.copy(alpha = ControlLayout.QUIET), shape)
            .border(1.dp, Color.White.copy(alpha = ControlLayout.QUIET_LINE), shape)
            .padding(horizontal = Space.lg, vertical = Space.md),
        TextAlign.Center,
    )
}

/**
 * Words that stand on a ground of their own, as wide as their longest line:
 * a text of several lines otherwise takes all the room it may have, and its
 * ground would stand far around it.
 */
@Composable
private fun SnugText(text: String, style: TextStyle, modifier: Modifier = Modifier, textAlign: TextAlign? = null) {
    val laid = remember { arrayOfNulls<TextLayoutResult>(1) }
    Text(
        text,
        style = style.evenLines(),
        color = AppTheme.template.colors.onPhoto,
        textAlign = textAlign,
        onTextLayout = { laid[0] = it },
        modifier = modifier.layout { measurable, constraints ->
            val whole = measurable.measure(constraints)
            val lines = laid[0]?.takeIf { it.lineCount > 1 }
            val left = lines?.run { (0 until lineCount).minOf(::getLineLeft) } ?: 0f
            val right = lines?.run { (0 until lineCount).maxOf(::getLineRight) } ?: whole.width.toFloat()
            layout(ceil(right - left).toInt().coerceIn(constraints.minWidth, whole.width), whole.height) { whole.place(-floor(left).toInt(), 0) }
        },
    )
}

/** What should be known about a call while it is on. */
internal enum class Notice(@param:StringRes val text: Int, val icon: ImageVector) {
    OnHold(R.string.call_notice_on_hold, AppIcons.Pause),
    Weak(R.string.call_notice_weak, AppIcons.WifiOff),
    Relay(R.string.call_notice_relay, AppIcons.WifiOff),
    Muted(R.string.call_mic_off, AppIcons.MicOff),
}

/** What holds right now, the most pressing first. While another call has the sound, how this one sounds is no news. */
internal fun CallScreenState.notices(): List<Notice> = buildList {
    if (phase.isOver) return@buildList
    if (onHold) {
        add(Notice.OnHold)
        return@buildList
    }
    val live = phase as? CallPhase.Live
    if (weakNetwork && live != null && !live.reconnecting) add(Notice.Weak)
    // Once they talk, nothing stood in the way.
    if (relayWarning && (live == null || live.reconnecting)) add(Notice.Relay)
    // A microphone that did not start says so itself ([Problem]).
    if (muted && live != null && degraded == null) add(Notice.Muted)
}

@Composable
private fun NoticeLine(notice: Notice, style: TextStyle, modifier: Modifier = Modifier) = NoticeLine(brandString(notice.text), notice.icon, style, modifier)

@Composable
private fun NoticeLine(text: String, icon: ImageVector, style: TextStyle, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(modifier.testTag(CallTags.NOTICE), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
        Icon(icon, contentDescription = null, tint = t.colors.onPhoto, modifier = Modifier.size(PageLayout.noticeIcon))
        SnugText(text, style, Modifier.weight(1f, fill = false))
    }
}

/** The [notices] under the time, each on a small smoke of its own; they come and go softly, and the ones below close up. */
@Composable
private fun NoticeChips(notices: List<Notice>) {
    val reduced = LocalReducedMotion.current
    val fade = tween<Float>(if (reduced) Motion.REDUCED_MS else Motion.MEDIUM_MS)
    val room = tween<IntSize>(if (reduced) 0 else Motion.MEDIUM_MS, easing = Motion.Standard)
    Notice.entries.forEach { notice ->
        AnimatedVisibility(notice in notices, enter = fadeIn(fade) + expandVertically(room), exit = fadeOut(fade) + shrinkVertically(room), label = "notice") {
            NoticeLine(notice, AppTheme.template.type.labelSm, Modifier.noticeChip())
        }
    }
}

@Composable
private fun Modifier.noticeChip(): Modifier {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.lg)
    return padding(top = PageLayout.noticeTop)
        .background(PageLayout.smoke, shape)
        .border(1.dp, t.colors.photoChipLine, shape)
        .padding(start = Space.md, end = Space.lg, top = Space.sm, bottom = Space.sm)
}

/** What did not start with the call; what only the phone's settings can fix (a refused permission) has the way there under it. */
@Composable
private fun Problem(degraded: CallDegradation, onOpenSettings: () -> Unit) {
    NoticeLine(brandString(degraded.title), if (degraded == CallDegradation.NO_CAMERA) AppIcons.VideoOff else AppIcons.MicOff, AppTheme.template.type.labelSm, Modifier.noticeChip())
    if (degraded.opensSettings) NoticeAction(brandString(R.string.action_open_settings), CallTags.NOTICE_SETTINGS, onOpenSettings)
}

@Composable
private fun NoticeAction(text: String, tag: String, onClick: () -> Unit) {
    val t = AppTheme.template
    Box(
        Modifier.padding(top = Space.sm).heightIn(min = Space.minTouch).clip(CircleShape).clickable(role = Role.Button, onClick = onClick).testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = t.type.labelSm.copy(fontWeight = FontWeight.Bold), color = t.colors.onCallBtnOn, modifier = Modifier.background(t.colors.callBtnOnFill, CircleShape).padding(horizontal = Space.lgx, vertical = Space.sm))
    }
}

/**
 * What can be done once a call is over: one button for what most people want
 * next, at most one quiet way beside it, and report and block, quieter still.
 */
@Composable
internal fun EndedActions(state: CallScreenState, end: CallEnd, actions: CallScreenActions, modifier: Modifier = Modifier) {
    Column(modifier.widthIn(max = PageLayout.actionsMax).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        val again = !state.incoming && state.offered && (end.retryable || end == CallEnd.NO_MICROPHONE && state.microphoneAllowed)
        val back = brandString(R.string.call_end_back)
        when {
            end == CallEnd.NEEDS_PLAN -> PrimaryButton(brandString(R.string.upsell_see_plans), actions::seePlans, Modifier.testTag(CallTags.PLANS), tone = ButtonTone.Money, icon = AppIcons.Crown)
            end == CallEnd.NO_MICROPHONE && !again -> LightButton(brandString(R.string.action_open_settings), actions::openSettings, Modifier.testTag(CallTags.SETTINGS))
            // Nobody picked up: a word in the chat is kinder than ringing at once.
            end == CallEnd.NO_ANSWER -> LightButton(brandString(R.string.call_end_leave_message), actions::message, Modifier.testTag(CallTags.MESSAGE))
            again -> LightButton(brandString(R.string.call_action_retry), actions::retry, Modifier.testTag(CallTags.RETRY))
            else -> LightButton(back, actions::message, Modifier.testTag(CallTags.MESSAGE))
        }
        when {
            end == CallEnd.NO_ANSWER && again -> LightAction(brandString(R.string.call_action_retry), actions::retry, Modifier.padding(top = Space.sm).testTag(CallTags.RETRY))
            end == CallEnd.NEEDS_PLAN || end == CallEnd.NO_MICROPHONE || again -> LightAction(back, actions::message, Modifier.padding(top = Space.sm).testTag(CallTags.MESSAGE))
        }
        if (state.safety) {
            SideBySide {
                Row(Modifier.padding(top = Space.sm), horizontalArrangement = Arrangement.spacedBy(Space.sm, Alignment.CenterHorizontally)) {
                    QuietLink(brandString(R.string.profile_report, isolate(peerName(state.peer.name))), CallTags.REPORT, actions::report, Modifier.weight(1f, fill = false))
                    QuietLink(brandString(R.string.profile_block), CallTags.BLOCK, actions::block)
                }
            }
        }
    }
}

@Composable
private fun QuietLink(text: String, tag: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Box(
        modifier.heightIn(min = Space.minTouch).clip(CircleShape).clickable(role = Role.Button, onClick = onClick).testTag(tag).padding(horizontal = Space.md),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = t.type.labelSm, color = Color.White.copy(alpha = PageLayout.QUIET_WORDS), textAlign = TextAlign.Center)
    }
}

/** «با یه پیام جواب بده», over the ring's buttons: opens the short answers. */
@Composable
internal fun ReplyPill(onClick: () -> Unit, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Row(
        modifier
            .heightIn(min = Space.minTouch)
            .clip(CircleShape)
            .background(Color.White.copy(alpha = ControlLayout.QUIET), CircleShape)
            .border(1.dp, Color.White.copy(alpha = ControlLayout.QUIET_LINE), CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .testTag(CallTags.REPLY)
            .padding(horizontal = Space.lgx, vertical = Space.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.sm),
    ) {
        Icon(AppIcons.Message, contentDescription = null, tint = t.colors.onPhoto, modifier = Modifier.size(PageLayout.pillIcon))
        Text(brandString(R.string.call_action_reply), style = t.type.link, color = t.colors.onPhoto)
    }
}

/** The pages' numbers. */
internal object PageLayout {
    val face = 168.dp

    /** At most this much of the room above the buttons is the photo's, and under this much room there is none. */
    const val FACE_SHARE = 0.46f
    val leastForFace = 220.dp

    /** From this width on the small picture in a corner leaves the middle free. */
    val wide = 460.dp
    val gutter = 20.dp

    /** The name keeps clear of the rings, less so where there is little room. */
    val faceTop = 12.dp
    val nameTop = 34.dp
    val nameTopTight = 18.dp
    val tight = 300.dp
    const val NAME = 32
    const val NAME_LINE = 46
    const val NAME_LEAST = 20
    val badge = 26.dp
    val badgeGap = 8.dp
    val statusTop = 2.dp
    val detailTop = 6.dp
    val detailMax = 340.dp
    val noticeTop = 12.dp
    val noticeIcon = 16.dp
    val smoke = Color(0x66100E16)

    /** The name and the time over a picture: as high as the round buttons beside them, and how far they keep from those. */
    val header = 48.dp
    val headerSide = 20.dp
    val headerTop = 4.dp
    val corner = 62.dp

    val actionsMax = 420.dp
    const val QUIET_WORDS = 0.78f
    val pillIcon = 20.dp
}
