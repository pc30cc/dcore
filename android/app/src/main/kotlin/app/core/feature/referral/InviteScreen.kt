package app.core.feature.referral

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import app.core.LocalAppGraph
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.feature.chat.rememberChatClock
import app.core.feature.chat.rememberMinuteNow
import app.core.feature.chat.rememberToday
import app.core.i18n.brandString
import app.core.model.ReferralInfo
import app.core.ui.components.AppIconButton
import app.core.ui.components.IconButtonKind
import app.core.ui.components.LightAction
import app.core.ui.components.LightButton
import app.core.ui.components.aurora
import app.core.ui.components.evenLines
import app.core.ui.components.slowDrift
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.BarIcons
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Space
import app.core.ui.theme.SystemBarsOverride
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import java.time.Instant
import java.time.LocalDate
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Invite friends: a ticket to send, as a picture or as a link, with a
 * sentence that goes along; how it went; and, while it may still be given,
 * the code of whoever invited this person.
 */
@Composable
fun InviteRoute(onBack: () -> Unit) {
    val graph = LocalAppGraph.current
    val model: InviteModel = viewModel(
        factory = viewModelFactory {
            initializer { InviteModel(graph.referrals, ownName = { (graph.api.cachedMe() ?: graph.api.me().value).profile?.name }) }
        },
    )
    val state by model.state.collectAsStateWithLifecycle()
    // Somebody may have come, or had their photo approved, while the app was away.
    LifecycleResumeEffect(model) {
        model.load()
        onPauseOrDispose { }
    }
    // Opened or closed by the panel while the page is in front.
    val config by graph.config.config.collectAsStateWithLifecycle()
    val open = config?.referral?.enabled
    var asked by remember { mutableStateOf(open) }
    LaunchedEffect(open) {
        if (open != null && asked != null && open != asked) model.load()
        asked = open ?: asked
    }
    val context = LocalContext.current
    val direction = LocalLayoutDirection.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    val title = brandString(R.string.invite_share_title)
    val failed = brandString(R.string.invite_share_failed)
    val under = state.info?.let { brandString(R.string.invite_share_text, it.link, it.code) }.orEmpty()
    var sending by remember { mutableStateOf(false) }
    var asking by rememberSaveable { mutableStateOf(false) }
    SystemBarsOverride(BarIcons(lightStatus = true, lightNavigation = true))
    InviteScreen(
        state = state,
        onBack = onBack,
        onRetry = model::load,
        onSend = { words, sentence ->
            if (sending) return@InviteScreen
            sending = true
            scope.launch {
                val message = "$sentence\n$under"
                // Whoever has no room left for a picture can still send the words.
                val sent = TicketPicture.send(context, words, direction, message, title) || sendWords(context, message, title)
                if (!sent) Toast.makeText(context, failed, Toast.LENGTH_SHORT).show()
                sending = false
            }
        },
        onCopy = { text -> scope.launch { clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(title, text))) } },
        onCode = { asking = true },
        sending = sending,
    )
    if (asking) InviteCodeSheet(onClose = { asking = false })
}

private fun sendWords(context: Context, message: String, title: String): Boolean {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, message)
    return runCatching { context.startActivity(Intent.createChooser(send, title)) }.isSuccess
}

/** The sentences that can go along with the ticket: the panel's, else the app's own. */
@Composable
internal fun inviteSentences(): List<String> = rememberControl(AppControls.InviteWords).ifEmpty {
    listOf(brandString(R.string.invite_words_1), brandString(R.string.invite_words_2), brandString(R.string.invite_words_3))
}

/**
 * The page. [onSend] gets what the ticket says and the sentence that goes
 * along; the first one offered is the turn of [day], so a friend asked next
 * week does not read what another read today.
 */
@Composable
internal fun InviteScreen(
    state: InviteState,
    onBack: () -> Unit,
    onRetry: () -> Unit,
    onSend: (TicketWords, String) -> Unit,
    onCopy: (String) -> Unit,
    onCode: () -> Unit,
    sending: Boolean = false,
    day: Int = LocalDate.now().dayOfYear,
) {
    val info = state.info
    Column(Modifier.fillMaxSize().aurora()) {
        Row(
            Modifier.statusBarsPadding().padding(start = Space.sm, end = Space.gutter, top = Space.xs, bottom = Space.xs),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Space.sm),
        ) {
            AppIconButton(AppIcons.Back, brandString(R.string.action_back), onBack, kind = IconButtonKind.Glass)
            Text(brandString(R.string.invite_title), style = AppTheme.template.type.h3, color = Color.White, modifier = Modifier.semantics { heading() })
        }
        when {
            info != null && info.enabled -> Invitation(state, info, onSend, onCopy, onCode, sending, day)
            info != null -> Quiet(brandString(R.string.invite_closed), brandString(R.string.invite_closed_line))
            state.failed && state.offline -> Quiet(brandString(R.string.state_offline_title), brandString(R.string.state_offline_body), onRetry)
            state.failed -> Quiet(brandString(R.string.state_failed_title), brandString(R.string.state_failed_body), onRetry)
            else -> Waiting()
        }
    }
}

@Composable
private fun Invitation(state: InviteState, info: ReferralInfo, onSend: (TicketWords, String) -> Unit, onCopy: (String) -> Unit, onCode: () -> Unit, sending: Boolean, day: Int) {
    val t = AppTheme.template
    val words = ticketWords(info, state.name)
    val sentences = inviteSentences()
    var turn by rememberSaveable { mutableIntStateOf(day) }
    val sentence = sentences[Math.floorMod(turn, sentences.size)]
    // What was copied last, said in its place for a moment.
    var copied by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(copied) {
        if (copied != null) {
            delay(COPIED_MS)
            copied = null
        }
    }
    val copy = { text: String ->
        onCopy(text)
        copied = text
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val tile = if (maxHeight < InviteLayout.short) TicketLayout.tileShort else TicketLayout.tile
        val scroll = rememberScrollState()
        Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(
                Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .fadedEdges(scroll)
                    .verticalScroll(scroll)
                    .padding(start = Space.gutter, end = Space.gutter, top = Space.sm, bottom = Space.xl),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(InviteLayout.gap),
            ) {
                Ticket(words, state.qr, tile, copied = copied == info.code, onCopy = { copy(info.code) })
                Text(
                    brandString(R.string.invite_near),
                    style = t.type.bodySm.evenLines(),
                    color = SOFT_WHITE,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.widthIn(max = TicketLayout.widest).padding(horizontal = Space.md),
                )
                Along(sentence, onNext = { turn += 1 }.takeIf { sentences.size > 1 })
                if (info.invited > 0) FriendsPane(info) else StepsPane(info)
                info.claimUntil?.let { CodeRow(it, onCode) }
            }
            Column(
                Modifier.widthIn(max = TicketLayout.widest + Space.gutter * 2).fillMaxWidth().padding(start = Space.gutter, end = Space.gutter, top = Space.sm, bottom = bottomRoom() + Space.sm),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(Space.xs),
            ) {
                LightButton(brandString(R.string.invite_share), { onSend(words, sentence) }, loading = sending)
                LightAction(brandString(if (copied == info.link) R.string.invite_copied else R.string.invite_copy), { copy(info.link) }, Modifier.saidOnce(copied == info.link))
            }
        }
    }
}

/** The sentence that goes along with the ticket, and a way to another one. */
@Composable
private fun Along(sentence: String, onNext: (() -> Unit)?) {
    val t = AppTheme.template
    val ms = if (LocalReducedMotion.current) Motion.REDUCED_MS else Motion.MEDIUM_MS
    DarkPane {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
            Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(Space.xxs)) {
                Text(brandString(R.string.invite_words_label), style = t.type.captionStrong, color = SOFT_WHITE)
                AnimatedContent(
                    sentence,
                    transitionSpec = { fadeIn(tween(ms, delayMillis = ms / 2)) togetherWith fadeOut(tween(ms / 2)) using SizeTransform(clip = false) { _, _ -> tween(ms) } },
                    label = "sentence",
                ) { said -> Text(said, style = t.type.body.evenLines(), color = Color.White, modifier = Modifier.fillMaxWidth()) }
            }
            if (onNext != null) NextButton(onNext)
        }
    }
}

@Composable
private fun NextButton(onNext: () -> Unit) {
    val haptics = rememberHaptics()
    val label = brandString(R.string.invite_words_next)
    Box(
        Modifier
            .size(Space.minTouch)
            .clip(CircleShape)
            .clickable(role = Role.Button) {
                haptics(Touch.Select)
                onNext()
            }
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { Icon(AppIcons.Rotate, contentDescription = null, tint = Color.White, modifier = Modifier.size(InviteLayout.icon)) }
}

/** «کد دعوت داری؟», and until when it can be given. */
@Composable
private fun CodeRow(until: Instant, onCode: () -> Unit) {
    val t = AppTheme.template
    val clock = rememberChatClock()
    val day = clock.day(clock.date(until), rememberToday(rememberMinuteNow()))
    DarkPane(Modifier.clip(RoundedCornerShape(t.radii.xl)).clickable(role = Role.Button, onClick = onCode).testTag(ASK_TAG)) {
        Row(Modifier.fillMaxWidth().heightIn(min = InviteLayout.row), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Space.md)) {
            Icon(InviteIcons.Ticket, contentDescription = null, tint = Color.White, modifier = Modifier.size(InviteLayout.icon))
            Column(Modifier.weight(1f)) {
                Text(brandString(R.string.invite_code_label), style = t.type.bodyStrong, color = Color.White)
                Text(brandString(R.string.invite_code_until, day), style = t.type.bodySm, color = SOFT_WHITE)
            }
            Icon(AppIcons.ChevronEnd, contentDescription = null, tint = SOFT_WHITE, modifier = Modifier.size(InviteLayout.icon))
        }
    }
}

// ─── Without an invitation ──────────────────────────────────────────────────

/** The page before its first answer: a ticket nothing is written on yet, breathing. */
@Composable
private fun Waiting() {
    val breath = slowDrift(BREATH_MS)
    Box(Modifier.fillMaxSize().padding(start = Space.gutter, end = Space.gutter, top = Space.sm), contentAlignment = Alignment.TopCenter) {
        BlankTicket(
            Modifier.widthIn(max = TicketLayout.widest).fillMaxWidth().height(InviteLayout.blank).graphicsLayer {
                compositingStrategy = CompositingStrategy.ModulateAlpha
                alpha = 0.5f + 0.3f * breath.value
            },
            TicketLayout.stub,
        )
    }
}

/** There is no ticket to show: a small blank one, and why; [onRetry] where another try may help. */
@Composable
private fun Quiet(title: String, line: String, onRetry: (() -> Unit)? = null) {
    val t = AppTheme.template
    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = maxHeight).padding(horizontal = Space.xl, vertical = Space.lg),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(Space.sm, Alignment.CenterVertically),
            ) {
                BlankTicket(
                    Modifier.padding(bottom = Space.xl).size(InviteLayout.smallWidth, InviteLayout.smallHeight).graphicsLayer {
                        rotationZ = InviteLayout.SMALL_LEAN
                        compositingStrategy = CompositingStrategy.ModulateAlpha
                        alpha = 0.72f
                    },
                    InviteLayout.smallStub,
                )
                Text(title, style = t.type.h2.evenLines(), color = Color.White, textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() })
                Text(line, style = t.type.body.evenLines(), color = SOFT_WHITE, textAlign = TextAlign.Center)
            }
        }
        if (onRetry != null) {
            LightButton(
                brandString(R.string.action_try_again),
                onRetry,
                Modifier.widthIn(max = TicketLayout.widest).padding(start = Space.gutter, end = Space.gutter, bottom = bottomRoom() + Space.lg),
            )
        }
    }
}

/** The ticket's glass with nothing on it. Its shadow falls outside of it, so what fades it must not draw it apart first ([CompositingStrategy.ModulateAlpha]). */
@Composable
internal fun BlankTicket(modifier: Modifier, stub: Dp) = Box(
    modifier.drawWithCache {
        val low = stub.toPx()
        val art = TicketArt(size, low, Offset(size.width / 2f, (size.height - low) / 2f), this)
        onDrawBehind { art.draw(this) }
    },
)

/** Read aloud when it changes to what has just been done. */
internal fun Modifier.saidOnce(done: Boolean): Modifier = semantics { if (done) liveRegion = LiveRegionMode.Polite }

/** What scrolls away goes out softly instead of being cut: under the page's top once it has moved, and over the buttons while more follows. */
private fun Modifier.fadedEdges(scroll: ScrollState): Modifier = graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }.drawWithContent {
    drawContent()
    val band = FADE.toPx()
    val gone = (scroll.value / band).coerceIn(0f, 1f)
    val left = if (scroll.maxValue == Int.MAX_VALUE) 0f else ((scroll.maxValue - scroll.value) / band).coerceIn(0f, 1f)
    if (gone > 0f) drawRect(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 1f - gone), Color.Black), 0f, band), size = Size(size.width, band), blendMode = BlendMode.DstIn)
    if (left > 0f) {
        val from = size.height - band
        drawRect(Brush.verticalGradient(listOf(Color.Black, Color.Black.copy(alpha = 1f - left)), from, size.height), Offset(0f, from), Size(size.width, band), blendMode = BlendMode.DstIn)
    }
}

@Composable
private fun bottomRoom(): Dp = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

/** The row that opens the field for another's code, for tests. */
internal const val ASK_TAG = "invite.ask"

/** How long «کپی شد» stays. */
private const val COPIED_MS = 2_000L
private const val BREATH_MS = 1_100
private val FADE = 32.dp

private object InviteLayout {
    val gap = 16.dp

    /** Under this height the ticket's code is drawn smaller, so all of the ticket is seen over the buttons. */
    val short = 640.dp
    val icon = 22.dp
    val row = 40.dp

    /** The ticket that waits, and the small one that keeps a word company. */
    val blank = 428.dp
    val smallWidth = 148.dp
    val smallHeight = 188.dp
    val smallStub = 52.dp
    const val SMALL_LEAN = -7f
}
