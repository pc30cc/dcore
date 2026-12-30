package app.core.feature.requests

import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.Orientation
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import app.core.LocalAppGraph
import app.core.R
import app.core.feature.auth.brandPlural
import app.core.feature.card.isolate
import app.core.feature.card.rememberNumbers
import app.core.feature.card.rememberTimeOfDay
import app.core.feature.chat.WholeWords
import app.core.feature.hints.AskedLine
import app.core.feature.hints.HintRow
import app.core.feature.hints.HintTones
import app.core.feature.hints.lastOf
import app.core.feature.hints.roomFor
import app.core.feature.paywall.LocalPaywall
import app.core.feature.paywall.PaywallEntry
import app.core.i18n.brandString
import app.core.media.PhotoImage
import app.core.model.Id
import app.core.model.ProfileCard
import app.core.model.WalletItem
import app.core.sync.RequestSendResult
import app.core.ui.components.Avatar
import app.core.ui.components.AvatarFocus
import app.core.ui.components.ButtonTone
import app.core.ui.components.GlassBackdrop
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.PrimaryButton
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.BarIcons
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.SystemBarsOverride
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch
import java.util.UUID

/**
 * Write to someone before matching (a message request), drawn over their open
 * profile: the photo ([backdrop]) steps back a little and a pane of glass
 * slides up over it. Once the server took the message, the written paper
 * folds into an envelope that flies onto the photo, says it was sent and
 * leaves; any other answer keeps the sheet with its own words. One client id
 * per text the person settles on, so a resend after a lost answer is the
 * same request.
 *
 * [onSent] when the envelope starts (the profile comes back to its photo);
 * [onClosed] once nothing of it is on screen. [bars]: the system bars' icons
 * while it is up, where it lies in the main window; without them it lies in
 * a dialog of its own and minds that window's.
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
    bars: BarIcons? = null,
    /** How far over the page's foot (its navigation bar not counted) the name on the photo ends; the sheet's edge never cuts it. */
    nameFoot: Dp = if (bars != null) LetterLayout.nameOnDeck else LetterLayout.nameOnProfile,
    /** Their photo is not on the page behind (a profile scrolled past it): the sheet shows it small. */
    showPhoto: Boolean = backdrop == null || bars == null,
    facts: LetterFacts = letterFacts(card),
    send: suspend (text: String, clientId: String) -> RequestSendResult = requestSender(card),
) {
    val scope = rememberCoroutineScope()
    val reduced = LocalReducedMotion.current
    val keyboard = LocalSoftwareKeyboardController.current
    val focus = LocalFocusManager.current
    val touch = rememberHaptics()
    val density = LocalDensity.current
    val closed by rememberUpdatedState(onClosed)
    val sentNow by rememberUpdatedState(onSent)
    val max = maxLength ?: requestMax()
    var text by rememberSaveable(card.id) { mutableStateOf("") }
    var clientId by rememberSaveable(card.id) { mutableStateOf(UUID.randomUUID().toString()) }
    var sending by remember { mutableStateOf(false) }
    var leaving by remember { mutableStateOf(false) }
    var seen by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<RequestSendResult?>(null) }
    val motion = remember { LetterMotion(reduced) }
    val glass = rememberGlassBackdrop()
    // Where the capsule was when the message left: the paper starts there, the envelope from the sheet.
    var capsule by remember { mutableStateOf(Rect.Zero) }
    val sent = result is RequestSendResult.Sent
    val ime = WindowInsets.ime
    val navigation = WindowInsets.navigationBars

    fun close() {
        // Sent, what is left is only its picture: a tap or back says it was seen.
        if (result is RequestSendResult.Sent) seen = true
        // A message on its way is not walked away from: its answer comes first.
        if (leaving || sending || result is RequestSendResult.Sent) return
        leaving = true
        keyboard?.hide()
        scope.launch {
            motion.shown.animateTo(0f, tween(if (reduced) Motion.REDUCED_MS else CLOSE_MS, easing = FastOutSlowInEasing))
            closed()
        }
    }
    LaunchedEffect(Unit) { motion.shown.animateTo(1f, if (reduced) tween(Motion.REDUCED_MS) else spring(dampingRatio = 0.86f, stiffness = 380f)) }
    LaunchedEffect(sent) {
        if (!sent) return@LaunchedEffect
        focus.clearFocus()
        keyboard?.hide()
        sentNow()
        val way = launch {
            if (reduced) motion.flight.animateTo(1f, tween(Motion.REDUCED_MS)) else motion.flight.animateTo(1f, tween(FLIGHT_MS, easing = LinearEasing))
            touch(Touch.Success)
            motion.notice.animateTo(1f, if (reduced) tween(Motion.REDUCED_MS) else spring(dampingRatio = 0.55f, stiffness = 520f))
            delay(NOTICE_MS)
        }
        val cut = launch {
            snapshotFlow { seen }.first { it }
            way.cancel()
        }
        way.join()
        cut.cancel()
        motion.gone.animateTo(1f, tween(FADE_MS))
        closed()
    }
    val pull = with(density) { LetterLayout.backPull.toPx() }
    PredictiveBackHandler { gesture ->
        try {
            gesture.collect { if (!sending && result !is RequestSendResult.Sent) motion.drag.snapTo(it.progress * pull) }
            close()
            if (!leaving) motion.drag.animateTo(0f)
        } catch (e: CancellationException) {
            scope.launch { motion.drag.animateTo(0f) }
            throw e
        }
    }

    Box(modifier.fillMaxSize()) {
        if (bars != null) SystemBarsOverride(bars.copy(lightStatus = true, lightNavigation = true)) else if (backdrop != null) DarkPageBars(keep = sent)
        // A tap on the photo first lowers the keyboard; the next one closes.
        val tapped = remember { { if (ime.getBottom(density) > 0) focus.clearFocus() else close() } }
        LetterStage(card, backdrop, glass, motion, nameFoot, tapped)
        val folded by remember { derivedStateOf { motion.flight.value >= LetterMotion.GLASS_GONE } }
        if (!(sent && folded)) {
            val title = brandString(R.string.request_send_title, isolate(card.name))
            LetterSheet(
                glass.takeIf { backdrop != null },
                motion,
                Modifier
                    .graphicsLayer { alpha = motion.glass }
                    .semantics { paneTitle = title },
            ) {
                LetterForm(
                    card = card,
                    title = title,
                    facts = facts,
                    showPhoto = showPhoto,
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
                        touch(Touch.Tap)
                        sending = true
                        scope.launch {
                            val answer = send(text, clientId)
                            if (answer is RequestSendResult.Sent) motion.held = maxOf(ime.getBottom(density), navigation.getBottom(density)) else touch(Touch.Refuse)
                            result = answer
                            sending = false
                        }
                    },
                    onClose = ::close,
                    onOpenChat = onOpenChat,
                    capsulePlaced = { if (result !is RequestSendResult.Sent) capsule = it },
                    // The paper takes the capsule's place in one breath: never two of them.
                    capsuleShown = { 1f - segment(motion.flight.value, 0.01f, 0.05f) },
                    modifier = Modifier.pulledDown(motion, ::close),
                )
            }
        }
        if (sent && !reduced) Envelope(motion) { capsule }
        val landed by remember { derivedStateOf { motion.flight.value >= 1f } }
        if (sent && landed) SentNotice(motion, glass.takeIf { backdrop != null })
    }
}

/** Pulls the sheet down with the finger; let go far or fast enough, it closes, with one touch at the moment it would. */
@Composable
private fun Modifier.pulledDown(motion: LetterMotion, close: () -> Unit): Modifier {
    val scope = rememberCoroutineScope()
    val touch = rememberHaptics()
    val enough = with(LocalDensity.current) { LetterLayout.dismiss.toPx() }
    return draggable(
        rememberDraggableState { delta ->
            val next = (motion.drag.value + delta).coerceAtLeast(0f)
            if (motion.drag.value < enough && next >= enough) touch(Touch.Threshold)
            scope.launch { motion.drag.snapTo(next) }
        },
        Orientation.Vertical,
        onDragStopped = { velocity -> if (motion.drag.value > enough || velocity > DISMISS_VELOCITY) close() else motion.drag.animateTo(0f, Motion.snapBack()) },
    )
}

@Composable
private fun Envelope(motion: LetterMotion, capsule: () -> Rect) {
    val t = AppTheme.template
    val ink = paperInk()
    val letter = remember(t) { LetterFlight(t.paints.likeFill, t.colors.onLike, ink.primary) }
    Canvas(
        Modifier.fillMaxSize().graphicsLayer {
            alpha = 1f - motion.gone.value
            translationY = -LetterLayout.leaves.toPx() * motion.gone.value
        },
    ) {
        with(letter) { draw(motion.flight.value, motion.notice.value, motion.sheet, capsule()) }
    }
}

/** «پیغام شما ارسال شد» under the letter: pressed onto the photo like a stamp, and gone with it. */
@Composable
private fun SentNotice(motion: LetterMotion, glass: GlassBackdrop?) {
    val t = AppTheme.template
    val reduced = LocalReducedMotion.current
    BoxWithConstraints(Modifier.fillMaxSize()) {
        GlassBox(
            RoundedCornerShape(LetterLayout.noticeCorner),
            GlassStyle.photoChip(),
            Modifier
                .align(Alignment.TopCenter)
                .padding(top = maxHeight * LANDING_Y + if (reduced) 0.dp else LetterLayout.noticeUnder)
                .graphicsLayer {
                    val v = motion.notice.value
                    alpha = (v * 2f).coerceIn(0f, 1f) * (1f - motion.gone.value)
                    val s = if (reduced) 1f else lerp(1.32f, 1f, v)
                    scaleX = s
                    scaleY = s
                    translationY = -LetterLayout.leaves.toPx() * motion.gone.value
                }
                .semantics { liveRegion = LiveRegionMode.Polite },
            glass,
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

/**
 * The sheet's content: whom it is for with one fact, their own question if
 * they ask one, openers that fit them, the capsule, and one quiet line (the
 * messages left, the room left in a long text, or the answer's words when it
 * was not sent). Out of messages, more can be bought here; where nothing
 * more can be written, one button leads on. Where the page is short, over
 * the keyboard or in large type, the openers go first and then the fact;
 * the question stays over what answers it.
 */
@Composable
private fun LetterForm(
    card: ProfileCard,
    title: String,
    facts: LetterFacts,
    showPhoto: Boolean,
    text: String,
    max: Int,
    sending: Boolean,
    result: RequestSendResult?,
    onText: (String) -> Unit,
    onSend: () -> Unit,
    onClose: () -> Unit,
    onOpenChat: ((Id) -> Unit)?,
    capsulePlaced: (Rect) -> Unit,
    capsuleShown: () -> Float,
    modifier: Modifier,
) {
    val touch = rememberHaptics()
    val out = result as? RequestSendResult.OutOfQuota
    val none = out != null || (facts.left == 0 && result == null)
    val over = result == RequestSendResult.AlreadySent || result == RequestSendResult.Full || result == RequestSendResult.Unavailable || result == RequestSendResult.AlreadyMatched
    // Whom it is for, one fact, their question or the openers, and two lines of one's own.
    val roomy = roomFor(lines = 8)
    val both = roomFor(lines = 12)
    val asked = lastOf(facts.question)
    // Their question takes one of the places the panel gives to first words, as on the match's page.
    val openers = if (facts.question == null) facts.openers else facts.openers.dropLast(1)
    val offered = lastOf(openers.takeIf { it.isNotEmpty() }).orEmpty()
    val focus = remember { FocusRequester() }
    // Someone who has not answered yet is greeted by name. It goes into the message itself, so it carries no direction marks.
    val greeted = facts.openers.associateWith { brandString(R.string.letter_opener, card.name.trim(), it) }
    Column(modifier.fillMaxWidth().padding(bottom = SheetLayout.pad)) {
        GlassGrabber(onClose)
        Heading(card, title, facts.fact.takeIf { roomy }, showPhoto)
        // The sheet stands on its foot: what comes in here later lifts only the heading.
        Comes(!over && !none && facts.question != null) {
            asked?.let {
                AskedLine(card.name, it, Modifier.padding(start = SheetLayout.pad, end = SheetLayout.pad, top = LetterLayout.overOpeners), short = !roomy, enabled = !sending) {
                    touch(Touch.Select)
                    focus.requestFocus()
                }
            }
        }
        Comes((if (facts.question == null) roomy else both) && !over && !none && openers.isNotEmpty()) {
            HintRow(
                offered,
                HintTones.onPhoto(),
                onChoose = {
                    touch(Touch.Select)
                    onText(greeted[it] ?: it)
                },
                modifier = Modifier.padding(top = LetterLayout.overOpeners),
                side = SheetLayout.pad,
                chosen = greeted.entries.firstOrNull { it.value == text }?.key,
                enabled = !sending,
                soft = true,
            )
        }
        // Out of messages and nothing written yet: there is nothing to write into, only the way to more.
        if (!over && !(none && text.isBlank())) {
            WriteCapsule(
                text,
                onText,
                onSend,
                placeholder = brandString(R.string.request_send_hint),
                sendLabel = brandString(R.string.request_send),
                enabled = !sending || result is RequestSendResult.Sent,
                sending = sending && result !is RequestSendResult.Sent,
                maxLines = LetterLayout.LINES,
                // A long text scrolls in the room the keyboard leaves; everything else keeps its own.
                modifier = Modifier
                    .weight(1f, fill = false)
                    .padding(start = SheetLayout.pad, end = SheetLayout.pad, top = LetterLayout.overCapsule)
                    .onGloballyPositioned { capsulePlaced(it.boundsInRoot()) }
                    .graphicsLayer { alpha = capsuleShown() }
                    .focusRequester(focus),
            )
        }
        QuietLine(card, text, max, facts, result, none, roomy)
        val button = Modifier.padding(start = SheetLayout.pad, end = SheetLayout.pad, top = LetterLayout.overButton)
        when {
            // The account's messages are used up: more come in packs. The server says when they are not for sale.
            none && out?.canBuy != false -> {
                val paywall = LocalPaywall.current
                PrimaryButton(brandString(R.string.request_quota_buy), onClick = { paywall.packs(WalletItem.Dm, PaywallEntry.MESSAGES) }, modifier = button, tone = ButtonTone.Money, icon = AppIcons.Crown)
            }
            result == RequestSendResult.AlreadyMatched && onOpenChat != null -> OpenChatButton(card, onClose, onOpenChat, button)
            over || none -> PaperButton(brandString(R.string.action_close), onClose, button)
        }
    }
}

/** What the sheet opens for and closes over again. */
@Composable
private fun Comes(shown: Boolean, content: @Composable () -> Unit) {
    AnimatedVisibility(
        shown,
        enter = expandVertically(tween(Motion.SHORT_MS)) + fadeIn(tween(Motion.SHORT_MS)),
        exit = shrinkVertically(tween(Motion.SHORT_MS)) + fadeOut(tween(Motion.INSTANT_MS)),
    ) { content() }
}

/** «به مهسا بنویس» with one fact under it; their photo beside it where the page behind does not show it. */
@Composable
private fun Heading(card: ProfileCard, title: String, fact: String?, showPhoto: Boolean) {
    val t = AppTheme.template
    Row(
        Modifier.fillMaxWidth().padding(horizontal = SheetLayout.pad + LetterLayout.headingIn),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(LetterLayout.photoGap),
    ) {
        if (showPhoto) Avatar(LetterLayout.photo, photo = card.photos.firstOrNull()?.let { photo -> { PhotoImage(photo, null, Modifier.fillMaxSize(), alignment = AvatarFocus) } })
        Column(Modifier.weight(1f)) {
            WholeWords(title, t.type.h2, t.colors.onPhoto, Modifier.semantics { heading() }, lines = 2)
            if (fact != null) WholeWords(fact, t.type.bodySm, t.colors.onPhoto2)
        }
    }
}

/** The one line under the capsule; nothing where there is nothing to say, or no room to say what can wait. */
@Composable
private fun QuietLine(card: ProfileCard, text: String, max: Int, facts: LetterFacts, result: RequestSendResult?, none: Boolean, roomy: Boolean) {
    val t = AppTheme.template
    val number = rememberNumbers()
    val time = rememberTimeOfDay()
    val refused = refusal(result, isolate(card.name), time)
    val words = when {
        refused != null -> refused
        none -> facts.resetsAt?.let { brandString(R.string.request_quota_at, time(it)) } ?: brandString(R.string.first_none_left)
        text.length > max - COUNTER_FROM -> brandString(R.string.chat_counter, number(text.length), number(max))
        facts.left != null && roomy -> brandPlural(R.plurals.letter_left, facts.left, number(facts.left))
        else -> return
    }
    Row(
        Modifier.fillMaxWidth().padding(start = SheetLayout.pad, end = SheetLayout.pad, top = LetterLayout.overLine),
        horizontalArrangement = Arrangement.spacedBy(LetterLayout.lineGap, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val failed = result is RequestSendResult.Failed || result is RequestSendResult.TooMany || result == RequestSendResult.Refused
        if (failed) Icon(AppIcons.ShieldAlert, contentDescription = null, tint = t.colors.onPhoto, modifier = Modifier.size(LetterLayout.lineIcon))
        Text(
            words,
            style = (if (refused != null) t.type.bodyStrong else t.type.bodySm).copy(lineBreak = LineBreak.Heading),
            color = if (refused != null || none) t.colors.onPhoto else t.colors.onPhoto2,
            // Beside the sign, two lines start where it stands.
            textAlign = if (failed) TextAlign.Start else TextAlign.Center,
            modifier = Modifier.weight(1f, fill = false).then(if (refused != null) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier),
        )
    }
}

/** The answer's own words when the message was not sent; null while there is no answer, or a good one. */
@Composable
private fun refusal(result: RequestSendResult?, name: String, time: (java.time.Instant) -> String): String? = when (result) {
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

/** They matched meanwhile: their conversation opens, as this phone knows it. */
@Composable
private fun OpenChatButton(card: ProfileCard, onClose: () -> Unit, onOpenChat: (Id) -> Unit, modifier: Modifier) {
    val graph = LocalAppGraph.current
    val scope = rememberCoroutineScope()
    PaperButton(
        brandString(R.string.request_open_chat),
        onClick = {
            scope.launch {
                val who = graph.chat.sync.account.value
                val id = who?.let { graph.chat.sync.conversations.byPeer(it, card.id).firstOrNull() }
                onClose()
                id?.let(onOpenChat)
            }
        },
        modifier = modifier,
    )
}

/**
 * Light icons on the bars of the dialog this lies in, while its dark page is
 * up; the page's own come back when it closes, except after a message was
 * sent ([keep]): the profile has come back to its photo, which wants them.
 */
@Composable
private fun DarkPageBars(keep: Boolean) {
    val view = LocalView.current
    val stay by rememberUpdatedState(keep)
    DisposableEffect(view) {
        val bars = (view.parent as? DialogWindowProvider)?.window?.let { WindowCompat.getInsetsController(it, view) }
        val status = bars?.isAppearanceLightStatusBars ?: false
        val navigation = bars?.isAppearanceLightNavigationBars ?: false
        bars?.isAppearanceLightStatusBars = false
        bars?.isAppearanceLightNavigationBars = false
        onDispose {
            if (!stay) {
                bars?.isAppearanceLightStatusBars = status
                bars?.isAppearanceLightNavigationBars = navigation
            }
        }
    }
}

@Composable
private fun requestSender(card: ProfileCard): suspend (String, String) -> RequestSendResult {
    val graph = LocalAppGraph.current
    return { text, clientId -> graph.chat.sync.requests.send(card.id, text, clientId) }
}

@Composable
private fun requestMax(): Int = LocalAppGraph.current.config.config.value?.limits?.messageMax ?: BODY_MAX

private const val BODY_MAX = 2_000

/** The counter shows in the last stretch before the limit. */
private const val COUNTER_FROM = 100
private const val CLOSE_MS = 240
private const val FLIGHT_MS = 1_350
private const val FADE_MS = 280
private const val NOTICE_MS = 1_400L

private const val DISMISS_VELOCITY = 1_200f

private object LetterLayout {
    /** The name's foot on the deck's photo (over the actions and the tab bar) and on the profile's first page. */
    val nameOnDeck = 184.dp
    val nameOnProfile = 122.dp
    val dismiss = 96.dp
    /** How far the back gesture pulls the sheet before it is let go. */
    val backPull = 72.dp

    const val LINES = 5
    val headingIn = 6.dp
    val photo = 52.dp
    val photoGap = 12.dp
    val overOpeners = 10.dp
    val overCapsule = 12.dp
    val overLine = 10.dp
    val lineGap = 8.dp
    val lineIcon = 18.dp
    val overButton = 14.dp

    /** The notice's top under the envelope's middle. */
    val noticeUnder = 74.dp
    val noticeCorner = 24.dp
    val noticePadX = 18.dp
    val noticePadY = 11.dp
    val noticeGap = 8.dp
    val noticeIcon = 18.dp
    /** How far the letter and its notice rise as they leave. */
    val leaves = 14.dp
}
