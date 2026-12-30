package app.core.feature.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.hints.TheirQuestion
import app.core.feature.poem.SharedCoupletCard
import app.core.i18n.brandPlural
import app.core.i18n.brandString
import app.core.media.VoicePlayback
import app.core.model.Catalog
import app.core.model.ConversationSource
import app.core.ui.components.BubbleSide
import app.core.ui.components.TextAction
import app.core.ui.components.UnreadCount
import app.core.ui.components.badgeCount
import app.core.ui.components.bubbleShape
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.insetShadow
import app.core.ui.theme.outerShadow
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import kotlin.math.PI
import kotlin.math.sin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The transcript: newest at the bottom, older pages as the person scrolls
 * up, under the bar and the composer whose [room] its ends keep free.
 */
@Composable
internal fun Transcript(
    state: ChatUiState,
    actions: ChatActions,
    catalog: Catalog,
    menu: MessageMenuState,
    room: ThreadRoom,
    waves: VoiceWaves,
    onSheet: (ChatSheet) -> Unit,
    onLink: (String) -> Unit,
    playback: VoicePlayback? = null,
    pace: Float? = null,
    now: Instant = rememberMinuteNow(),
    /** «جواب بده» under the other's question: to the composer. */
    onAnswer: () -> Unit = {},
) {
    val list = rememberLazyListState()
    val clock = rememberChatClock()
    val ink = threadInk()
    val items = state.items
    // Moves with the minute clock: a thread left open past midnight calls the new day "Today".
    val today = rememberToday(now)
    val rows = items.count { it is ChatItem.Bubble || it is ChatItem.Call }
    // Nobody wrote yet: the start of the thread has the page, and the lines begin with the first message.
    val intro = items.lastOrNull() as? ChatItem.Intro
    val starts = rows == 0 && intro != null && state.first == null
    val latest by rememberUpdatedState(state)
    val latestPace = rememberUpdatedState(pace)
    val atNewest by remember { derivedStateOf { list.firstVisibleItemIndex <= 1 } }
    val arrivals = remember { Arrivals() }
    arrivals.take(items)
    StayAtNewest(list, state)
    val left = remember { ShownNewest() }
    OpensAtUnread(list, items, lead = if (state.typing) 1 else 0) { left.key = it }
    LaunchedEffect(list, rows) {
        snapshotFlow { list.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0 }
            .collect { last -> if (rows > 0 && last >= list.layoutInfo.totalItemsCount - TOP_MARGIN) actions.nearTop(rows) }
    }

    // Only the newest of the account's own offers read receipts ([Ends]).
    val newestOwn = items.firstOrNull { it is ChatItem.Bubble && it.message.mine && it.unsent == null }?.key
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val bubbleMax = (maxWidth * BUBBLE_SHARE).coerceAtMost(TranscriptLayout.widest)
        val lines = remember(clock, actions, menu, ink, waves, bubbleMax, state.readReceiptsLocked, onSheet, onLink) {
            ThreadLines(
                list, clock, actions, menu, ink, waves, latestPace, bubbleMax,
                readsLocked = state.readReceiptsLocked,
                canReact = { canReact(it, latest) },
                hasMenu = { canReact(it, latest) || messageActs(it, latest).isNotEmpty() },
                onSheet = onSheet,
                onLink = onLink,
            )
        }
        val day = rememberDayAtTop(list, room, clock, items, lead = if (state.typing) 1 else 0)
        LazyColumn(
            state = list,
            reverseLayout = true,
            modifier = Modifier.fillMaxSize(),
            contentPadding = remember(room) { room.lines(TranscriptLayout.edge) },
        ) {
            if (state.typing) item(key = "typing") { TypingBubble(peerName(state), ink, Modifier.threadLine(this)) }
            items(if (starts) emptyList() else items, key = { it.key }, contentType = { it::class }) { item ->
                when (item) {
                    is ChatItem.Bubble -> {
                        val fresh = remember(item.key) { arrivals.consume(item.key) }
                        BubbleRow(item, lines, playback?.takeIf { it.key == item.key }, newestOwn = item.key == newestOwn, fresh = fresh, modifier = Modifier.threadLine(this))
                    }
                    is ChatItem.Call -> {
                        val fresh = remember(item.key) { arrivals.consume(item.key) }
                        CallMessage(item, state.me, lines, fresh, callsBack(item, state), Modifier.threadLine(this))
                    }
                    is ChatItem.Day -> DayCapsule(dayHeader(clock, item.date, today), ink, Modifier.threadLine(this).graphicsLayer { alpha = day.seen(item.key) })
                    is ChatItem.NewFrom -> UnreadLine(item.count, clock, ink, Modifier.threadLine(this))
                    is ChatItem.Intro -> Column(Modifier.threadLine(this).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                        DayCapsule(introWords(item, clock, now), ink)
                        // What the other asked stays over what was answered.
                        val asked = state.begins.question
                        if (asked != null) TheirQuestion(state.conversation?.peer?.name.orEmpty(), asked, Modifier.padding(bottom = Space.md).widthIn(max = StartLayout.widest))
                        // The two of them have one couplet, from the match to the end.
                        SharedCoupletCard(state.couplet, Modifier.padding(start = Space.lg, end = Space.lg, bottom = Space.md).widthIn(max = if (asked == null) Dp.Unspecified else smallCouplet()))
                    }
                }
            }
            if (state.first != null && !state.loading) item(key = "first") { FirstStart(state, actions::openProfile, Modifier.threadLine(this)) }
            if (state.olderLoading) {
                item(key = "older-loading") {
                    val t = AppTheme.template
                    Box(Modifier.fillMaxWidth().padding(Space.lg), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = t.colors.text3, strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
                    }
                }
            } else if (state.olderFailed) {
                item(key = "older-failed") {
                    val t = AppTheme.template
                    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(brandString(R.string.chat_older_failed), style = t.type.caption, color = t.colors.text3)
                        TextAction(brandString(R.string.action_try_again), actions::retryOlder)
                    }
                }
            }
        }
        StartFades(starts) { if (intro != null) ThreadStart(intro, state, catalog, room, actions::openProfile, now, onAnswer) }
        FloatingDay(day, today, clock, ink)
        ToNewest(!atNewest, unseen(left, items, atNewest), list, room, clock)
    }
}

/** A bubble takes at most this share of the thread's width, and never more than [TranscriptLayout.widest]. */
private const val BUBBLE_SHARE = 0.8f

private const val TOP_MARGIN = 4

/** The lines glide to their new places when one is added or goes; nothing fades in ([comesIn] is the new line's own way). */
@Composable
private fun Modifier.threadLine(line: LazyItemScope): Modifier =
    if (LocalReducedMotion.current) this else with(line) { animateItem(fadeInSpec = null, placementSpec = GLIDE, fadeOutSpec = tween(Motion.SHORT_MS)) }

private val GLIDE = spring(dampingRatio = 0.86f, stiffness = 480f, visibilityThreshold = IntOffset(1, 1))

/**
 * Which lines came while the thread was on the screen. What was there when it
 * opened, older pages and a whole batch at once are simply there; a new line
 * moves in, once.
 */
private class Arrivals {
    private val known = HashSet<String>()
    private val fresh = HashSet<String>()

    fun take(items: List<ChatItem>) {
        val first = known.isEmpty()
        var newer = !first
        val came = ArrayList<String>()
        for (item in items) {
            if (!known.add(item.key)) newer = false else if (newer) came += item.key
        }
        if (came.size <= AT_ONCE) fresh += came
    }

    fun consume(key: String): Boolean = fresh.remove(key)

    private companion object {
        const val AT_ONCE = 4
    }
}

/** The newest line the transcript last showed, read when the next one arrives (not drawn). */
private class ShownNewest {
    var key: Any? = null
    var typing = false
}

/**
 * Keeps the newest line in view when one arrives (or they start typing) and
 * the reader was there already (the line that was newest is still on
 * screen), or wrote it. The first line of a new day brings its day with it,
 * so the old newest line is then two rows up, not one. Asked for before the
 * list is measured with the new line, so it is there in the same frame and
 * the others glide up for it.
 */
@Composable
private fun StayAtNewest(list: LazyListState, state: ChatUiState) {
    val shown = remember { ShownNewest() }
    val newest = state.items.firstOrNull()
    SideEffect {
        val near = list.firstVisibleItemIndex <= 1
        if (newest?.key != shown.key) {
            val previous = shown.key
            shown.key = newest?.key
            val mine = (newest as? ChatItem.Bubble)?.message?.mine == true
            val there = near || list.layoutInfo.visibleItemsInfo.any { it.key == previous }
            if (previous != null && (mine || there && !list.isScrollInProgress)) list.requestScrollToItem(0)
        }
        if (state.typing != shown.typing) {
            shown.typing = state.typing
            if (state.typing && near && !list.isScrollInProgress) list.requestScrollToItem(0)
        }
    }
}

/** How many of theirs came since the reader [left] the newest line, or waited there before they saw it; none while they are at it. */
@Composable
private fun unseen(left: ShownNewest, items: List<ChatItem>, atNewest: Boolean): Int {
    val newest = items.firstOrNull()?.key
    if (atNewest || left.key == null) {
        SideEffect { left.key = newest }
        return 0
    }
    return items.takeWhile { it.key != left.key }.count { it is ChatItem.Call || it is ChatItem.Bubble && !it.message.mine }
}

/** The way down to the newest line, with how many wait there. */
@Composable
private fun BoxScope.ToNewest(shown: Boolean, waiting: Int, list: LazyListState, room: ThreadRoom, clock: ChatClockText) {
    val t = AppTheme.template
    val scope = rememberCoroutineScope()
    val label = brandString(R.string.chat_jump_newest)
    AnimatedVisibility(
        shown,
        Modifier.align(Alignment.BottomEnd).offset { IntOffset(0, -room.bottom.roundToPx()) }.padding(end = TranscriptLayout.jumpInset, bottom = TranscriptLayout.jumpInset),
        enter = fadeIn(tween(Motion.SHORT_MS)) + scaleIn(Motion.badgePop(), initialScale = 0.6f),
        exit = fadeOut(tween(Motion.INSTANT_MS)) + scaleOut(tween(Motion.SHORT_MS), targetScale = 0.6f),
    ) {
        Box(
            Modifier.size(Space.minTouch).clip(CircleShape).clickable(role = Role.Button) { scope.launch { list.animateScrollToItem(0) } }.semantics { contentDescription = label },
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier
                    .size(TranscriptLayout.jump)
                    .outerShadow(CircleShape, t.shadows.raisedShadow)
                    .background(if (t.dark) t.colors.surface2 else t.colors.surface1, CircleShape)
                    .insetShadow(CircleShape, t.shadows.cardShadow),
                contentAlignment = Alignment.Center,
            ) { Icon(AppIcons.ChevronDown, contentDescription = null, tint = t.colors.text, modifier = Modifier.size(TranscriptLayout.jumpIcon)) }
        }
        if (waiting > 0) UnreadCount(badgeCount(waiting, 99) { clock.digits(it.toString()) }, Modifier.align(Alignment.TopCenter).offset(y = -TranscriptLayout.jumpCount))
    }
}

/** A day of the thread, or how it began: a small capsule between the lines. */
@Composable
internal fun DayCapsule(text: String, ink: ThreadInk, modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().padding(top = DayLayout.top, bottom = DayLayout.bottom), contentAlignment = Alignment.Center) {
        DayWords(text, ink, Modifier.semantics { heading() })
    }
}

@Composable
private fun DayWords(text: String, ink: ThreadInk, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    Text(
        text,
        style = t.type.caption,
        color = t.colors.text2,
        textAlign = TextAlign.Center,
        modifier = modifier
            .outerShadow(CircleShape, t.shadows.segShadow)
            .background(ink.capsule, CircleShape)
            .padding(horizontal = DayLayout.side, vertical = DayLayout.pad),
    )
}

/**
 * The day of the lines at the top of the page, once its own capsule went up
 * under the bar: it floats there while the thread is scrolled, is pushed out
 * by the next day's, and goes when the reader stops. The day's own line hides
 * under it, so there is one capsule and not two.
 */
@Stable
private class DayAtTop(private val list: LazyListState, val rest: () -> Int, private val padTop: Int, private val room: Int, private val dateAt: (Int) -> LocalDate?) {
    var shown by mutableStateOf<State<Float>?>(null)

    private fun top(offset: Int, size: Int): Int = list.layoutInfo.viewportEndOffset - offset - size

    /** The day whose capsule rests at the top now; null while its own line is still further down. */
    val date: LocalDate? get() {
        val line = rest()
        val at = list.layoutInfo.visibleItemsInfo.lastOrNull { top(it.offset, 0) > line } ?: return null
        val own = at.key.toString().startsWith(DAY_KEY)
        // Its own line, not at the rest yet: what is above it is the day before.
        return dateAt(if (own && top(at.offset, at.size) + padTop > line) at.index + 1 else at.index)
    }

    /** How far the next day's line has pushed the capsule up. */
    val pushed: Int get() {
        val line = rest()
        val next = list.layoutInfo.visibleItemsInfo
            .filter { it.key.toString().startsWith(DAY_KEY) }
            .map { top(it.offset, it.size) + padTop - line }
            .filter { it > 0 }
            .minOrNull() ?: return 0
        return (room - next).coerceAtLeast(0)
    }

    /** How much of a day's own line is seen: nothing while the floating one stands for it. */
    fun seen(key: String): Float {
        val floats = shown?.value ?: 0f
        if (floats <= 0f) return 1f
        val here = list.layoutInfo.visibleItemsInfo.firstOrNull { it.key == key } ?: return 1f
        return if (top(here.offset, here.size) + padTop <= rest()) 1f - floats else 1f
    }

    companion object {
        const val DAY_KEY = "day:"
    }
}

@Composable
private fun rememberDayAtTop(list: LazyListState, room: ThreadRoom, clock: ChatClockText, items: List<ChatItem>, lead: Int): DayAtTop {
    val density = LocalDensity.current
    val latest by rememberUpdatedState(items)
    val before by rememberUpdatedState(lead)
    val day = remember(list, density, clock) {
        with(density) {
            DayAtTop(
                list,
                rest = { (room.top + DayLayout.rest).roundToPx() },
                padTop = DayLayout.top.roundToPx(),
                room = DayLayout.room.roundToPx(),
            ) { index ->
                when (val item = latest.getOrNull(index - before)) {
                    is ChatItem.Bubble -> clock.date(item.message.at)
                    is ChatItem.Call -> clock.date(item.message.at)
                    is ChatItem.Day -> item.date
                    is ChatItem.NewFrom -> item.date
                    else -> null
                }
            }
        }
    }
    var moving by remember { mutableStateOf(false) }
    LaunchedEffect(list.isScrollInProgress) {
        if (!list.isScrollInProgress) delay(DayLayout.STAYS_MS)
        moving = list.isScrollInProgress
    }
    val shown = animateFloatAsState(if (moving) 1f else 0f, tween(if (moving) Motion.SHORT_MS else Motion.MEDIUM_MS), label = "day")
    SideEffect { day.shown = shown }
    return day
}

@Composable
private fun BoxScope.FloatingDay(day: DayAtTop, today: LocalDate, clock: ChatClockText, ink: ThreadInk) {
    val seen by remember(day) { derivedStateOf { (day.shown?.value ?: 0f) > 0f } }
    if (!seen) return
    val date by remember(day) { derivedStateOf { day.date } }
    DayWords(
        dayHeader(clock, date ?: return, today),
        ink,
        Modifier
            .align(Alignment.TopCenter)
            .offset { IntOffset(0, day.rest() - day.pushed) }
            .graphicsLayer { alpha = day.shown?.value ?: 0f }
            // The day's own line says it to TalkBack.
            .clearAndSetSemantics { },
    )
}

/** The start of a thread goes as the first message takes its place. */
@Composable
private fun StartFades(shown: Boolean, start: @Composable () -> Unit) {
    AnimatedVisibility(shown, enter = fadeIn(tween(Motion.MEDIUM_MS)), exit = fadeOut(tween(Motion.SHORT_MS))) { start() }
}

/** How a thread began, in words: «۳ روز پیش مچ شدین», «امروز مچ شدین», or that it was a message request or a wave. */
@Composable
internal fun introWords(item: ChatItem.Intro, clock: ChatClockText, now: Instant): String = when (item.conversation.source) {
    ConversationSource.Request -> brandString(R.string.chat_intro_request)
    ConversationSource.Social -> brandString(R.string.chat_intro_social)
    else -> matchedAgo(clock, item.conversation.createdAt, now)
}

/** «امروز مچ شدین», «دیروز مچ شدین», «۳ روز پیش مچ شدین», by calendar days in the reader's zone. */
@Composable
internal fun matchedAgo(clock: ChatClockText, at: Instant, now: Instant): String {
    val days = Duration.between(clock.date(at).atStartOfDay(), clock.date(now).atStartOfDay()).toDays().coerceAtLeast(0)
    return when (days) {
        0L -> brandString(R.string.chat_matched_today)
        1L -> brandString(R.string.chat_matched_yesterday)
        else -> brandPlural(R.plurals.chat_matched_days, days.toInt(), clock.digits(days.toString()))
    }
}

/** Calls them again with the same kind, while both still allow calls; null otherwise. */
@Composable
private fun callsBack(item: ChatItem.Call, state: ChatUiState): (() -> Unit)? {
    val call = item.message.call ?: return null
    val conversation = state.conversation ?: return null
    val callBack = LocalChatCallBack.current(call.kind) ?: return null
    return if (conversation.callsAllowed.both && !state.ended) ({ callBack(conversation) }) else null
}

/** They are typing: a small bubble that grows from its tail, its three dots hopping one after the other. */
@Composable
private fun TypingBubble(name: String, ink: ThreadInk, modifier: Modifier) {
    val t = AppTheme.template
    val reduced = LocalReducedMotion.current
    val description = brandString(R.string.chat_typing_a11y, name)
    val shape = bubbleShape(mine = false, tail = true, round = t.radii.lg, tailRadius = t.radii.bubbleTail)
    val grow = remember { Animatable(if (reduced) 1f else TYPING_FROM) }
    LaunchedEffect(grow) { grow.animateTo(1f, Motion.snapBack()) }
    // The other side's: against the left edge in every layout direction.
    Row(modifier.fillMaxWidth().padding(top = BubbleLayout.gap), horizontalArrangement = BubbleSide.row(mine = false)) {
        Row(
            Modifier
                .graphicsLayer {
                    scaleX = grow.value
                    scaleY = grow.value
                    transformOrigin = TransformOrigin(0f, 1f)
                }
                .bubbleShade(ink, mine = false, tail = true)
                .clip(shape)
                .background(ink.theirs)
                .padding(horizontal = TranscriptLayout.typingPadH, vertical = TranscriptLayout.typingPadV)
                .clearAndSetSemantics {
                    contentDescription = description
                    liveRegion = LiveRegionMode.Polite
                },
            horizontalArrangement = Arrangement.spacedBy(TranscriptLayout.typingGap),
        ) {
            val transition = rememberInfiniteTransition(label = "typing")
            val phase = if (reduced) {
                null
            } else {
                transition.animateFloat(
                    initialValue = 0f,
                    targetValue = TYPING_REST.size.toFloat(),
                    animationSpec = infiniteRepeatable(tween(durationMillis = TYPING_STEP_MS * TYPING_REST.size, easing = LinearEasing), RepeatMode.Restart),
                    label = "dots",
                )
            }
            repeat(TYPING_REST.size) { i ->
                Box(
                    Modifier
                        .size(TranscriptLayout.typingDot)
                        .graphicsLayer {
                            val at = phase?.value ?: 0f
                            alpha = typingAlpha(i, at)
                            translationY = -TranscriptLayout.typingHop.toPx() * typingHop(i, at)
                        }
                        .background(t.colors.text3, CircleShape),
                )
            }
        }
    }
}

private val TYPING_REST = listOf(1f, 0.7f, 0.45f)
private const val TYPING_STEP_MS = 360
private const val TYPING_FROM = 0.6f

/** Dot [i]'s alpha at [phase] (0 until 3): the resting fade shifted along by the phase, blended between steps. */
internal fun typingAlpha(i: Int, phase: Float): Float {
    val n = TYPING_REST.size
    val at = ((i - phase) % n + n) % n
    val from = at.toInt() % n
    val to = (from + 1) % n
    val f = at - at.toInt()
    return TYPING_REST[from] + (TYPING_REST[to] - TYPING_REST[from]) * f
}

/** How high dot [i] is at [phase], 0 to 1: up and down once while it is the darkest. */
internal fun typingHop(i: Int, phase: Float): Float {
    val n = TYPING_REST.size
    val at = ((phase - i) % n + n) % n
    return if (at < 1f) sin(at * PI).toFloat() else 0f
}

/** The thread before its first read: bubbles of both sides in a breath of their own tones, and one light that passes over all of them. */
@Composable
internal fun TranscriptSkeleton(room: ThreadRoom) {
    val t = AppTheme.template
    val loading = brandString(R.string.chat_loading_messages)
    val ink = threadInk()
    val own = t.colors.primary.copy(alpha = if (t.dark) 0.2f else 0.14f).compositeOver(ink.ground)
    val light = if (t.dark) Color.White.copy(alpha = 0.06f) else t.colors.primary.copy(alpha = 0.08f)
    // From right to left, as over every shape that waits (Modifier.skeleton); still with reduced motion.
    val way = if (LocalReducedMotion.current) {
        null
    } else {
        rememberInfiniteTransition(label = "waiting").animateFloat(1f + LIGHT, -LIGHT, infiniteRepeatable(tween(Motion.SKELETON_MS, easing = LinearEasing), RepeatMode.Restart), label = "light")
    }
    Column(
        Modifier.fillMaxSize().padding(remember(room) { room.lines(Space.md) }).semantics { contentDescription = loading },
        verticalArrangement = Arrangement.spacedBy(BubbleLayout.gap, Alignment.Bottom),
    ) {
        for ((width, mine) in SKELETON) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = BubbleSide.row(mine)) {
                Box(
                    Modifier
                        .fillMaxWidth(width)
                        .height(TranscriptLayout.skeletonBubble)
                        .clip(bubbleShape(mine, tail = true, t.radii.lg, t.radii.bubbleTail))
                        .drawBehind {
                            drawRect(if (mine) own else ink.theirs)
                            val at = way?.value ?: return@drawBehind
                            // The light is the page's, not each bubble's: they are parts of one picture.
                            val page = size.width / width
                            val x = page * at - if (mine) page - size.width else 0f
                            drawRect(Brush.linearGradient(listOf(light.copy(alpha = 0f), light, light.copy(alpha = 0f)), Offset(x - page * LIGHT, 0f), Offset(x + page * LIGHT, 0f)))
                        },
                )
            }
        }
    }
}

private val SKELETON = listOf(0.55f to false, 0.4f to true, 0.7f to false, 0.35f to true, 0.6f to true)

/** Half the width of the light that passes over them, as a share of the page's. */
private const val LIGHT = 0.3f

/** The capsules between the lines. */
internal object DayLayout {
    val top = 14.dp
    val bottom = 6.dp
    val side = 12.dp
    val pad = 3.dp

    /** Where the floating day rests under the bar, and what it keeps free under itself. */
    val rest = 8.dp
    val room = 32.dp
    const val STAYS_MS = 900L
}

private object TranscriptLayout {
    /** Between the lines and the bar or the composer. */
    val edge = 10.dp

    /** The widest bubble, on a wide screen; elsewhere it is [BUBBLE_SHARE] of the thread. */
    val widest = 340.dp

    val typingPadH = 15.dp
    val typingPadV = 15.dp
    val typingGap = 4.dp
    val typingDot = 7.dp
    val typingHop = 3.dp

    val jump = 40.dp
    val jumpIcon = 22.dp
    val jumpInset = 8.dp
    val jumpCount = 5.dp
    val skeletonBubble = 42.dp
}
