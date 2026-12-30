package app.core.feature.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import app.core.R
import app.core.cache.SendState
import app.core.i18n.brandString
import app.core.model.MessageKind
import app.core.model.ProblemCodes
import app.core.sync.ChatErrors
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.lineTall
import app.core.ui.components.liquidGlass
import app.core.ui.components.pressScale
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Touch
import app.core.ui.theme.insetShadow
import app.core.ui.theme.rememberHaptics
import com.airbnb.lottie.compose.LottieAnimation
import com.airbnb.lottie.compose.LottieCompositionSpec
import com.airbnb.lottie.compose.animateLottieCompositionAsState
import com.airbnb.lottie.compose.rememberLottieComposition
import kotlinx.coroutines.delay

/**
 * The quick reactions, in their order, each with its moving picture among
 * the app's assets (Noto animated emoji, Google, CC BY 4.0).
 */
private val MOVING = linkedMapOf(
    "❤️" to "reactions/2764_fe0f.json",
    "😂" to "reactions/1f602.json",
    "😮" to "reactions/1f62e.json",
    "😢" to "reactions/1f622.json",
    "👍" to "reactions/1f44d.json",
    "🔥" to "reactions/1f525.json",
)

/** Whether [emoji] is one the app can move. */
internal fun moves(emoji: String): Boolean = emoji in MOVING || "$emoji\uFE0F" in MOVING

/**
 * [emoji] moving, [times] over, then still. With reduced motion it is still
 * from the start; until its file is read, and for an emoji without one, it is
 * the phone's own. Decoration: what it stands for is said by what holds it.
 */
@Composable
internal fun MovingEmoji(emoji: String, size: Dp, modifier: Modifier = Modifier, times: Int = 1) {
    val asset = MOVING[emoji] ?: MOVING["$emoji\uFE0F"]
    val composition = asset?.let { rememberLottieComposition(LottieCompositionSpec.Asset(it)).value }
    Box(modifier.size(size).clearAndSetSemantics { }, contentAlignment = Alignment.Center) {
        if (composition == null) {
            Text(emoji, style = AppTheme.template.type.h2.copy(fontSize = with(LocalDensity.current) { (size * GLYPH).toSp() }))
        } else {
            val progress by animateLottieCompositionAsState(composition, isPlaying = !LocalReducedMotion.current, iterations = times)
            LottieAnimation(composition, { progress }, Modifier.fillMaxSize())
        }
    }
}

/** A glyph's share of the box its moving picture fills. */
private const val GLYPH = 0.76f

/** What can be done to a message from its menu, in the order it is offered. */
internal enum class MessageAct { Retry, Edit, SendAnyway, CancelSend, Delete, Copy, Unsend, Report }

/** What [item]'s menu offers now; none means it has no menu. */
internal fun messageActs(item: ChatItem.Bubble, state: ChatUiState): List<MessageAct> = buildList {
    val message = item.message
    val live = !state.ended && !state.gone
    when (message.state) {
        SendState.FAILED -> {
            if (message.errorCode !in NOT_RETRIED && live) add(MessageAct.Retry)
            if (message.body != null) add(MessageAct.Edit)
            add(MessageAct.Delete)
        }
        SendState.PENDING -> add(MessageAct.CancelSend)
        SendState.CONFIRM -> {
            add(MessageAct.SendAnyway)
            add(MessageAct.Delete)
        }
        SendState.SENT -> Unit
    }
    if (copyable(item) != null) add(MessageAct.Copy)
    if (message.mine && message.sent && item.unsent == null && live && state.first == null) add(MessageAct.Unsend)
    // A message stays reportable after the conversation ended (its evidence is kept for that).
    if (!message.mine && message.sent && !state.gone) add(MessageAct.Report)
}

/**
 * Failures a retry cannot fix: the server's no, an ended conversation, a
 * recording or photo no longer on the phone, a photo the server cannot read.
 */
private val NOT_RETRIED = setOf(
    ProblemCodes.MESSAGE_REFUSED,
    ProblemCodes.CONVERSATION_ENDED,
    ProblemCodes.UNSUPPORTED_MEDIA_TYPE,
    ChatErrors.RECORDING_LOST,
    ChatErrors.PHOTO_LOST,
)

/** Whether the account can react to [item]: it went out, it is still there, and so is the match. */
internal fun canReact(item: ChatItem.Bubble, state: ChatUiState): Boolean =
    item.message.sent && item.unsent == null && !state.ended && !state.gone && state.first == null

/** The words a message can be copied for; null when it has none. */
private fun copyable(item: ChatItem.Bubble): String? =
    item.message.body?.takeIf { it.isNotBlank() && item.unsent == null && (item.message.kind == MessageKind.Text || item.message.kind == MessageKind.LikeNote) }

/** The message a long press picked up from the thread ([lift]), and the reaction on its way to one ([flight]). */
@Stable
internal class MessageMenuState(val lift: Lift) {
    var item by mutableStateOf<ChatItem.Bubble?>(null)
        internal set

    /** Where the lifted bubble lies in the list. */
    internal var spot: LiftSpot? = null

    val flight = EmojiFlight()

    fun open(item: ChatItem.Bubble, spot: LiftSpot) {
        if (this.item != null || !lift.take(item.key, spot)) return
        this.spot = spot
        this.item = item
    }
}

@Composable
internal fun rememberMessageMenu(): MessageMenuState {
    val lift = rememberLift()
    return remember(lift) { MessageMenuState(lift) }
}

/**
 * A message's menu: the bubble itself lifted off the page, the six reactions
 * right over it and what else can be done under it. The reaction chosen
 * flies to its place on the bubble as the menu goes.
 */
@Composable
internal fun MessageMenu(menu: MessageMenuState, state: ChatUiState, actions: ChatActions, glass: GlassBackdrop?, onSheet: (ChatSheet) -> Unit, onEdit: (String) -> Unit) {
    val item = menu.item
    if (item != null) {
        val copy = rememberCopy(actions)
        val react = canReact(item, state)
        val rtl = LocalLayoutDirection.current == LayoutDirection.Rtl
        LiftedMenu(
            lift = menu.lift,
            title = brandString(R.string.chat_message_actions),
            actions = messageActs(item, state).map { act -> lineOf(act, item, actions, copy, onSheet, onEdit) },
            onClosed = { menu.item = null },
            atRight = item.message.mine,
            hangs = if (item.reactions.isEmpty()) 0.dp else reactionDrop(),
            above = if (react) {
                {
                    ReactionBar(item.mine, glass) { emoji, from ->
                        val spot = menu.spot
                        if (emoji != item.mine && spot != null) menu.flight.start(item.key, emoji, from, spot, toRight = pillAtRight(item.message.kind, rtl))
                        actions.react(item.message, emoji, item.mine)
                        close()
                    }
                }
            } else {
                null
            },
        )
    }
    EmojiInFlight(menu.flight)
}

@Composable
private fun lineOf(
    act: MessageAct,
    item: ChatItem.Bubble,
    actions: ChatActions,
    copy: (String) -> Unit,
    onSheet: (ChatSheet) -> Unit,
    onEdit: (String) -> Unit,
): LiftAction {
    val message = item.message
    return when (act) {
        MessageAct.Retry -> LiftAction(brandString(R.string.chat_action_retry), AppIcons.Rotate) { actions.retry(message) }
        MessageAct.Edit -> LiftAction(brandString(R.string.chat_confirm_edit), AppIcons.Pencil) {
            onEdit(message.body.orEmpty())
            actions.delete(message)
        }
        MessageAct.SendAnyway -> LiftAction(brandString(R.string.chat_confirm_send), ChatIcons.Send) { actions.sendAnyway(message) }
        MessageAct.CancelSend -> LiftAction(brandString(R.string.chat_action_cancel_send), AppIcons.Close, danger = true) { actions.delete(message) }
        MessageAct.Delete -> LiftAction(brandString(R.string.chat_action_delete), AppIcons.Trash, danger = true) { actions.delete(message) }
        MessageAct.Copy -> LiftAction(brandString(R.string.chat_action_copy), ChatIcons.Copy) { copyable(item)?.let(copy) }
        MessageAct.Unsend -> LiftAction(brandString(R.string.chat_action_unsend), ChatIcons.TakeBack) { onSheet(ChatSheet.Unsend(message)) }
        MessageAct.Report -> LiftAction(brandString(R.string.chat_action_report), ChatIcons.Flag, danger = true) { onSheet(ChatSheet.Report(message)) }
    }
}

/** The six reactions in a row of glass; they come up one after the other, and the one already given is marked. */
@Composable
private fun ReactionBar(given: String?, glass: GlassBackdrop?, onPick: (emoji: String, from: Rect) -> Unit) {
    val t = AppTheme.template
    val style = remember(t) { footGlass(t).copy(shadow = t.shadows.raisedShadow) }
    Row(
        Modifier
            .liquidGlass(CircleShape, style, glass)
            // A tap between two of them closes nothing.
            .pointerInput(Unit) { detectTapGestures { } }
            .padding(ReactionLayout.pad),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        MOVING.keys.forEachIndexed { index, emoji ->
            ReactionChoice(emoji, given = emoji == given, index, Modifier.weight(1f, fill = false)) { from -> onPick(emoji, from) }
        }
    }
}

@Composable
private fun ReactionChoice(emoji: String, given: Boolean, index: Int, modifier: Modifier, onPick: (Rect) -> Unit) {
    val t = AppTheme.template
    val reduced = LocalReducedMotion.current
    val haptics = rememberHaptics()
    val label = if (given) brandString(R.string.chat_action_remove_reaction) else brandString(R.string.chat_action_react, emoji)
    val touch = remember { MutableInteractionSource() }
    val pressed by touch.collectIsPressedAsState()
    val press by pressScale(pressed, ReactionLayout.PRESSED)
    val come = remember { Animatable(if (reduced) 1f else 0f) }
    LaunchedEffect(come) {
        delay(ReactionLayout.STEP_MS * index)
        come.animateTo(1f, Motion.badgePop())
    }
    val place = remember { arrayOfNulls<LayoutCoordinates>(1) }
    Box(
        modifier
            .widthIn(max = ReactionLayout.cell)
            .aspectRatio(1f)
            .onPlaced { place[0] = it }
            .graphicsLayer {
                val s = come.value * press
                scaleX = s
                scaleY = s
                alpha = (come.value * 2f).coerceIn(0f, 1f)
            }
            .then(if (given) Modifier.background(t.colors.primaryTint, CircleShape) else Modifier)
            .clickable(touch, indication = null, role = Role.Button) {
                haptics(Touch.Select)
                onPick(place[0]?.takeIf { it.isAttached }?.let { Rect(it.positionInWindow(), it.size.toSize()) } ?: Rect.Zero)
            }
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        MovingEmoji(emoji, ReactionLayout.face, times = 2)
    }
}

/** A reaction on its way from the row to its place on the bubble: until it lands, the bubble does not show it. */
@Stable
internal class EmojiFlight {
    var key by mutableStateOf<String?>(null)
        private set
    internal var emoji = ""
    internal var from = Rect.Zero
    internal var spot: LiftSpot? = null
    internal var toRight = false

    fun start(key: String, emoji: String, from: Rect, spot: LiftSpot, toRight: Boolean) {
        if (from.isEmpty) return
        this.emoji = emoji
        this.from = from
        this.spot = spot
        this.toRight = toRight
        this.key = key
    }

    internal fun landed() {
        key = null
    }
}

@Composable
private fun EmojiInFlight(flight: EmojiFlight) {
    val key = flight.key ?: return
    if (LocalReducedMotion.current) {
        LaunchedEffect(key) { flight.landed() }
        return
    }
    val way = remember(key) { Animatable(0f) }
    // The middle of the capsule, from the bubble's lower edge.
    val lower = pillTall() / 2 - ReactionLayout.over
    LaunchedEffect(way) {
        way.animateTo(1f, tween(ReactionLayout.FLIGHT_MS, easing = Motion.Standard))
        flight.landed()
    }
    Box(
        Modifier
            .fillMaxSize()
            .layout { measurable, constraints ->
                val side = ReactionLayout.face.roundToPx()
                val face = measurable.measure(Constraints.fixed(side, side))
                layout(constraints.maxWidth, constraints.maxHeight) {
                    val origin = coordinates?.positionInWindow() ?: Offset.Zero
                    face.placeWithLayer(0, 0) {
                        val p = way.value
                        val start = flight.from.center
                        val to = flight.spot?.bounds()?.let { b ->
                            val inset = ReactionLayout.landing.toPx()
                            Offset(if (flight.toRight) b.right - inset else b.left + inset, b.bottom + lower.toPx())
                        } ?: start
                        // An arc: it rises a little before it comes down on the bubble's corner.
                        val lift = ReactionLayout.arc.toPx() * 4f * p * (1f - p)
                        val x = start.x + (to.x - start.x) * p
                        val y = start.y + (to.y - start.y) * p - lift
                        translationX = x - origin.x - side / 2f
                        translationY = y - origin.y - side / 2f
                        val s = 1f + (ReactionLayout.LANDS - 1f) * p
                        scaleX = s
                        scaleY = s
                    }
                }
            },
    ) { MovingEmoji(flight.emoji, ReactionLayout.face) }
}

/**
 * Which bottom corner of a bubble its reactions hang from: where the words
 * begin, away from the time and the ticks at their end. A voice runs from
 * left to right in every language, and has nothing under its play button.
 */
internal fun pillAtRight(kind: MessageKind, rtl: Boolean): Boolean = rtl && kind != MessageKind.Voice

/** How tall the capsule of reactions is: as its letters are. */
@Composable
private fun pillTall(): Dp = LocalDensity.current.lineTall(AppTheme.template.type.labelSm) + (ReactionLayout.ring + ReactionLayout.padV) * 2

/** How far the capsule hangs under its bubble: all of it but the little that lies on the edge, so it never covers the words. */
@Composable
internal fun reactionDrop(): Dp = pillTall() - ReactionLayout.over

/**
 * The reactions on a bubble, in a small capsule that hangs from its corner
 * ([pillAtRight]), ringed in the page's colour so it stands off the bubble.
 * It pops when it lands.
 */
@Composable
internal fun BoxScope.ReactionPill(item: ChatItem.Bubble, ink: ThreadInk, clock: ChatClockText, flight: EmojiFlight, fresh: Boolean) {
    val t = AppTheme.template
    val reduced = LocalReducedMotion.current
    val right = pillAtRight(item.message.kind, LocalLayoutDirection.current == LayoutDirection.Rtl)
    val waits = flight.key == item.key
    val pop = remember { Animatable(if (fresh && !reduced) 0f else 1f) }
    LaunchedEffect(waits, item.reactions) { if (waits) pop.snapTo(0f) else if (pop.value < 1f) pop.animateTo(1f, Motion.badgePop()) }
    val faces = item.reactions.distinct()
    Text(
        faces.joinToString(" ") + if (item.reactions.size > faces.size) " ${clock.digits(item.reactions.size.toString())}" else "",
        style = t.type.labelSm,
        color = t.colors.text2,
        maxLines = 1,
        modifier = Modifier
            .align(if (right) AbsoluteAlignment.BottomRight else AbsoluteAlignment.BottomLeft)
            .absoluteOffset(x = if (right) -ReactionLayout.inset else ReactionLayout.inset, y = reactionDrop())
            .graphicsLayer {
                scaleX = pop.value
                scaleY = pop.value
            }
            .background(ink.ground, CircleShape)
            .padding(ReactionLayout.ring)
            .background(if (t.dark) t.colors.surface3 else t.colors.surface1, CircleShape)
            .insetShadow(CircleShape, t.shadows.cardShadow)
            .padding(horizontal = ReactionLayout.padH, vertical = ReactionLayout.padV),
    )
}

internal object ReactionLayout {
    val pad = 6.dp

    /** One reaction's touch and its picture inside it. */
    val cell = 48.dp
    val face = 38.dp
    const val PRESSED = 1.22f
    const val STEP_MS = 25L

    const val FLIGHT_MS = 380
    val arc = 46.dp

    /** The middle of the capsule, from the bubble's side. */
    val landing = 26.dp

    /** The emoji's size as it lands, for the capsule's own to take over. */
    const val LANDS = 0.46f

    /** How much of the capsule lies on its bubble, and how far it stands in from the side. */
    val over = 10.dp
    val inset = 10.dp
    val ring = 2.dp
    val padH = 7.dp
    val padV = 1.dp
}
