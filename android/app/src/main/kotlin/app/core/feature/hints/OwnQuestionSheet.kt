@file:OptIn(ExperimentalMaterial3Api::class)

package app.core.feature.hints

import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.core.R
import app.core.feature.card.CardLayout
import app.core.feature.card.tinted
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.TextState
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.HelperLine
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.SheetBody
import app.core.ui.components.TextAction
import app.core.ui.components.TextActionKind
import app.core.ui.components.reaching
import app.core.ui.icons.AppIcons
import app.core.ui.season.LocalSeason
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlinx.coroutines.flow.collectLatest

/**
 * The sheet of «سؤال شروع من». It opens with the question there is (or the
 * one just taken off), keeps what is written through everything the server
 * says, and closes by itself once it is saved, taken off or switched off:
 * [onDone] hears which.
 */
@Composable
internal fun OwnQuestionSheet(model: OwnQuestionModel, onDismiss: () -> Unit, onDone: (Done) -> Unit) {
    val ui by model.state.collectAsStateWithLifecycle()
    val told by rememberUpdatedState(onDone)
    // The system may have ended the app under the open sheet: it is there again, with what was typed, once the question
    // is read again, and not at all if it was switched off meanwhile.
    var open by remember { mutableStateOf(ui.read) }
    if (!open) {
        LaunchedEffect(ui.read, ui.done) {
            if (ui.read) open = true
            ui.done?.let {
                onDismiss()
                told(it)
            }
        }
        return
    }
    AppBottomSheet(
        onDismissRequest = {
            model.written()
            onDismiss()
        },
        dismissible = !ui.busy,
    ) {
        val close = LocalSheetClose.current
        LaunchedEffect(ui.done) { ui.done?.let { done -> close { told(done) } } }
        OwnQuestionForm(ui, onSave = model::save, onTakeOff = model::takeOff, onWritten = model::written)
    }
}

/**
 * What the sheet holds: the question on its card with its length, what is
 * wrong with it, questions to start from, «برش دار». The keyboard waits for a
 * tap, for it would lie on the questions to start from.
 */
@Composable
internal fun OwnQuestionForm(ui: OwnQuestionUi, onSave: (String) -> Unit, onTakeOff: () -> Unit, onWritten: () -> Unit) {
    val touch = rememberHaptics()
    val first = remember { ui.question?.text ?: ui.taken }
    var text by rememberSaveable(stateSaver = TextFieldValue.Saver) { mutableStateOf(TextFieldValue(first, TextRange(first.length))) }
    // What stood here when an idea took its place: a second tap on the idea brings it back.
    var before by rememberSaveable { mutableStateOf("") }
    val asked = asQuestion(text.text)
    val wrong = whatIsWrong(ui, asked)
    val season = LocalSeason.current
    val ideas = remember(season, ui.ideas, ui.maxLength) {
        (season?.questions.orEmpty() + ui.ideas).map(::asQuestion).filter { it.isNotEmpty() && lengthOf(it) <= ui.maxLength }.distinct().take(MAX_IDEAS)
    }
    SheetBody(
        title = brandString(R.string.opener_mine),
        // Over the keyboard of a small phone with large words the field needs its place.
        body = brandString(R.string.opener_why).takeIf { roomFor(lines = QuestionLayout.WITH_WHY) },
        action = brandString(R.string.edit_save),
        onAction = { onSave(text.text) },
        actionEnabled = ui.busy || ui.takes(text.text),
        actionLoading = ui.busy,
    ) {
        QuestionField(
            value = text,
            onValueChange = {
                if (it.text != text.text) onWritten()
                text = it
            },
            onEnter = { onSave(text.text) },
            length = lengthOf(asked),
            most = ui.maxLength,
            wrong = wrong,
            enabled = !ui.busy,
        )
        if (ideas.isNotEmpty()) {
            HelperLine(brandString(R.string.opener_ideas), Modifier.padding(top = Space.lg, bottom = Space.sm))
            HintRow(
                ideas,
                HintTones.onSheet(),
                onChoose = { idea ->
                    touch(Touch.Select)
                    val next = when {
                        idea == asked -> before
                        else -> idea.also { if (asked !in ideas) before = text.text }
                    }
                    text = TextFieldValue(next, TextRange(next.length))
                    onWritten()
                },
                // The row runs to the sheet's own edges.
                modifier = Modifier.reaching(Space.gutter),
                side = Space.gutter,
                chosen = asked,
                enabled = !ui.busy,
                use = brandString(R.string.opener_use),
            )
        }
        if (ui.question != null) {
            TextAction(brandString(R.string.opener_remove), onTakeOff, Modifier.padding(top = Space.sm), kind = TextActionKind.Destructive, enabled = !ui.busy)
        }
    }
}

/** What stands under the field in red: why [asked] was not taken, or cannot be. */
@Composable
private fun whatIsWrong(ui: OwnQuestionUi, asked: String): String? {
    val most = Numerals.format(ui.maxLength, screenLanguage())
    val mine = ui.question
    return when {
        ui.refusal == Refusal.Length || lengthOf(asked) > ui.maxLength -> brandString(R.string.opener_error_length, most)
        ui.refusal != null -> brandString(ui.refusal.words)
        mine?.status == TextState.Rejected && mine.text == asked -> declinedLine(mine.rejectReason)
        else -> null
    }
}

/**
 * The question while it is written, on the card others will read it on, and
 * under it how much of its room is used and what is [wrong] with it. It is
 * one line however many it takes: the keyboard's enter saves ([onEnter]),
 * and a line break that is pasted is a space. On a small phone and in large
 * words the sheet around it scrolls: the line that is written stays in sight,
 * and what is wrong comes into sight.
 */
@Composable
private fun QuestionField(
    value: TextFieldValue,
    onValueChange: (TextFieldValue) -> Unit,
    onEnter: () -> Unit,
    length: Int,
    most: Int,
    wrong: String?,
    enabled: Boolean,
) {
    val t = AppTheme.template
    val tint = t.tints.rose
    val shape = RoundedCornerShape(t.radii.xl)
    val language = screenLanguage()
    val name = brandString(R.string.opener_mine)
    val touched = remember { MutableInteractionSource() }
    val focused by touched.collectIsFocusedAsState()
    val sight = remember { BringIntoViewRequester() }
    val said = remember { BringIntoViewRequester() }
    var laid by remember { mutableStateOf<TextLayoutResult?>(null) }
    var high by remember { mutableIntStateOf(0) }
    if (focused) LineInSight(sight, value.selection.end, { laid }, { high })
    LaunchedEffect(wrong) { if (wrong != null) said.bringIntoView() }
    Column(Modifier.onSizeChanged { high = it.height }.bringIntoViewRequester(sight)) {
        BasicTextField(
            value = value,
            onValueChange = { next ->
                when {
                    next.text.length == value.text.length + 1 && next.text.any { it in BREAKS } -> onEnter()
                    else -> onValueChange(next.oneLine())
                }
            },
            enabled = enabled,
            textStyle = t.type.quote.copy(textDirection = TextDirection.Content, color = t.colors.text),
            cursorBrush = SolidColor(tint.ink),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { onEnter() }),
            onTextLayout = { laid = it },
            interactionSource = touched,
            modifier = Modifier
                .fillMaxWidth()
                .semantics {
                    contentDescription = name
                    if (wrong != null) error(wrong)
                },
            decorationBox = { words ->
                Box(
                    Modifier
                        .fillMaxWidth()
                        .tinted(tint, shape)
                        .then(if (wrong != null) Modifier.border(QuestionLayout.edge, t.colors.error, shape) else Modifier),
                ) {
                    Icon(
                        AppIcons.Quote,
                        contentDescription = null,
                        tint = tint.ink.copy(alpha = CardLayout.QUOTE_ALPHA),
                        modifier = Modifier.align(Alignment.BottomEnd).padding(QuestionLayout.quotePad).size(CardLayout.quote),
                    )
                    Column(Modifier.fillMaxWidth().padding(horizontal = CardLayout.pad, vertical = QuestionLayout.padV)) {
                        // As wide as the card, so that words of either direction start at their own side.
                        Box(Modifier.fillMaxWidth().heightIn(min = QuestionLayout.words), propagateMinConstraints = true) {
                            if (value.text.isEmpty()) Text(brandString(R.string.opener_hint), style = t.type.quote, color = tint.ink)
                            words()
                        }
                        Text(
                            brandString(R.string.opener_count, Numerals.format(length, language), Numerals.format(most, language)),
                            style = t.type.caption,
                            color = if (length > most) t.colors.error else t.colors.text2,
                            modifier = Modifier.padding(top = Space.sm),
                        )
                    }
                }
            },
        )
        if (wrong != null) HelperLine(wrong, Modifier.bringIntoViewRequester(said).padding(top = Space.sm), error = true)
    }
}

/**
 * Keeps the line of the caret, at [end] in the text as it is [laid] out, in what is seen of the sheet around the field:
 * while it is written, and once the keyboard is up. By itself a field shows it only as it is tapped. All that stands under
 * the last line belongs to it, down to the end of the field at [high]: how long the question is, and what is wrong with it.
 */
@Composable
private fun LineInSight(sight: BringIntoViewRequester, end: Int, laid: () -> TextLayoutResult?, high: () -> Int) {
    val density = LocalDensity.current
    val keyboard = WindowInsets.ime
    val caret by rememberUpdatedState(end)
    LaunchedEffect(sight, density, keyboard) {
        snapshotFlow { Written(laid(), caret, high(), keyboard.getBottom(density)) }.collectLatest { now ->
            // How much is seen of the sheet then is known once the next frame is laid out.
            withFrameNanos {}
            val text = now.text ?: return@collectLatest
            val at = now.caret.coerceAtMost(text.layoutInput.text.length)
            val line = text.getCursorRect(at).translate(0f, with(density) { QuestionLayout.padV.toPx() })
            val last = text.getLineForOffset(at) == text.lineCount - 1
            // Half of the last line is enough to ask for: the scroll keeps more than that free around what asks. In large words
            // over a keyboard there is room for the line and what is said under it, and for no more.
            sight.bringIntoView(if (last) line.copy(top = line.center.y, bottom = now.high.toFloat()) else line)
        }
    }
}

/** Everything that moves the line that is written, or the room it is seen in. */
private data class Written(val text: TextLayoutResult?, val caret: Int, val high: Int, val keyboard: Int)

/** Every line break a space, one for one, so the cursor stays where it is; of a pasted page only its beginning. */
private fun TextFieldValue.oneLine(): TextFieldValue = when {
    text.length > MOST_TYPED -> copy(text = text.take(if (text[MOST_TYPED - 1].isHighSurrogate()) MOST_TYPED - 1 else MOST_TYPED)).oneLine()
    text.none { it in BREAKS } -> this
    else -> copy(text = String(CharArray(text.length) { if (text[it] in BREAKS) ' ' else text[it] }))
}

private val BREAKS = setOf('\n', '\r', '\u0085', '\u2028', '\u2029')

/** Longer than any question may be, so that one that is too long is seen and shortened, not cut unasked. */
private const val MOST_TYPED = 400

/** How many ideas stand under the field, the season's first. */
private const val MAX_IDEAS = 6

private object QuestionLayout {
    /** How many lines have to fit for the line under the title to stay. */
    const val WITH_WHY = 6
    val padV = 16.dp
    val words = 64.dp
    val quotePad = 14.dp
    val edge = 1.5.dp
}
