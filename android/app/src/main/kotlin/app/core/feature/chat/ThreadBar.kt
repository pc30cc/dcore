package app.core.feature.chat

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.media.PhotoUse
import app.core.ui.components.AppIconButton
import app.core.ui.components.AppMenu
import app.core.ui.components.AppMenuItem
import app.core.ui.components.Avatar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.VerifiedBadge
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space

/**
 * How much of a thread's page its bar and its composer cover, for the lines
 * that scroll under them. [ThreadFrame] writes it as it measures the two,
 * right before the page reads it: nothing is composed again when the
 * keyboard moves or the draft grows a line.
 */
@Stable
internal class ThreadRoom {
    var top by mutableStateOf(0.dp)
    var bottom by mutableStateOf(0.dp)

    /** The transcript's padding: its lines clear the bars and keep the page's own margins at the sides. */
    fun lines(edge: Dp): PaddingValues = object : PaddingValues {
        override fun calculateLeftPadding(layoutDirection: LayoutDirection) = Space.gutter
        override fun calculateRightPadding(layoutDirection: LayoutDirection) = Space.gutter
        override fun calculateTopPadding() = top + edge
        override fun calculateBottomPadding() = bottom + edge
    }
}

/** A thread's three parts: the [page] takes all of the screen, the [bar] and the [foot] (the composer) lie over its ends. */
@Composable
internal fun ThreadFrame(room: ThreadRoom, bar: @Composable () -> Unit, foot: @Composable () -> Unit, modifier: Modifier = Modifier, page: @Composable () -> Unit) {
    Layout(listOf(page, bar, foot), modifier) { (pages, bars, feet), constraints ->
        val loose = constraints.copy(minHeight = 0)
        val top = bars.map { it.measure(loose) }
        val bottom = feet.map { it.measure(loose) }
        val bottomHeight = bottom.maxOfOrNull { it.height } ?: 0
        room.top = (top.maxOfOrNull { it.height } ?: 0).toDp()
        room.bottom = bottomHeight.toDp()
        val body = pages.map { it.measure(constraints) }
        layout(constraints.maxWidth, constraints.maxHeight) {
            body.forEach { it.place(0, 0) }
            top.forEach { it.place(0, 0) }
            bottom.forEach { it.place(0, constraints.maxHeight - it.height) }
        }
    }
}

/**
 * The thread's bar, of glass over the messages: back; who it is (the face
 * with the dot while they are here, the name with its badge, and under it
 * what they are doing or when they were last here), which opens the profile;
 * then the call buttons and the rest of what can be done. Its buttons go to
 * the very edges, whose room is the name's: a small phone has little.
 */
@Composable
internal fun ThreadBar(state: ChatUiState, actions: ChatActions, glass: GlassBackdrop, onSheet: (ChatSheet) -> Unit) {
    val conversation = state.conversation
    Box {
        GlassBox(RectangleShape, barGlass(), Modifier.matchParentSize().barEdge(), backdrop = glass, allowed = LocalBlur.current) {}
        Row(
            Modifier
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.statusBars.union(WindowInsets(top = BarLayout.statusLeast)))
                .heightIn(min = BarLayout.height),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AppIconButton(AppIcons.Back, brandString(R.string.action_back), actions::back)
            if (conversation != null) Who(state, actions::openProfile) else Box(Modifier.weight(1f))
            // An ended conversation keeps report and block only: its messages are still the report's evidence.
            if (conversation != null && !state.gone) {
                if (!state.ended && state.first == null) LocalChatHeaderActions.current.invoke(this, conversation)
                ThreadMenu(state, actions, onSheet)
            }
        }
    }
}

/** What can be done with the conversation, behind «…». */
@Composable
private fun ThreadMenu(state: ChatUiState, actions: ChatActions, onSheet: (ChatSheet) -> Unit) {
    val conversation = state.conversation ?: return
    val live = !state.ended
    val first = state.first
    var open by remember { mutableStateOf(false) }
    fun chosen(act: () -> Unit) {
        open = false
        act()
    }
    Box {
        AppIconButton(AppIcons.More, brandString(R.string.action_more), { open = true })
        AppMenu(expanded = open, onDismissRequest = { open = false }) {
            if (live) AppMenuItem(brandString(R.string.chat_view_profile)) { chosen(actions::openProfile) }
            if (live && first == null) {
                AppMenuItem(brandString(if (conversation.muted) R.string.chat_unmute else R.string.chat_mute)) { chosen { actions.setMuted(!conversation.muted) } }
                AppMenuItem(brandString(R.string.chat_date_safety)) { chosen { onSheet(ChatSheet.DateSafety) } }
            }
            if (first != null && !first.theirs) AppMenuItem(brandString(R.string.first_withdraw)) { chosen(actions::withdrawFirst) }
            AppMenuItem(brandString(R.string.chat_report)) { chosen { onSheet(ChatSheet.Report(null)) } }
            AppMenuItem(brandString(R.string.chat_block), danger = true) { chosen { onSheet(ChatSheet.Block) } }
            if (live && first == null) AppMenuItem(brandString(R.string.chat_unmatch), danger = true) { chosen { onSheet(ChatSheet.Unmatch) } }
        }
    }
}

@Composable
private fun RowScope.Who(state: ChatUiState, onOpen: () -> Unit) {
    val t = AppTheme.template
    val peer = state.conversation?.peer ?: return
    val here = !state.ended && (state.presence?.online ?: peer.online)
    Row(
        Modifier
            .weight(1f)
            .clip(RoundedCornerShape(t.radii.md))
            .clickable(onClickLabel = brandString(R.string.chat_view_profile), onClick = onOpen)
            .padding(top = BarLayout.whoPad, bottom = BarLayout.whoPad, start = BarLayout.whoStart, end = Space.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(BarLayout.whoGap),
    ) {
        // The dot says what the line beside it says in words.
        Box(Modifier.clearAndSetSemantics { }, contentAlignment = Alignment.Center) {
            Avatar(BarLayout.avatar, online = here, photo = peer.photo?.let { { PhotoImage(it, null, Modifier.fillMaxSize(), alignment = AvatarFocus, use = PhotoUse.Face) } })
            if (state.profileLoading) CircularProgressIndicator(Modifier.size(BarLayout.avatar + BarLayout.wait * 2), color = t.colors.primary, strokeWidth = BarLayout.wait)
        }
        Column(Modifier.weight(1f, fill = false)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(BarLayout.nameGap)) {
                Text(
                    peer.name,
                    style = t.type.label,
                    color = t.colors.text,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false).semantics { heading() },
                )
                if (peer.verified) VerifiedBadge(BarLayout.badge)
            }
            if (!state.ended) UnderTheName(threadStatus(state))
        }
    }
}

/** The line under the name: [ways] to say it, the fullest first; [live]: they are here now. */
private class ThreadStatus(val ways: List<String>, val live: Boolean) {
    constructor(text: String, live: Boolean) : this(listOf(text), live)
}

/**
 * What the line under the name says: the connection while it is not there
 * (what follows would not be true), then «داره می‌نویسه…», «آنلاین» or
 * «آخرین بازدید …»; null while they hide it or it is not known.
 */
@Composable
private fun threadStatus(state: ChatUiState): ThreadStatus? {
    connectionWords(state.connection, state.offline && !state.loadFailed)?.let { return ThreadStatus(it, live = false) }
    val clock = rememberChatClock()
    val now = rememberMinuteNow()
    val presence = state.presence
    val seen = presence?.lastSeenAt
    return when {
        state.typing -> ThreadStatus(listOf(brandString(R.string.chat_typing), brandString(R.string.chat_typing_least)), live = true)
        presence?.online ?: (state.conversation?.peer?.online == true) -> ThreadStatus(brandString(R.string.chat_online), live = true)
        seen != null -> ThreadStatus(lastSeenWays(clock, seen, rememberToday(now)), live = false)
        else -> null
    }
}

/** One line takes the place of the other without the name moving twice. */
@Composable
private fun UnderTheName(status: ThreadStatus?) {
    val t = AppTheme.template
    val reduced = LocalReducedMotion.current
    val ms = if (reduced) Motion.REDUCED_MS else Motion.SHORT_MS
    AnimatedContent(
        targetState = status,
        contentKey = { it?.ways },
        transitionSpec = {
            val step = if (reduced) 0f else 0.5f
            (fadeIn(tween(ms)) + slideInVertically(tween(ms)) { (it * step).toInt() }) togetherWith
                (fadeOut(tween(ms)) + slideOutVertically(tween(ms)) { (-it * step).toInt() }) using SizeTransform(clip = false)
        },
        label = "status",
        modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    ) { shown ->
        if (shown != null) {
            val ink = if (shown.live) t.colors.onlineText else t.colors.text2
            val only = shown.ways.singleOrNull()
            if (only != null) Text(only, style = t.type.caption, color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis) else FittingLine(shown.ways, t.type.caption, ink)
        }
    }
}

/** The first of [ways] to say something that fits on the line; the last is cut where even that does not. TalkBack always says the first. */
@Composable
private fun FittingLine(ways: List<String>, style: TextStyle, color: Color) {
    Layout(
        content = { ways.forEach { Text(it, style = style, color = color, maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis) } },
        modifier = Modifier.clearAndSetSemantics { text = AnnotatedString(ways.first()) },
    ) { lines, constraints ->
        val line = lines.firstOrNull { it.maxIntrinsicWidth(constraints.maxHeight) <= constraints.maxWidth } ?: lines.last()
        val drawn = line.measure(constraints.copy(minWidth = 0, minHeight = 0))
        layout(drawn.width, drawn.height) { drawn.place(0, 0) }
    }
}

private object BarLayout {
    /** The room the status bar has at the least, and the bar's own height under it (more with large text). */
    val statusLeast = 32.dp
    val height = 56.dp

    val avatar = 40.dp
    val whoStart = 2.dp
    val whoGap = 9.dp
    val whoPad = 4.dp
    val nameGap = 5.dp
    val badge = 16.dp

    /** The ring around the face while the profile it opens is on its way. */
    val wait = 2.dp
}
