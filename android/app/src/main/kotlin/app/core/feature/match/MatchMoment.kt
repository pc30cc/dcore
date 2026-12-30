package app.core.feature.match

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.core.R
import app.core.feature.card.isolate
import app.core.feature.requests.WriteCapsule
import app.core.feature.requests.paperInk
import app.core.i18n.brandString
import app.core.model.Id
import app.core.model.ProfileCard
import app.core.ui.components.ChipRow
import app.core.ui.components.DialogMotion
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.aurora
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.DialogBarIcons
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics

/**
 * Hands a new match's first message to the chat (its outbox delivers it).
 * The main screen provides the real one; where none is provided (a screen
 * test, a preview) the match moment shows no composer, so nothing can look
 * sent while it was not.
 */
fun interface MatchMessages {
    fun send(conversationId: Id, text: String)

    /** The two met: what the card says of [their] is known to the empty thread from now on, without reading the profile again (a read is a visit they hear about). */
    fun met(their: ProfileCard) = Unit
}

val LocalMatchMessages = staticCompositionLocalOf<MatchMessages?> { null }

/**
 * The match moment, above everything (the tab bar included). [openers] are
 * first messages to offer ([matchOpeners] builds them from the profile).
 */
@Composable
fun MatchMomentDialog(
    their: ProfileCard,
    myPhoto: MatchPhoto?,
    onSendMessage: () -> Unit,
    onDismiss: () -> Unit,
    conversationId: Id? = null,
    openers: List<String> = emptyList(),
) {
    val messages by rememberUpdatedState(LocalMatchMessages.current)
    LaunchedEffect(their.id) { messages?.met(their) }
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        // The page only fades over what was there; what moves on it is its own.
        DialogMotion(R.style.Motion_Dialog_Calm)
        DialogBarIcons(onDark = true)
        MatchMoment(their, myPhoto, onSendMessage, onDismiss, conversationId = conversationId, openers = openers)
    }
}

/**
 * The happiest second of the app, the same page in every template: on the
 * festive ground, with both photos melted into it, two portraits fly in from
 * their sides (mine on the left, theirs on the right) and meet; the heart
 * lands on their seam with one ring of light and a burst of hearts
 * ([MatchPortraits]). Under them «تو و … مچ شدین!», one true line about the
 * two ([shared]), the [openers] (tapping one puts it in the capsule; only
 * the send sends), the white capsule and, quietly, «بعداً». Where each of
 * them lies, with the keyboard too, is [MatchBoard]'s. A reader who asked
 * for less motion gets the finished picture at once.
 *
 * Send hands the text to [LocalMatchMessages] for [conversationId] and then
 * calls [onSendMessage] (the thread opens). Without a [conversationId] (the
 * server left the conversation out) or a sender, nothing could be sent, so
 * there is no capsule and there are no openers.
 */
@Composable
fun MatchMoment(
    their: ProfileCard,
    myPhoto: MatchPhoto?,
    onSendMessage: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    conversationId: Id? = null,
    openers: List<String> = emptyList(),
    shared: String? = sharedLine(their),
) {
    val messages = LocalMatchMessages.current
    val touch = rememberHaptics()
    val show = rememberMatchShow()
    var text by rememberSaveable { mutableStateOf("") }
    val canSend = conversationId != null && messages != null
    val send = {
        val body = text.trim()
        if (body.isNotEmpty() && conversationId != null && messages != null) {
            touch(Touch.Tap)
            messages.send(conversationId, body)
            onSendMessage()
        }
    }
    val announcement = brandString(R.string.match_announcement, their.name)
    val hers = their.photos.firstOrNull()?.let { MatchPhoto.Remote(it) }
    Box(modifier.fillMaxSize().aurora().semantics { paneTitle = announcement }) {
        MatchGround(myPhoto, hers)
        MatchBoard(
            portraits = { MatchPortraits(myPhoto, hers, show) },
            title = { Title(their.name, Modifier.arrives(show, MatchShow.TITLE)) },
            line = { if (shared != null) SharedWords(shared, Modifier.arrives(show, MatchShow.LINE)) },
            openers = {
                if (canSend && openers.isNotEmpty()) {
                    Openers(openers, chosen = text, Modifier.arrives(show, MatchShow.OPENERS)) {
                        touch(Touch.Select)
                        text = it
                    }
                }
            },
            write = {
                if (canSend) {
                    WriteCapsule(
                        text,
                        { text = it },
                        send,
                        placeholder = brandString(R.string.match_composer),
                        sendLabel = brandString(R.string.match_send),
                        modifier = Modifier.arrives(show, MatchShow.WRITE),
                    )
                }
            },
            later = { Later(onDismiss, Modifier.arrives(show, MatchShow.LATER)) },
            modifier = Modifier.fillMaxSize(),
        )
        val status = maxOf(WindowInsets.statusBars.asPaddingValues().calculateTopPadding(), MomentLayout.statusBar)
        // At the start, as the full profile's close: the right in Persian, the left in English.
        CloseGlass(onDismiss, Modifier.align(Alignment.TopStart).padding(top = status + MomentLayout.closeTop, start = MomentLayout.closeSide))
    }
}

/** Rises into its place and appears, in its turn ([MatchShow.part]). */
private fun Modifier.arrives(show: MatchShow, part: Int): Modifier = graphicsLayer {
    val v = show.part(part)
    alpha = v
    translationY = (1f - v) * MomentLayout.rise.toPx()
}

/**
 * «تو و مهسا مچ شدین!» on one line, a little smaller for a long name; when
 * even that is too long, on two. The dialog's pane title already announces
 * the match, so this is a heading and nothing more.
 */
@Composable
private fun Title(name: String, modifier: Modifier) {
    val t = AppTheme.template
    val words = brandString(R.string.match_title, isolate(shownName(name)))
    var two by remember(words, t) { mutableStateOf(false) }
    val style = t.type.display.copy(color = t.colors.onPhoto, textAlign = TextAlign.Center, lineHeight = MomentLayout.TITLE_LINE.em)
    BasicText(
        words,
        style = style,
        maxLines = if (two) 2 else 1,
        softWrap = two,
        overflow = TextOverflow.Ellipsis,
        autoSize = TextAutoSize.StepBased(minFontSize = (if (two) MomentLayout.TITLE_LEAST else MomentLayout.TITLE_ONE_LINE).sp, maxFontSize = style.fontSize, stepSize = 1.sp),
        onTextLayout = { if (!two && it.hasVisualOverflow) two = true },
        modifier = modifier.semantics { heading() },
    )
}

/** The name as the title can carry it: a very long one is cut, after a whole word where it can be, so the words after it are never lost. */
private fun shownName(name: String): String {
    val whole = name.trim()
    if (whole.length <= NAME_MAX) return whole
    val cut = whole.take(NAME_MAX - 1).trimEnd(Char::isHighSurrogate)
    return cut.take(cut.lastIndexOf(' ').takeIf { it >= NAME_MAX / 2 } ?: cut.length).trimEnd() + "…"
}

@Composable
private fun SharedWords(words: String, modifier: Modifier) {
    val t = AppTheme.template
    Text(words, style = t.type.bodyLg.copy(lineBreak = LineBreak.Heading), color = t.colors.onPhoto, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = modifier)
}

/**
 * The openers: centred, on as many rows as they need, on a tall page; one
 * row that scrolls sideways where every row would come out of the photos (a
 * short or turned phone, large text).
 */
@Composable
private fun Openers(openers: List<String>, chosen: String, modifier: Modifier, onChoose: (String) -> Unit) {
    val density = LocalDensity.current
    val window = LocalWindowInfo.current.containerSize
    val tall = with(density) { window.height.toDp() } >= MomentLayout.tall && window.height > window.width && density.fontScale <= MomentLayout.PLAIN_TEXT
    val chips: @Composable () -> Unit = { openers.forEach { opener -> OpenerChip(opener, opener == chosen) { onChoose(opener) } } }
    if (tall) {
        ChipRow(modifier.padding(horizontal = MomentLayout.gutter), centered = true, content = chips)
    } else {
        Row(
            modifier.horizontalScroll(rememberScrollState()).padding(horizontal = MomentLayout.gutter),
            horizontalArrangement = Arrangement.spacedBy(MomentLayout.chipGap),
        ) { chips() }
    }
}

/**
 * One opener: clear glass, 44 dp to see in a 48 dp target that takes the
 * tap. The one in the capsule now is white, so it is plain where its words
 * went.
 */
@Composable
private fun OpenerChip(text: String, chosen: Boolean, onClick: () -> Unit) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(t.radii.chip)
    val interaction = remember { MutableInteractionSource() }
    Box(
        Modifier
            .heightIn(min = MomentLayout.chipTarget)
            .clickable(interactionSource = interaction, indication = null, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        GlassBox(shape, if (chosen) MomentLayout.ChosenGlass else MomentLayout.ChipGlass, Modifier.heightIn(min = MomentLayout.chip)) {
            Box(
                Modifier.clip(shape).indication(interaction, ripple(color = Color.White)).heightIn(min = MomentLayout.chip).padding(horizontal = MomentLayout.chipPadding, vertical = MomentLayout.chipPadV),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text,
                    style = t.type.labelSm.copy(textDirection = TextDirection.Content),
                    color = if (chosen) paperInk().primary else t.colors.onPhoto,
                    textAlign = TextAlign.Center,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = MomentLayout.chipWords),
                )
            }
        }
    }
}

/** «بعداً»: quiet white words in a 48 dp target. */
@Composable
private fun Later(onClick: () -> Unit, modifier: Modifier) {
    val t = AppTheme.template
    Box(
        modifier
            .heightIn(min = MomentLayout.chipTarget)
            .widthIn(min = MomentLayout.laterWidth)
            .clip(CircleShape)
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = ripple(color = Color.White), role = Role.Button, onClick = onClick)
            .padding(horizontal = MomentLayout.chipPadding),
        contentAlignment = Alignment.Center,
    ) {
        Text(brandString(R.string.match_later), style = t.type.link, color = t.colors.onPhoto, maxLines = 1)
    }
}

/** The close: the disc every photo's buttons are, readable where a corner of a card comes under it on a small phone. */
@Composable
private fun CloseGlass(onClick: () -> Unit, modifier: Modifier) {
    val label = brandString(R.string.action_close)
    Box(
        modifier
            .heightIn(min = MomentLayout.chipTarget)
            .widthIn(min = MomentLayout.chipTarget)
            .clip(CircleShape)
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = ripple(color = Color.White), role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        GlassBox(CircleShape, GlassStyle.photoChip(), Modifier.heightIn(min = MomentLayout.close).widthIn(min = MomentLayout.close)) {
            Icon(AppIcons.Close, contentDescription = null, tint = AppTheme.template.colors.onPhoto, modifier = Modifier.padding(MomentLayout.closeInset).heightIn(max = MomentLayout.closeIcon))
        }
    }
}

private const val NAME_MAX = 18

private object MomentLayout {
    val statusBar = 32.dp
    val gutter = 20.dp
    /** How far the words come from below their places. */
    val rise = 26.dp
    const val TITLE_LINE = 1.42f
    /** The title's smallest size on one line, and when it may take two. */
    const val TITLE_ONE_LINE = 24
    const val TITLE_LEAST = 22

    /** From this tall on, and with text up to this large, the openers may take several rows. */
    val tall = 720.dp
    const val PLAIN_TEXT = 1.2f
    val chip = 44.dp
    val chipTarget = 48.dp
    val chipGap = 8.dp
    val chipPadding = 16.dp
    val chipPadV = 8.dp
    val chipWords = 300.dp
    val laterWidth = 96.dp
    val close = 40.dp
    val closeIcon = 20.dp
    val closeInset = 10.dp
    /** The close's 48 dp target from the status bar and from the side. */
    val closeTop = 4.dp
    val closeSide = 10.dp

    /** What lies under it is already soft, so this glass only lightens it and catches the light on its edge. */
    val ChipGlass = Color.White.copy(alpha = 0.17f).let { GlassStyle(fill = it, fallback = it, blur = 0.dp, stroke = Color.White.copy(alpha = 0.34f)) }
    val ChosenGlass = Color.White.let { GlassStyle(fill = it, fallback = it, blur = 0.dp) }
}
