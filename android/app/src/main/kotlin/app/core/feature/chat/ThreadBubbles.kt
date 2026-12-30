package app.core.feature.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.media.VoicePlayback
import app.core.model.ItemKind
import app.core.model.MessageKind
import app.core.model.ProblemCodes
import app.core.sync.ChatErrors
import app.core.ui.components.BubbleSide
import app.core.ui.components.BubbleTicks
import app.core.ui.components.BubbleTime
import app.core.ui.components.BubbleWords
import app.core.ui.components.ChatBubbleFrame
import app.core.ui.components.LocalPhotoOrigins
import app.core.ui.components.bubbleShape
import app.core.ui.components.rememberPhotoOrigin
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.outerShadow
import app.core.ui.theme.rememberHaptics

/**
 * What every line of a thread is drawn with and none of them changes. It is
 * one object, so a line is composed again when its own message changed and
 * not when anything else about the conversation did.
 */
@Stable
internal class ThreadLines(
    val list: LazyListState,
    val clock: ChatClockText,
    val actions: ChatActions,
    val menu: MessageMenuState,
    val ink: ThreadInk,
    val waves: VoiceWaves,
    /** How fast voice messages play; its value is null where they have one pace. */
    val pace: State<Float?>,
    val bubbleMax: Dp,
    /** The plan has no read receipts: the newest own message's ticks open the plans. */
    val readsLocked: Boolean,
    val canReact: (ChatItem.Bubble) -> Boolean,
    val hasMenu: (ChatItem.Bubble) -> Boolean,
    val onSheet: (ChatSheet) -> Unit,
    val onLink: (String) -> Unit,
)

/** How a message is drawn: words (or a voice) in a bubble, a line for one that is gone, or something that is its own bubble. */
private enum class Look { Bubble, Gone, Picture, Emoji }

private fun lookOf(item: ChatItem.Bubble): Look {
    val message = item.message
    return when {
        item.unsent != null -> Look.Gone
        message.kind == MessageKind.Image && message.media != null && !message.media.viewOnce -> Look.Picture
        message.kind == MessageKind.Gif && message.media != null -> Look.Picture
        message.kind == MessageKind.Text && emojiAlone(message.body.orEmpty()) > 0 -> Look.Emoji
        else -> Look.Bubble
    }
}

/**
 * A message with all that goes with it (its reactions, what happened to it, a
 * word of care) on its side of the screen: [BubbleSide]. The lines of one run
 * stand close together, and its newest has the tail. A [fresh] one comes in.
 */
@Composable
internal fun BubbleRow(item: ChatItem.Bubble, lines: ThreadLines, playback: VoicePlayback?, newestOwn: Boolean, fresh: Boolean, modifier: Modifier = Modifier) {
    val message = item.message
    val mine = message.mine
    val menuSpot = remember { LiftSpot() }
    Column(
        modifier
            .fillMaxWidth()
            .padding(top = if (item.joinsOlder) BubbleLayout.run else BubbleLayout.gap)
            .then(if (fresh) Modifier.comesIn(mine) else Modifier),
        horizontalAlignment = BubbleSide.horizontal(mine),
    ) {
        Bubble(item, lines, playback, newestOwn, fresh, menuSpot)
        if (item.delivery == Delivery.Failed || item.delivery == Delivery.Confirm) {
            NotSentLine(message.errorCode) { lines.menu.open(item, menuSpot) }
        }
        item.caution?.let { caution ->
            CautionCard(
                caution,
                lines.bubbleMax,
                onReport = { lines.onSheet(ChatSheet.Report(message, cautionReason(caution))) },
                onHide = { lines.actions.hideCaution(message) },
            )
        }
    }
}

/** A line that is new: the account's own rises out of the composer, theirs grows from its tail. Drawn only, the list does not move for it. */
@Composable
internal fun Modifier.comesIn(mine: Boolean): Modifier {
    val reduced = LocalReducedMotion.current
    val way = remember { Animatable(0f) }
    LaunchedEffect(way) { way.animateTo(1f, if (reduced) tween(Motion.REDUCED_MS) else spring(dampingRatio = 0.8f, stiffness = 420f)) }
    return graphicsLayer {
        val p = way.value
        alpha = (p * 2.4f).coerceIn(0f, 1f)
        if (!reduced) {
            translationY = (1f - p) * (if (mine) BubbleLayout.risesMine else BubbleLayout.risesTheirs).toPx()
            val s = lerp(BubbleLayout.SMALL, 1f, p)
            scaleX = s
            scaleY = s
            transformOrigin = TransformOrigin(if (mine) 1f else 0f, 1f)
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun Bubble(item: ChatItem.Bubble, lines: ThreadLines, playback: VoicePlayback?, newestOwn: Boolean, fresh: Boolean, spot: LiftSpot) {
    val t = AppTheme.template
    val message = item.message
    val mine = message.mine
    val look = lookOf(item)
    val haptics = rememberHaptics()
    val time = lines.clock.time(message.at)
    val description = bubbleDescription(item, time)
    val failed = item.delivery == Delivery.Failed

    // A photo opens full screen; closing it asks the bubble's picture again if it had failed.
    val photo = look == Look.Picture && message.kind == MessageKind.Image
    val once = message.kind == MessageKind.Image && message.media?.viewOnce == true && item.unsent == null
    val openOnce = once && viewOnceOpenable(message)
    var viewing by remember { mutableStateOf(false) }
    var attempt by remember { mutableIntStateOf(0) }
    val origin = rememberPhotoOrigin()
    val origins = LocalPhotoOrigins.current
    val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl

    val links = remember(message.body, look) { if (look == Look.Bubble && (message.kind == MessageKind.Text || message.kind == MessageKind.LikeNote)) linksIn(message.body.orEmpty()) else emptyList() }
    val touch = remember { LinkTouch() }
    val openLabel = when {
        failed -> null
        photo -> brandString(R.string.chat_photo_open)
        openOnce -> brandString(R.string.chat_view_once_tap)
        else -> null
    }
    val actionsLabel = brandString(R.string.chat_message_actions)
    val linkLabel = brandString(R.string.chat_link_open)
    // Known by itself, so a line is composed again when it gains or loses its menu and not whenever the conversation changes.
    val hasMenu by remember(item, lines) { derivedStateOf { lines.hasMenu(item) } }
    val openMenu = {
        haptics(Touch.Lift)
        lines.menu.open(item, spot)
    }
    // Two taps on words are a heart; what a single tap opens must not wait for a second one.
    val heart: (() -> Unit)? = if (openLabel == null && links.isEmpty() && !failed && message.kind != MessageKind.Voice && item.mine != HEART && lines.canReact(item)) {
        {
            haptics(Touch.Select)
            touch.bubble?.takeIf { it.isAttached }?.let { at ->
                lines.menu.flight.start(item.key, HEART, Rect(at.positionInWindow() + touch.at, HEART_FROM), spot, toRight = pillAtRight(message.kind, rtl))
            }
            lines.actions.react(message, HEART, item.mine)
        }
    } else {
        null
    }

    Box(Modifier.liftable(lines.menu.lift, item.key, spot)) {
        val tail = !item.joinsNewer
        ChatBubbleFrame(
            mine = mine,
            tail = tail,
            outline = look == Look.Gone,
            bare = look == Look.Picture || look == Look.Emoji,
            maxWidth = lines.bubbleMax,
            theirs = lines.ink.theirs,
            own = if (mine) Modifier.ownBubbleFill(lines.list) else null,
            modifier = if (look == Look.Bubble) Modifier.bubbleShadow(mine, tail) else Modifier,
            interaction = Modifier
                .onPlaced { touch.bubble = it }
                .pointerInput(touch) {
                    awaitPointerEventScope {
                        while (true) {
                            val event = awaitPointerEvent(PointerEventPass.Initial)
                            if (event.type == PointerEventType.Press) touch.at = event.changes.first().position
                        }
                    }
                }
                .combinedClickable(
                    interactionSource = null,
                    indication = null,
                    onClickLabel = openLabel,
                    onClick = {
                        when {
                            failed -> if (hasMenu) openMenu()
                            photo -> {
                                origins.leaveFrom(origin)
                                viewing = true
                            }
                            openOnce -> viewing = true
                            else -> touch.link(links)?.let { lines.onLink(it.url) }
                        }
                    },
                    onDoubleClick = heart,
                    onLongClick = openMenu.takeIf { hasMenu },
                    onLongClickLabel = actionsLabel.takeIf { hasMenu },
                    hapticFeedbackEnabled = false,
                )
                .semantics(mergeDescendants = true) {
                    contentDescription = description
                    customActions = buildList {
                        if (hasMenu) add(CustomAccessibilityAction(actionsLabel) { lines.menu.open(item, spot); true })
                        for (link in links) add(CustomAccessibilityAction(linkLabel) { lines.onLink(link.url); true })
                    }
                },
        ) {
            val timed = item.unsent == null && !failed && item.delivery != Delivery.Confirm
            val ends: BubbleEnd? = if (timed) {
                { ink, read -> Ends(item, time, newestOwn, lines.readsLocked, ink, read) }
            } else {
                null
            }
            when (look) {
                Look.Gone -> GoneWords(item)
                Look.Emoji -> EmojiMessage(message.body.orEmpty().trim(), fresh, ends)
                Look.Picture -> PictureMessage(message, attempt, tail, lines.bubbleMax, origin, ends)
                Look.Bubble -> BubbleContent(item, lines, playback, links, touch, ends)
            }
        }
        if (item.reactions.isNotEmpty() && item.unsent == null) ReactionPill(item, lines.ink, lines.clock, lines.menu.flight, fresh)
    }
    if (item.reactions.isNotEmpty() && item.unsent == null) Spacer(Modifier.height(reactionDrop()))

    if (viewing && photo) {
        ChatPhotoViewer(message) {
            viewing = false
            attempt++
        }
    }
    if (viewing && once) {
        ViewOnceViewer(
            open = { lines.actions.openViewOnce(message) },
            onReport = {
                viewing = false
                lines.onSheet(ChatSheet.Report(message))
            },
            onDismiss = { viewing = false },
        )
    }
}

/** Their bubbles stand a little over a light page; on the dark one they are lighter than it already. */
@Composable
internal fun Modifier.bubbleShadow(mine: Boolean, tail: Boolean): Modifier {
    val t = AppTheme.template
    return if (mine || t.dark) this else outerShadow(bubbleShape(mine, tail, t.radii.lg, t.radii.bubbleTail), t.shadows.segShadow)
}

private const val HEART = "❤️"
private val HEART_FROM = Size(1f, 1f)

/** A message's time and ticks, in the ink of what they stand on: the words' own (unspecified), or a picture's; the second is a read tick's. */
internal typealias BubbleEnd = @Composable (ink: Color, read: Color) -> Unit

/**
 * The time and how far the message got. On the newest of the account's own,
 * while the plan has no read receipts, a tap on them opens the plans: nothing
 * else in the thread says so.
 */
@Composable
private fun Ends(item: ChatItem.Bubble, time: String, newestOwn: Boolean, readsLocked: Boolean, ink: Color, read: Color) {
    val paywall = LocalPaywall.current
    val seeRead = brandString(R.string.chat_read_receipts_upsell)
    val offers = newestOwn && readsLocked && (item.delivery == Delivery.Delivered || item.delivery == Delivery.Sent)
    val modifier = if (!newestOwn) {
        Modifier
    } else {
        Modifier
            .then(if (offers) Modifier.clickable(role = Role.Button, onClickLabel = seeRead) { paywall.plans(PaywallEntry.READ_RECEIPTS) } else Modifier)
            .testTag(metaTag(item.delivery))
    }
    BubbleTime(time, item.message.mine, ticks(item.delivery), modifier, ink, read)
}

private fun ticks(delivery: Delivery?): BubbleTicks? = when (delivery) {
    Delivery.Pending -> BubbleTicks.Waiting
    Delivery.Sent -> BubbleTicks.Sent
    Delivery.Delivered -> BubbleTicks.Delivered
    Delivery.Read -> BubbleTicks.Read
    else -> null
}

/** The newest own bubble's time and ticks, for tests: by its delivery state. */
internal fun metaTag(delivery: Delivery?): String = "chat.meta.${delivery?.name?.lowercase() ?: "none"}"

/** What a bubble holds: words with the time on their last line, a voice, a card. */
@Composable
private fun BubbleContent(item: ChatItem.Bubble, lines: ThreadLines, playback: VoicePlayback?, links: List<LinkSpan>, touch: LinkTouch, ends: BubbleEnd?) {
    val t = AppTheme.template
    val message = item.message
    val content = if (message.mine) t.colors.onBubbleOut else t.colors.onBubbleIn
    when (message.kind) {
        MessageKind.Text -> Words(message.body.orEmpty(), content, links, touch, ends)
        // The note, under the quote of what was liked when it is the reader's own answer or photo
        // (`.qbox`; [ChatItem.Bubble.liked]). TalkBack hears that it was a like's note.
        MessageKind.LikeNote -> Column {
            item.liked?.let { LikedQuoteBox(it, content) }
            Words(message.body?.takeIf { it.isNotBlank() } ?: brandString(likeNoteLabel(message.mine, item.liked)), content, links, touch, ends)
        }
        MessageKind.Voice -> VoiceMessage(item, playback, lines, ends)
        MessageKind.Image -> if (message.media?.viewOnce == true) {
            ViewOnceCard(message, message.media, ends)
        } else {
            Words(message.body ?: brandString(R.string.chat_photo), content, links, touch, ends)
        }
        // The body is the GIF's id, never shown.
        MessageKind.Gif -> Words(brandString(R.string.chat_gif), content, links, touch, ends)
        else -> WithEnd(ends) { Text(brandString(R.string.chat_unknown), style = t.type.bodySm, fontStyle = FontStyle.Italic, color = content) }
    }
}

/** What people write takes its own direction: English in a Persian thread reads left to right, and the other way round. */
@Composable
private fun Words(text: String, color: Color, links: List<LinkSpan>, touch: LinkTouch, ends: BubbleEnd?) {
    BubbleWords(
        remember(text, links) { withLinks(text, links) },
        AppTheme.template.type.body.copy(textDirection = TextDirection.Content),
        color,
        words = Modifier.onPlaced { touch.words = it },
        onLines = { touch.lines = it },
    ) { ends?.invoke(Color.Unspecified, Color.Unspecified) }
}

/** [content] with the time under it, at its end. */
@Composable
private fun WithEnd(ends: BubbleEnd?, content: @Composable () -> Unit) {
    Column(horizontalAlignment = Alignment.End) {
        content()
        ends?.invoke(Color.Unspecified, Color.Unspecified)
    }
}

/** One to three emoji by themselves: large, on the page, with the time under them. One the app can move does so as it comes into view. */
@Composable
private fun EmojiMessage(emoji: String, fresh: Boolean, ends: BubbleEnd?) {
    val t = AppTheme.template
    val count = emojiAlone(emoji)
    Column(horizontalAlignment = Alignment.End) {
        if (count == 1 && moves(emoji)) {
            MovingEmoji(emoji, BubbleLayout.moving, Modifier.padding(BubbleLayout.emojiPad), times = if (fresh) 2 else 1)
        } else {
            val size = with(LocalDensity.current) { (if (count == 1) BubbleLayout.emojiOne else BubbleLayout.emojiFew).toSp() }
            Text(emoji, style = t.type.body.copy(fontSize = size, lineHeight = size * 1.24f), maxLines = 1, softWrap = false)
        }
        ends?.invoke(t.colors.text3, t.colors.primary)
    }
}

/** What is left of a message that was taken back or removed: a word in its place. */
@Composable
private fun GoneWords(item: ChatItem.Bubble) {
    val t = AppTheme.template
    val text = when {
        item.unsent == Unsent.Removed -> R.string.chat_removed
        item.message.mine -> R.string.chat_unsent_mine
        else -> R.string.chat_unsent_theirs
    }
    Text(brandString(text), style = t.type.bodySm, fontStyle = FontStyle.Italic, color = t.colors.text3)
}

/**
 * What the peer liked, quoted over their note: the answer after a 3 dp bar in
 * the bubble's own text colour (no tinted box, so it reads as the note does),
 * or the photo as a small rounded picture. The bubble's description says it.
 */
@Composable
private fun LikedQuoteBox(quote: LikedQuote, content: Color) {
    val t = AppTheme.template
    when (quote) {
        is LikedQuote.Answer -> Row(
            Modifier
                .padding(top = Space.xs, bottom = BubbleLayout.quoteGap)
                .drawBehind {
                    val w = BubbleLayout.quoteBar.toPx()
                    val start = if (layoutDirection == LayoutDirection.Rtl) size.width - w else 0f
                    drawRoundRect(content, topLeft = Offset(start, 0f), size = Size(w, size.height), cornerRadius = CornerRadius(w / 2f))
                },
        ) {
            Text(
                quote.text,
                style = t.type.bodySm.copy(textDirection = TextDirection.Content),
                color = content,
                maxLines = BubbleLayout.QUOTE_LINES,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = BubbleLayout.quoteBar + BubbleLayout.quoteIndent).testTag(LIKED_QUOTE_TAG),
            )
        }
        is LikedQuote.Picture -> PhotoImage(
            quote.photo,
            contentDescription = null,
            modifier = Modifier
                .padding(top = Space.xs, bottom = BubbleLayout.quoteGap)
                .size(BubbleLayout.quotePhoto)
                .clip(RoundedCornerShape(t.radii.sm))
                .testTag(LIKED_QUOTE_TAG),
        )
        // Named by the note's words only.
        is LikedQuote.Named -> Unit
    }
}

internal const val LIKED_QUOTE_TAG = "chat.likedQuote"

/** A like note's words when it has none of its own, or for TalkBack: what was liked, from the reader's side. */
private fun likeNoteLabel(mine: Boolean, liked: LikedQuote?): Int = when {
    mine -> R.string.chat_like_note_mine
    liked?.kind == ItemKind.Prompt -> R.string.chat_like_note_answer
    liked?.kind == ItemKind.Photo -> R.string.chat_like_note_photo
    else -> R.string.chat_like_note_theirs
}

/** Why a message did not go, under it; a tap offers what can be done. */
@Composable
private fun NotSentLine(code: String?, onClick: () -> Unit) {
    val t = AppTheme.template
    val text = when (code) {
        ProblemCodes.MESSAGE_REFUSED, ProblemCodes.TEXT_REFUSED -> R.string.chat_not_sent_refused
        ChatErrors.EXPIRED -> R.string.chat_not_sent_expired
        ChatErrors.RECORDING_LOST -> R.string.chat_not_sent_recording_lost
        ChatErrors.PHOTO_LOST -> R.string.chat_not_sent_photo_lost
        ProblemCodes.UNSUPPORTED_MEDIA_TYPE -> R.string.chat_not_sent_photo_unreadable
        ProblemCodes.CONVERSATION_ENDED -> R.string.chat_ended_title
        ProblemCodes.QUOTA_EXCEEDED -> R.string.first_not_sent_quota
        ProblemCodes.LIMIT_REACHED -> R.string.request_full
        ProblemCodes.RATE_LIMITED -> R.string.request_daily_cap
        else -> R.string.chat_not_sent
    }
    Row(
        Modifier
            .clip(CircleShape)
            .clickable(onClick = onClick)
            .heightIn(min = BubbleLayout.notSent)
            .padding(horizontal = Space.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.xs),
    ) {
        Icon(AppIcons.Rotate, contentDescription = null, tint = t.colors.error, modifier = Modifier.size(BubbleLayout.notSentIcon))
        Text(brandString(text), style = t.type.caption, color = t.colors.error, modifier = Modifier.weight(1f, fill = false))
    }
}

/** What TalkBack reads for a bubble: who, what, when, and where it is. */
@Composable
private fun bubbleDescription(item: ChatItem.Bubble, time: String): String {
    val m = item.message
    val separator = brandString(R.string.chat_list_separator)
    val text = when {
        item.unsent == Unsent.Removed -> brandString(R.string.chat_removed)
        item.unsent == Unsent.BySender -> brandString(if (m.mine) R.string.chat_unsent_mine else R.string.chat_unsent_theirs)
        m.kind == MessageKind.Text -> m.body.orEmpty()
        m.kind == MessageKind.LikeNote -> listOfNotNull(
            brandString(likeNoteLabel(m.mine, item.liked)),
            (item.liked as? LikedQuote.Answer)?.text,
            m.body?.takeIf { it.isNotBlank() },
        ).joinToString(": ")
        m.kind == MessageKind.Image && m.media?.viewOnce == true -> listOfNotNull(
            brandString(R.string.chat_view_once),
            when {
                m.media.expired -> brandString(R.string.chat_view_once_expired)
                m.media.opened -> brandString(R.string.chat_view_once_opened)
                else -> null
            },
        ).joinToString(separator)
        m.kind == MessageKind.Image -> brandString(R.string.chat_photo)
        m.kind == MessageKind.Gif -> brandString(R.string.chat_gif)
        m.kind == MessageKind.Voice -> brandString(R.string.chat_preview_voice)
        else -> brandString(R.string.chat_unknown)
    }
    val status = when (item.delivery) {
        Delivery.Pending -> brandString(R.string.chat_status_sending)
        Delivery.Sent -> brandString(R.string.chat_status_sent)
        Delivery.Delivered -> brandString(R.string.chat_status_delivered)
        Delivery.Read -> brandString(R.string.chat_status_read)
        Delivery.Failed, Delivery.Confirm -> brandString(R.string.chat_not_sent)
        null -> null
    }
    val who = if (m.mine) brandString(R.string.chat_you) else null
    val reactions = item.reactions.takeIf { it.isNotEmpty() }?.let { brandString(R.string.chat_reactions, it.joinToString(" ")) }
    return listOfNotNull(who, text, time, status, reactions).joinToString(separator)
}

internal object BubbleLayout {
    /** Between two people's lines, and inside one's run. */
    val gap = 10.dp
    val run = 3.dp

    /** Where a new line starts from: under the composer's edge for the account's own. */
    val risesMine = 56.dp
    val risesTheirs = 18.dp
    const val SMALL = 0.92f

    val moving = 96.dp
    val emojiPad = 4.dp
    val emojiOne = 64.dp
    val emojiFew = 44.dp

    val quoteBar = 3.dp
    val quoteIndent = 10.dp
    val quoteGap = 8.dp
    val quotePhoto = 72.dp
    const val QUOTE_LINES = 3

    val notSent = 32.dp
    val notSentIcon = 14.dp
}
