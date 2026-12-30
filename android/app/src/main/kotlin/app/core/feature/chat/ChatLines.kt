package app.core.feature.chat

import androidx.compose.animation.core.spring
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.cache.ChatMapping
import app.core.feature.card.isolate
import app.core.feature.card.rememberNumbers
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.media.PhotoUse
import app.core.model.CallKind
import app.core.model.Conversation
import app.core.model.Message
import app.core.model.MessageKind
import app.core.model.OwnProfile
import app.core.model.Photo
import app.core.sync.FirstTalk
import app.core.ui.components.Avatar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.CountBadge
import app.core.ui.components.RowTicks
import app.core.ui.components.UnreadCount
import app.core.ui.components.VerifiedBadge
import app.core.ui.components.badgeCount
import app.core.ui.components.badgeShown
import app.core.ui.components.skeleton
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import java.time.LocalDate

/** A conversation as its line in the list. */
@Composable
internal fun ConversationLine(
    conversation: Conversation,
    me: String?,
    own: OwnProfile?,
    typing: Boolean,
    draft: String?,
    clock: ChatClockText,
    today: LocalDate,
    onClick: () -> Unit,
    onMenu: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val number = rememberNumbers()
    val last = conversation.lastMessage
    val unread = conversation.unread
    val liked = likedKindOf(last, me, own)
    // Half a message of the account's own waits to be finished: that is what the chat stands at, until they write something new.
    val half = draft?.takeIf { !typing && unread == 0 }?.let { isolate(it.trim().lineSequence().first()) }
    val lead = half?.let { brandString(R.string.chats_draft) }
    val preview = if (typing) brandString(R.string.chat_typing) else half ?: previewText(last, me, liked = liked, named = false) ?: brandString(R.string.chats_new_match)
    // What TalkBack reads: a call's length in words ("12 minutes, 34 seconds"), not the short units shown.
    val spoken = when {
        typing -> preview
        half != null -> "$lead $half"
        else -> previewText(last, me, spoken = true, liked = liked) ?: preview
    }
    val time = chatTime(clock, last?.at ?: conversation.createdAt, today)
    val myTurn = !typing && isMyTurn(conversation)
    val said = buildList {
        add(conversation.peer.name)
        if (badgeShown(conversation.peer.verified)) add(brandString(R.string.deck_verified))
        if (conversation.peer.online) add(brandString(R.string.chat_online))
        if (unread > 0) add(brandString(R.string.chat_unread_count, number(unread)))
        if (spoken.isNotEmpty()) add(spoken)
        if (time.isNotEmpty()) add(time)
        if (conversation.muted) add(brandString(R.string.chat_muted))
        if (myTurn) add(brandString(R.string.chat_your_turn))
    }.joinToString(brandString(R.string.chat_list_separator))
    ChatLine(
        name = conversation.peer.name,
        photo = conversation.peer.photo,
        verified = conversation.peer.verified,
        online = conversation.peer.online,
        preview = preview,
        time = time,
        said = said,
        onClick = onClick,
        onMenu = onMenu,
        modifier = modifier,
        ticks = if (half == null) ticksOf(conversation, me) else null,
        sign = if (typing || half != null) null else signOf(last),
        lead = lead,
        typing = typing,
        unread = unread,
        muted = conversation.muted,
        myTurn = myTurn,
    )
}

/** First messages as a chat like any other: theirs count as unread until looked at, the account's own has one check. */
@Composable
internal fun FirstTalkLine(
    talk: FirstTalk,
    unread: Int,
    clock: ChatClockText,
    today: LocalDate,
    onClick: () -> Unit,
    onMenu: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val number = rememberNumbers()
    val peer = talk.peer
    val mine = talk.lastIsMine
    val text = isolate(talk.last.body.lineSequence().firstOrNull().orEmpty())
    val time = chatTime(clock, talk.last.at, today)
    val said = buildList {
        add(peer.name)
        if (badgeShown(peer.verified)) add(brandString(R.string.deck_verified))
        if (peer.online) add(brandString(R.string.chat_online))
        if (unread > 0) add(brandString(R.string.chat_unread_count, number(unread)))
        add(if (mine) brandString(R.string.chat_preview_you, text) else text)
        add(time)
    }.joinToString(brandString(R.string.chat_list_separator))
    ChatLine(
        name = peer.name,
        photo = peer.photo,
        verified = peer.verified,
        online = peer.online,
        preview = text,
        time = time,
        said = said,
        onClick = onClick,
        onMenu = onMenu,
        modifier = modifier,
        ticks = if (mine) RowTicks.Sent else null,
        unread = unread,
    )
}

/**
 * One line of the list, as a messenger's: the round photo with the online
 * dot, the name in bold with the time at its end, and under them the last
 * message on one line after its signs (how far one's own got, what a photo,
 * a recording or a call is), «داره می‌نویسه…» in green while they write, or
 * [lead] in colour before one's own words that were not sent yet. What
 * waits to be read is darker and bolder, its count at the end; where only an
 * answer is due ([myTurn]), a small dot stands there. No lines between the
 * rows: the photos keep them apart.
 */
@Composable
private fun ChatLine(
    name: String,
    photo: Photo?,
    verified: Boolean,
    online: Boolean,
    preview: String,
    time: String,
    said: String,
    onClick: () -> Unit,
    onMenu: () -> Unit,
    modifier: Modifier,
    ticks: RowTicks? = null,
    sign: ImageVector? = null,
    lead: String? = null,
    typing: Boolean = false,
    unread: Int = 0,
    muted: Boolean = false,
    myTurn: Boolean = false,
) {
    val t = AppTheme.template
    val c = t.colors
    val haptics = rememberHaptics()
    val menu = brandString(R.string.chat_row_actions)
    val held = {
        haptics(Touch.Lift)
        onMenu()
    }
    val waits = unread > 0
    val loud = waits && !muted
    val signs = Modifier.size(with(LocalDensity.current) { LineLayout.sign.toDp() })
    Row(
        modifier
            .fillMaxWidth()
            .combinedClickable(role = Role.Button, onClick = onClick, onLongClick = held, hapticFeedbackEnabled = false)
            .clearAndSetSemantics {
                contentDescription = said
                role = Role.Button
                onClick { onClick(); true }
                onLongClick(menu) { held(); true }
            }
            .heightIn(min = LineLayout.height)
            .padding(horizontal = Space.gutter, vertical = LineLayout.pad),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(LineLayout.textGap),
    ) {
        Avatar(LineLayout.photo, online = online, photo = photo?.let { { PhotoImage(it, null, Modifier.fillMaxSize(), alignment = AvatarFocus, use = PhotoUse.Face) } })
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(LineLayout.lineGap)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(LineLayout.endGap)) {
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(LineLayout.badgeGap)) {
                    Text(name, style = t.type.label, color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (verified) VerifiedBadge(LineLayout.badge)
                }
                Text(time, style = if (loud) t.type.captionStrong else t.type.caption, color = if (loud) c.primary else c.text3, maxLines = 1)
            }
            Row(Modifier.heightIn(min = LineLayout.previewHeight), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(LineLayout.endGap)) {
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(LineLayout.signGap)) {
                    if (ticks != null && !typing) {
                        Icon(
                            if (ticks == RowTicks.Sent) AppIcons.Check else AppIcons.CheckDouble,
                            contentDescription = null,
                            tint = if (ticks == RowTicks.Read) c.primary else c.text3,
                            modifier = signs,
                        )
                    }
                    if (sign != null) Icon(sign, contentDescription = null, tint = if (waits) c.text2 else c.text3, modifier = signs)
                    if (lead != null) Text(lead, style = t.type.bodyStrong, color = c.primary, maxLines = 1)
                    WholeWords(
                        preview,
                        style = if (waits || typing) t.type.bodyStrong else t.type.body,
                        color = when {
                            typing -> c.onlineText
                            waits -> c.text
                            else -> c.text2
                        },
                    )
                }
                if (muted) Icon(AppIcons.SpeakerOff, contentDescription = null, tint = c.text3, modifier = signs)
                LineEnd(unread, muted, myTurn)
            }
        }
    }
}

/** The end of a line's second row: how much waits to be read (grey while muted), or the dot of an answer that is due. */
@Composable
private fun LineEnd(unread: Int, muted: Boolean, myTurn: Boolean) {
    val t = AppTheme.template
    val number = rememberNumbers()
    when {
        unread > 0 && muted -> CountBadge(badgeCount(unread, LINE_MAX, number), fill = SolidColor(t.colors.surface3), contentColor = t.colors.text2)
        unread > 0 -> UnreadCount(badgeCount(unread, LINE_MAX, number))
        myTurn -> Box(Modifier.size(LineLayout.turnDot).drawBehind { drawCircle(t.paints.likeFill) })
    }
}

/** What the last message is when it is not words. */
private fun signOf(last: Message?): ImageVector? = when (last?.kind) {
    MessageKind.Voice -> AppIcons.Mic
    MessageKind.Image -> if (last.media?.viewOnce == true) AppIcons.Eye else AppIcons.Camera
    MessageKind.Gif -> AppIcons.Image
    MessageKind.Call -> if (last.call?.kind == CallKind.Video) AppIcons.Video else AppIcons.Phone
    MessageKind.LikeNote -> AppIcons.HeartLine
    else -> null
}

/** The checks before the account's own last message; none for theirs, a call's line, a like's note or an unsent one. */
internal fun ticksOf(conversation: Conversation, me: String?): RowTicks? {
    val last = conversation.lastMessage?.takeIf { it.senderId == me } ?: return null
    if (last.kind == MessageKind.Call || last.kind == MessageKind.Unsend || last.kind == MessageKind.LikeNote) return null
    val id = ChatMapping.idOf(last.id) ?: return null
    return when {
        id <= (ChatMapping.idOf(conversation.peerReadId) ?: 0) -> RowTicks.Read
        id <= (ChatMapping.idOf(conversation.peerDeliveredId) ?: 0) -> RowTicks.Delivered
        else -> RowTicks.Sent
    }
}

/** A row of the list finds its new place by a short spring when a message lifts it; with reduced motion it is simply there. */
@Composable
internal fun Modifier.movingRow(row: LazyItemScope): Modifier =
    if (LocalReducedMotion.current) {
        this
    } else {
        with(row) { animateItem(placementSpec = spring(dampingRatio = 0.8f, stiffness = 500f, visibilityThreshold = IntOffset(1, 1))) }
    }

/** The rows before they are read, in their own shape. */
@Composable
internal fun ChatLinesSkeleton(modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth()) {
        repeat(SKELETON_LINES) { index ->
            Row(
                Modifier.fillMaxWidth().height(LineLayout.height).padding(horizontal = Space.gutter),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(LineLayout.textGap),
            ) {
                Box(Modifier.size(LineLayout.photo).skeleton(CircleShape))
                Column(verticalArrangement = Arrangement.spacedBy(LineLayout.barGap)) {
                    Box(Modifier.height(LineLayout.nameBar).width(LineLayout.nameWidths[index % LineLayout.nameWidths.size]).skeleton(CircleShape))
                    Box(Modifier.height(LineLayout.previewBar).width(LineLayout.previewWidths[index % LineLayout.previewWidths.size]).skeleton(CircleShape))
                }
            }
        }
    }
}

private const val SKELETON_LINES = 8
private const val LINE_MAX = 99

private object LineLayout {
    val height = 74.dp
    val pad = 8.dp
    val photo = 56.dp
    val textGap = 14.dp
    val lineGap = 1.dp
    val endGap = 8.dp
    val badge = 16.dp
    val badgeGap = 5.dp
    val previewHeight = 24.dp

    /** The signs before the last line, growing with its letters. */
    val sign = 17.sp
    val signGap = 4.dp
    val turnDot = 9.dp

    val nameBar = 13.dp
    val previewBar = 11.dp
    val barGap = 11.dp
    val nameWidths = listOf(96.dp, 128.dp, 76.dp, 112.dp)
    val previewWidths = listOf(212.dp, 168.dp, 236.dp, 144.dp)
}
