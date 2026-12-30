package app.core.feature.requests

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInParent
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.card.isolate
import app.core.feature.card.rememberNumbers
import app.core.feature.card.rememberTimeOfDay
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.model.Id
import app.core.model.ProfileCard
import app.core.sync.RequestSendResult
import app.core.ui.components.AppTextField
import app.core.ui.components.Avatar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.PrimaryButton
import app.core.ui.components.SheetGrabber
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.BarIcons
import app.core.ui.theme.LocalBlur
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Space
import app.core.ui.theme.SystemBarsOverride
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch
import java.util.UUID
import kotlin.math.roundToInt

/**
 * Write to someone before matching (a message request), drawn over their open
 * profile: a sheet of glass that slides up over the photo ([backdrop] is what
 * it blurs). Once the server took the message the sheet folds into an
 * envelope that flies onto the photo, says it was sent and leaves; any other
 * answer keeps the sheet with its own words. One client id per text the
 * person settles on, so a resend after a lost answer is the same request.
 *
 * [onSent] when the envelope starts (the profile comes back to its photo);
 * [onClosed] once nothing of it is on screen.
 */
@Composable
fun MessageLetter(
    card: ProfileCard,
    backdrop: GlassBackdrop?,
    onClosed: () -> Unit,
    modifier: Modifier = Modifier,
    onSent: () -> Unit = {},
    onOpenChat: ((Id) -> Unit)? = null,
    maxLength: Int? = null,
    /** The system bars' icons while the sheet is up, where it lies in the main window. */
    bars: BarIcons? = null,
    send: suspend (text: String, clientId: String) -> RequestSendResult = requestSender(card),
) {
    val t = AppTheme.template
    val scope = rememberCoroutineScope()
    val reduced = LocalReducedMotion.current
    val keyboard = LocalSoftwareKeyboardController.current
    val focus = LocalFocusManager.current
    val haptics = LocalHapticFeedback.current
    val closed by rememberUpdatedState(onClosed)
    val sentNow by rememberUpdatedState(onSent)
    val max = maxLength ?: requestMax()
    var text by rememberSaveable(card.id) { mutableStateOf("") }
    var clientId by rememberSaveable(card.id) { mutableStateOf(UUID.randomUUID().toString()) }
    var sending by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<RequestSendResult?>(null) }
    // 0 under the screen's bottom edge, 1 in place.
    val shown = remember { Animatable(0f) }
    val drag = remember { Animatable(0f) }
    // The envelope's whole way, 0 to 1, and the notice's.
    val flight = remember { Animatable(0f) }
    val notice = remember { Animatable(0f) }
    var sheet by remember { mutableStateOf(Rect.Zero) }
    val sent = result is RequestSendResult.Sent
    val dismiss = with(LocalDensity.current) { LetterLayout.dismiss.toPx() }

    fun close() {
        // A message on its way is not walked away from: its answer comes first.
        if (leaving || sending || result is RequestSendResult.Sent) return
        leaving = true
        keyboard?.hide()
        scope.launch {
            shown.animateTo(0f, tween(if (reduced) 0 else CLOSE_MS, easing = FastOutSlowInEasing))
            closed()
        }
    }

    LaunchedEffect(Unit) {
        if (reduced) shown.snapTo(1f) else shown.animateTo(1f, spring(dampingRatio = 0.86f, stiffness = Spring.StiffnessMediumLow))
    }
    LaunchedEffect(sent) {
        if (!sent) return@LaunchedEffect
        focus.clearFocus()
        keyboard?.hide()
        sentNow()
        if (reduced) flight.snapTo(1f) else flight.animateTo(1f, tween(FLIGHT_MS, easing = LinearEasing))
        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        notice.animateTo(1f, spring(dampingRatio = 0.7f, stiffness = Spring.StiffnessMedium))
        delay(NOTICE_MS)
        notice.animateTo(0f, tween(FADE_MS))
        closed()
    }
    BackHandler { close() }

    BoxWithConstraints(modifier.fillMaxSize()) {
        Box(
            Modifier
                .fillMaxSize()
                .graphicsLayer { alpha = if (sent) (1f - segment(flight.value, 0f, 0.3f)) else shown.value.coerceIn(0f, 1f) }
                .background(t.colors.scrim.copy(alpha = t.colors.scrim.alpha * SCRIM))
                .pointerInput(Unit) { detectTapGestures { close() } },
        )
        val corners = RoundedCornerShape(topStart = t.radii.sheet, topEnd = t.radii.sheet)
        val glass = GlassStyle(
            fill = t.colors.surfaceSheet.copy(alpha = GLASS_FILL),
            fallback = t.colors.surfaceSheet.copy(alpha = if (backdrop == null) 1f else GLASS_FALLBACK),
            blur = LetterLayout.blur,
            stroke = Color.White.copy(alpha = GLASS_EDGE),
            ground = t.colors.bg,
        )
        val sheetGone = sent && flight.value >= SHEET_GONE
        if (!sheetGone) {
            bars?.let { SystemBarsOverride(it) }
            GlassBox(
                corners,
                glass,
                Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .onGloballyPositioned { if (result !is RequestSendResult.Sent) sheet = it.boundsInParent() }
                    .graphicsLayer { alpha = if (sent) 1f - segment(flight.value, 0f, SHEET_GONE) else 1f }
                    .offset { IntOffset(0, ((1f - shown.value) * sheet.height.coerceAtLeast(LetterLayout.start.toPx()) + drag.value).roundToInt().coerceAtLeast(0)) }
                    // Taps on the sheet are its own, never the scrim's.
                    .pointerInput(Unit) { detectTapGestures { } },
                backdrop,
                allowed = LocalBlur.current,
            ) {
                LetterForm(
                    card = card,
                    text = text,
                    max = max,
                    sending = sending || sent,
                    result = result,
                    onText = {
                        if (it != text) {
                            text = it.take(max)
                            // A new text is a new request; a resend of the same text keeps its id.
                            clientId = UUID.randomUUID().toString()
                            result = null
                        }
                    },
                    onSend = {
                        sending = true
                        scope.launch {
                            result = send(text, clientId)
                            sending = false
                        }
                    },
                    onClose = ::close,
                    onOpenChat = onOpenChat,
                    modifier = Modifier
                        .draggable(
                            rememberDraggableState { delta -> scope.launch { drag.snapTo((drag.value + delta).coerceAtLeast(0f)) } },
                            Orientation.Vertical,
                            onDragStopped = { velocity ->
                                if (drag.value > dismiss || velocity > DISMISS_VELOCITY) close() else drag.animateTo(0f)
                            },
                        ),
                )
            }
        }
        if (sent && !reduced) {
            val heart = rememberVectorPainter(AppIcons.Heart)
            val primary = t.colors.primary
            val onPrimary = t.colors.onPrimary
            Canvas(Modifier.fillMaxSize().graphicsLayer { alpha = if (flight.value < 1f) 1f else notice.value.coerceIn(0f, 1f).coerceAtLeast(if (notice.isRunning && notice.targetValue == 1f) 1f else 0f) }) {
                letter(flight.value, sheet, heart, primary, onPrimary)
            }
        }
        if (sent && flight.value >= 1f) {
            GlassBox(
                RoundedCornerShape(LetterLayout.noticeCorner),
                GlassStyle.photoChip(),
                Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = maxHeight * LANDING_Y + LetterLayout.noticeUnder)
                    .graphicsLayer {
                        val v = notice.value
                        alpha = v.coerceIn(0f, 1f)
                        scaleX = lerp(0.8f, 1f, v)
                        scaleY = scaleX
                    }
                    .semantics { liveRegion = LiveRegionMode.Polite },
                backdrop,
            ) {
                Row(
                    Modifier.padding(horizontal = LetterLayout.noticePadX, vertical = LetterLayout.noticePadY),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(LetterLayout.noticeGap),
                ) {
                    Icon(AppIcons.CheckBold, contentDescription = null, tint = t.colors.onPhoto, modifier = Modifier.size(LetterLayout.noticeIcon))
                    Text(brandString(R.string.request_sent), style = t.type.bodyStrong, color = t.colors.onPhoto)
                }
            }
        }
    }
}

/** The sheet's content: whom it is for, the text, the answer's words when it was not sent, and the one button. */
@Composable
private fun LetterForm(
    card: ProfileCard,
    text: String,
    max: Int,
    sending: Boolean,
    result: RequestSendResult?,
    onText: (String) -> Unit,
    onSend: () -> Unit,
    onClose: () -> Unit,
    onOpenChat: ((Id) -> Unit)?,
    modifier: Modifier,
) {
    val t = AppTheme.template
    val name = isolate(card.name)
    val time = rememberTimeOfDay()
    val number = rememberNumbers()
    val closeLabel = brandString(R.string.action_close)
    Column(modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))) {
        SheetGrabber(
            Modifier.align(Alignment.CenterHorizontally).semantics {
                contentDescription = closeLabel
                dismiss {
                    onClose()
                    true
                }
            },
        )
        Column(
            Modifier.fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, bottom = LetterLayout.bottom),
            verticalArrangement = Arrangement.spacedBy(LetterLayout.gap),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(LetterLayout.avatarGap)) {
                Avatar(LetterLayout.avatar, photo = card.photos.firstOrNull()?.let { photo -> { PhotoImage(photo, null, Modifier.fillMaxSize(), alignment = AvatarFocus) } })
                Text(
                    brandString(R.string.request_send_title, name),
                    style = t.type.h2,
                    color = t.colors.text,
                    modifier = Modifier.weight(1f).semantics { heading() },
                )
            }
            AppTextField(
                value = text,
                onValueChange = onText,
                enabled = !sending,
                placeholder = brandString(R.string.request_send_hint),
                singleLine = false,
                clear = true,
                helper = if (text.length > max - COUNTER_FROM) brandString(R.string.chat_counter, number(text.length), number(max)) else null,
                // A long text scrolls in the room the keyboard leaves; the button keeps its own.
                modifier = Modifier.fillMaxWidth().weight(1f, fill = false),
            )
            val words = when (result) {
                null, is RequestSendResult.Sent -> null
                RequestSendResult.AlreadySent -> brandString(R.string.request_already, name)
                RequestSendResult.AlreadyMatched -> brandString(R.string.request_matched)
                is RequestSendResult.OutOfQuota -> result.resetsAt?.let { brandString(R.string.request_quota_at, time(it)) } ?: brandString(R.string.request_quota)
                is RequestSendResult.TooMany -> brandString(R.string.request_daily_cap)
                RequestSendResult.Full -> brandString(R.string.request_full)
                RequestSendResult.Refused -> brandString(R.string.request_refused)
                RequestSendResult.Unavailable -> brandString(R.string.request_unavailable)
                is RequestSendResult.Failed -> brandString(if (result.offline) R.string.chat_action_offline else R.string.request_failed)
            }
            if (words != null) {
                Text(words, style = t.type.bodySm, color = t.colors.error, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
            }
            if ((result as? RequestSendResult.OutOfQuota)?.canBuy == true) {
                // Out of today's requests: more come in packs.
                val paywall = app.core.feature.paywall.LocalPaywall.current
                PrimaryButton(
                    brandString(R.string.request_quota_buy),
                    onClick = { paywall.packs(app.core.model.WalletItem.Dm, app.core.feature.paywall.PaywallEntry.MESSAGES) },
                )
            }
            when {
                result == RequestSendResult.AlreadySent || result == RequestSendResult.Full || result == RequestSendResult.Unavailable ->
                    PrimaryButton(brandString(R.string.action_close), onClick = onClose)
                result == RequestSendResult.AlreadyMatched && onOpenChat != null -> OpenChatButton(card, onClose, onOpenChat)
                else -> PrimaryButton(
                    brandString(R.string.request_send),
                    onClick = onSend,
                    enabled = text.isNotBlank() && !sending,
                    loading = sending,
                )
            }
        }
    }
}

/** They matched meanwhile: their conversation opens, as this phone knows it. */
@Composable
private fun OpenChatButton(card: ProfileCard, onClose: () -> Unit, onOpenChat: (Id) -> Unit) {
    val graph = LocalAppGraph.current
    val scope = rememberCoroutineScope()
    PrimaryButton(
        brandString(R.string.request_open_chat),
        onClick = {
            scope.launch {
                val who = graph.chat.sync.account.value
                val id = who?.let { graph.chat.sync.conversations.byPeer(it, card.id).firstOrNull() }
                onClose()
                id?.let(onOpenChat)
            }
        },
    )
}

@Composable
private fun requestSender(card: ProfileCard): suspend (String, String) -> RequestSendResult {
    val graph = LocalAppGraph.current
    return { text, clientId -> graph.chat.sync.requests.send(card.id, text, clientId) }
}

@Composable
private fun requestMax(): Int = LocalAppGraph.current.config.config.value?.limits?.messageMax ?: BODY_MAX

/** How far [value] is between [from] and [to], 0 to 1. */
private fun segment(value: Float, from: Float, to: Float): Float = ((value - from) / (to - from)).coerceIn(0f, 1f)

/**
 * The envelope at [p] of its way: the sheet's rectangle shrinks to a letter,
 * its flap closes, a heart seals it, then it flies up a curve onto the photo
 * and settles there.
 */
private fun DrawScope.letter(p: Float, sheet: Rect, heart: Painter, primary: Color, onPrimary: Color) {
    val fold = FastOutSlowInEasing.transform(segment(p, 0f, 0.34f))
    val flap = FastOutSlowInEasing.transform(segment(p, 0.24f, 0.48f))
    val seal = Overshoot.transform(segment(p, 0.44f, 0.58f))
    val fly = FastOutSlowInEasing.transform(segment(p, 0.54f, 1f))
    val letter = Size(LetterLayout.letterWidth.toPx(), LetterLayout.letterHeight.toPx())
    val from = if (sheet.isEmpty) Rect(0f, size.height * 0.7f, size.width, size.height) else sheet
    val start = Offset(size.width / 2f, minOf(from.center.y, size.height - letter.height))
    val end = Offset(size.width / 2f, size.height * LANDING_Y)
    val bend = Offset(size.width * 0.86f, lerp(start.y, end.y, 0.45f))
    val a = lerp(start, bend, fly)
    val b = lerp(bend, end, fly)
    val center = lerp(a, b, fly)
    val box = Size(lerp(from.width, letter.width, fold), lerp(from.height, letter.height, fold))
    val turn = TILT * kotlin.math.sin(Math.PI.toFloat() * fly)
    val scale = 1f + 0.12f * kotlin.math.sin(Math.PI.toFloat() * fly)
    val corner = lerp(LetterLayout.sheetCorner.toPx(), LetterLayout.letterCorner.toPx(), fold)
    withTransform({
        translate(center.x - box.width / 2f, center.y - box.height / 2f)
        rotate(turn, Offset(box.width / 2f, box.height / 2f))
        scale(scale, scale, Offset(box.width / 2f, box.height / 2f))
    }) {
        val radius = CornerRadius(corner)
        val line = primary.copy(alpha = 0.32f)
        val stroke = Stroke(LetterLayout.line.toPx(), join = StrokeJoin.Round)
        val middle = Offset(box.width / 2f, box.height * 0.56f)
        // The open flap stands behind the letter's top edge.
        val tip = lerp(-box.height * 0.5f, middle.y, flap)
        val top = Path().apply {
            moveTo(corner * 0.4f, corner * 0.3f)
            lineTo(box.width / 2f, tip)
            lineTo(box.width - corner * 0.4f, corner * 0.3f)
            close()
        }
        val alpha = segment(fold, 0.5f, 1f)
        if (flap < 0.5f) drawPath(top, FLAP, alpha = alpha)
        drawRoundRect(Color.Black.copy(alpha = 0.16f * fold), topLeft = Offset(0f, LetterLayout.shade.toPx()), size = box, cornerRadius = radius)
        drawRoundRect(Color.White, size = box, cornerRadius = radius, alpha = lerp(0.85f, 1f, fold))
        // The two folds from the bottom corners to the middle.
        val folds = Path().apply {
            moveTo(corner * 0.4f, box.height - corner * 0.3f)
            lineTo(middle.x, box.height * 0.5f)
            lineTo(box.width - corner * 0.4f, box.height - corner * 0.3f)
        }
        drawPath(folds, line, alpha = alpha, style = stroke)
        if (flap >= 0.5f) {
            drawPath(top, FLAP, alpha = alpha)
            drawPath(top, line, alpha = alpha, style = stroke)
        }
        if (seal > 0f) {
            val r = LetterLayout.seal.toPx() / 2f * seal
            drawCircle(primary, r, middle)
            val side = r * 1.15f
            translate(middle.x - side / 2f, middle.y - side / 2f) {
                with(heart) { draw(Size(side, side), colorFilter = ColorFilter.tint(onPrimary)) }
            }
        }
    }
}

private val FLAP = Color(0xFFF4F1FF)
private val Overshoot = CubicBezierEasing(0.34f, 1.56f, 0.64f, 1f)

private const val BODY_MAX = 2_000

/** The counter shows in the last stretch before the limit. */
private const val COUNTER_FROM = 100
private const val CLOSE_MS = 220
private const val FLIGHT_MS = 1_350
private const val FADE_MS = 260
private const val NOTICE_MS = 1_400L
private const val SHEET_GONE = 0.16f
private const val LANDING_Y = 0.36f
private const val TILT = 14f
private const val SCRIM = 0.3f
private const val GLASS_FILL = 0.54f
private const val GLASS_FALLBACK = 0.96f
private const val GLASS_EDGE = 0.65f
private const val DISMISS_VELOCITY = 1_200f

private object LetterLayout {
    val avatar = 48.dp
    val avatarGap = 12.dp
    val gap = 14.dp
    val bottom = 20.dp
    val blur = 34.dp
    /** How far under the edge it starts before it has been measured. */
    val start = 360.dp
    val dismiss = 96.dp
    val sheetCorner = 28.dp
    val letterCorner = 12.dp
    val letterWidth = 148.dp
    val letterHeight = 100.dp
    val seal = 38.dp
    val shade = 5.dp
    val line = 1.5.dp
    /** The notice's top under the envelope's middle. */
    val noticeUnder = 68.dp
    val noticeCorner = 24.dp
    val noticePadX = 18.dp
    val noticePadY = 11.dp
    val noticeGap = 8.dp
    val noticeIcon = 18.dp
}
