package app.core.feature.onboarding

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.controls.AppControls
import app.core.controls.rememberControl
import app.core.feature.card.CardLayout
import app.core.feature.card.of
import app.core.feature.card.tinted
import app.core.feature.profile.EditMark
import app.core.feature.profile.InviteCard
import app.core.feature.profile.littleRoom
import app.core.feature.profile.ownTints
import app.core.feature.profile.pressable
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.PromptDef
import app.core.ui.components.AppBottomSheet
import app.core.ui.components.FoldingRows
import app.core.ui.components.LocalSheetClose
import app.core.ui.components.PrimaryButton
import app.core.ui.components.SheetBody
import app.core.ui.components.overhangingTarget
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Tint
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics

/** What the pick sheet is for: another question, or a different one in place of [promptId]. */
private sealed interface Picking {
    data object Add : Picking
    data class Change(val promptId: Int) : Picking
}

/** An open pick sheet, kept across a configuration change: the question it replaces, or [ADD_SAVED] for another one. */
private val PickingSaver = Saver<Picking?, Int>(
    save = { picking ->
        when (picking) {
            null -> null
            Picking.Add -> ADD_SAVED
            is Picking.Change -> picking.promptId
        }
    },
    restore = { if (it == ADD_SAVED) Picking.Add else Picking.Change(it) },
)

private const val ADD_SAVED = Int.MIN_VALUE

/** A row of the step: a question they [took], to write under, or one that stands ready to be. */
private data class QuestionRow(val id: Int, val took: Boolean)

/**
 * A few answered questions, each on the card it will have on their page: a
 * tap writes in it. With none yet the catalogue's first ones stand ready,
 * with an example under each, and a tap on one starts; all of them are
 * behind «یه سؤال دیگه» while there is room. «رد شو» at the top passes it,
 * unless the panel wants an answer of everybody (and there is a question).
 */
@Composable
fun PromptsStep(state: OnboardingUiState, model: OnboardingViewModel, chrome: StepChrome) {
    val catalog = state.config?.catalog?.prompts.orEmpty().filter { it.category != "voice" }
    val max = state.config?.limits?.promptsMax ?: 3
    val ready = rememberControl(AppControls.AnswersReady)
    val passable = rememberControl(AppControls.AnswersSkip) || catalog.isEmpty()
    var picking by rememberSaveable(stateSaver = PickingSaver) { mutableStateOf<Picking?>(null) }
    var writing by rememberSaveable { mutableStateOf<Int?>(null) }
    OnboardingPage(
        chrome = chrome,
        title = brandString(R.string.onboarding_prompts_title),
        opening = StepOpening(brandString(R.string.onboarding_prompts_kicker), R.drawable.signup_prompts),
        subtitle = brandString(if (passable) R.string.onboarding_prompts_max else R.string.onboarding_prompts_least, Numerals.format(max, screenLanguage())),
        onSkip = if (passable) ({ model.submitPrompts(skip = true) }) else null,
        error = stepErrorText(state.error),
        actions = {
            PrimaryButton(
                brandString(R.string.onboarding_continue),
                { model.submitPrompts() },
                enabled = state.prompts.any { it.answer.isNotBlank() },
                loading = state.busy,
            )
        },
    ) {
        val questions = catalog.associateBy { it.id }
        val taken = state.prompts.filter { it.promptId in questions }
        val rows = taken.map { QuestionRow(it.promptId, took = true) }.ifEmpty { catalog.take(ready).map { QuestionRow(it.id, took = false) } }
        val tints = ownTints(state.intention, voice = false, written = max)
        Gap(OnboardingLayout.cardsTop)
        FoldingRows(rows, id = { it.id }) { row, first, _ ->
            val question = questions[row.id] ?: return@FoldingRows
            // One that folds away still says what it said.
            val answer = last(taken.withIndex().firstOrNull { it.value.promptId == row.id }).takeIf { row.took }
            Box(Modifier.padding(top = if (first) 0.dp else OnboardingLayout.cardGap)) {
                if (answer != null) {
                    PromptCard(
                        question = question,
                        answer = answer.value.answer,
                        tint = turning(AppTheme.template.tints.of(tints[answer.index % tints.size])),
                        writing = writing == row.id,
                        onWrite = { writing = row.id },
                        onAnswer = { model.promptAnswered(row.id, it) },
                        onChange = { picking = Picking.Change(row.id) },
                        onRemove = { model.promptRemoved(row.id) },
                    )
                } else {
                    QuestionCard(question) {
                        model.promptAdded(row.id)
                        writing = row.id
                    }
                }
            }
        }
        if (taken.size < max && catalog.size > taken.size) {
            InviteCard(brandString(R.string.onboarding_prompts_add), AppIcons.Plus, Modifier.fillMaxWidth().padding(top = OnboardingLayout.cardGap)) {
                // Another question: the one being written is done with.
                writing = null
                picking = Picking.Add
            }
        }
    }

    val open = picking ?: return
    val current = (open as? Picking.Change)?.promptId
    PromptPickSheet(
        catalog = catalog,
        answered = state.prompts.map { it.promptId }.toSet() - setOfNotNull(current),
        current = current,
        onPick = { id ->
            when (open) {
                Picking.Add -> model.promptAdded(id)
                is Picking.Change -> model.promptReplaced(open.promptId, id)
            }
            writing = id
        },
        onDismiss = { picking = null },
    )
}

/** [value], or the last one there was. */
@Composable
private fun <T : Any> last(value: T?): T? {
    val held = remember { mutableListOf<T>() }
    if (value != null) held.apply { clear() } += value
    return held.firstOrNull()
}

/** [tint], turning from the one before it: a card that moves up a place takes that place's colour. */
@Composable
private fun turning(tint: Tint): Tint {
    val how = tween<Color>(if (LocalReducedMotion.current) 0 else Motion.MEDIUM_MS)
    val fill by animateColorAsState(tint.fill, how, label = "fill")
    val ink by animateColorAsState(tint.ink, how, label = "ink")
    return Tint(fill, ink)
}

/**
 * One question and its answer on the card it will have on their page. A tap
 * writes in it: the words stay where they stand and take the cursor, the
 * card a ring in its own colour, «عوض کن» (another question in this one's
 * place), «حذف» and, near the limit, how much room is left. It grows with
 * what is written.
 */
@Composable
private fun PromptCard(
    question: PromptDef,
    answer: String,
    tint: Tint,
    writing: Boolean,
    onWrite: () -> Unit,
    onAnswer: (String) -> Unit,
    onChange: () -> Unit,
    onRemove: () -> Unit,
) {
    val t = AppTheme.template
    val still = LocalReducedMotion.current
    val change = brandString(R.string.onboarding_prompts_change)
    val remove = brandString(R.string.onboarding_prompts_remove, question.text)
    val ring = animateFloatAsState(if (writing) 1f else 0f, tween(if (still) 0 else Motion.SHORT_MS), label = "writing")
    val read = Modifier.pressable(onWrite).semantics {
        customActions = listOf(
            CustomAccessibilityAction(change) { onChange(); true },
            CustomAccessibilityAction(remove) { onRemove(); true },
        )
    }
    Box(
        Modifier
            .fillMaxWidth()
            .then(if (writing) Modifier else read)
            .tinted(tint, RoundedCornerShape(t.radii.xl))
            .ring(tint.ink, t.radii.xl, ring::value)
            .then(if (still) Modifier else Modifier.animateContentSize(spring(dampingRatio = 0.9f, stiffness = 700f))),
    ) {
        Icon(
            AppIcons.Quote,
            contentDescription = null,
            tint = tint.ink.copy(alpha = CardLayout.QUOTE_ALPHA),
            modifier = Modifier.align(Alignment.BottomEnd).padding(end = PromptLayout.quoteEnd, bottom = PromptLayout.quoteBottom).size(CardLayout.quote),
        )
        Column(Modifier.fillMaxWidth().padding(CardLayout.pad)) {
            Row(Modifier.fillMaxWidth().heightIn(min = PromptLayout.mark), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PromptLayout.gap)) {
                Text(question.text, style = t.type.section, color = tint.ink, modifier = Modifier.weight(1f))
                if (writing) CardLink(change, change, tint, onChange) else EditMark(tint.ink)
            }
            val example = AnswerExample.of(question.text)?.words() ?: brandString(R.string.edit_answer_placeholder)
            if (writing) Writing(answer, example, tint, onAnswer) else Text(answer.ifBlank { example }, style = answerType(), color = if (answer.isBlank()) t.colors.text2 else t.colors.text)
            if (writing) Foot(answer.length, tint, remove, onRemove)
        }
    }
}

/** What they write, read as it will be on their page: large, light, and each text in its own direction. */
@Composable
private fun answerType() = AppTheme.template.type.quote.copy(textDirection = TextDirection.Content)

/** The answer as a field, the cursor after what is there already, with [example] in grey until there is something; the keyboard comes with it. */
@Composable
private fun Writing(answer: String, example: String, tint: Tint, onAnswer: (String) -> Unit) {
    val t = AppTheme.template
    val label = brandString(R.string.onboarding_prompts_answer)
    val focus = remember { FocusRequester() }
    LaunchedEffect(focus) { focus.requestFocus() }
    var typed by remember { mutableStateOf(TextFieldValue(answer, TextRange(answer.length))) }
    BasicTextField(
        // What is kept of the words, the cursor where it was put: a full answer can still be written in the middle of.
        value = typed.copy(text = answer),
        onValueChange = {
            typed = it
            if (it.text != answer) onAnswer(it.text)
        },
        textStyle = answerType().copy(color = t.colors.text),
        cursorBrush = SolidColor(tint.ink),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        modifier = Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = label },
        decorationBox = { words ->
            Box {
                if (answer.isEmpty()) Text(example, style = answerType(), color = t.colors.text2)
                words()
            }
        },
    )
}

/** Under what is written: «حذف», and how much room is left once there is little of it. */
@Composable
private fun Foot(length: Int, tint: Tint, remove: String, onRemove: () -> Unit) {
    val t = AppTheme.template
    val language = screenLanguage()
    Row(Modifier.fillMaxWidth().padding(top = PromptLayout.footTop), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { CardLink(brandString(R.string.edit_remove), remove, tint, onRemove) }
        if (littleRoom(length, OnboardingViewModel.PROMPT_MAX)) {
            Text(
                brandString(R.string.onboarding_prompts_count, Numerals.format(length, language), Numerals.format(OnboardingViewModel.PROMPT_MAX, language)),
                style = t.type.caption,
                color = if (length > OnboardingViewModel.PROMPT_MAX) t.colors.error else t.colors.text2,
            )
        }
    }
}

/** A word on a card that does something to it, in the card's own colour; [label] is what TalkBack says it does. */
@Composable
private fun CardLink(text: String, label: String, tint: Tint, onClick: () -> Unit) =
    Text(text, style = AppTheme.template.type.link, color = tint.ink, maxLines = 1, modifier = Modifier.overhangingTarget(onClick, onClickLabel = label))

/** A ring just inside the card's edge, as strong as it is [shown] (0..1, read while drawing). */
private fun Modifier.ring(color: Color, corner: Dp, shown: () -> Float): Modifier = drawWithCache {
    val line = PromptLayout.ring.toPx()
    val radius = CornerRadius(corner.toPx() - line / 2f)
    onDrawWithContent {
        drawContent()
        drawRoundRect(color, Offset(line / 2f, line / 2f), Size(size.width - line, size.height - line), radius, alpha = shown(), style = Stroke(line))
    }
}

/**
 * A question and, in grey, how somebody could answer it; a tap takes it. The
 * one that is there [now] has the accent, and one with an answer already
 * only says so.
 */
@Composable
private fun QuestionCard(question: PromptDef, now: Boolean = false, answered: Boolean = false, onTake: () -> Unit) {
    val t = AppTheme.template
    val haptics = rememberHaptics()
    val touch = remember { MutableInteractionSource() }
    val take = Modifier.clickable(touch, LocalIndication.current, role = Role.Button) {
        haptics(Touch.Select)
        onTake()
    }
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = PromptLayout.question)
            .answerCard(now, touch)
            .then(if (answered) Modifier.semantics(mergeDescendants = true) { } else take)
            .padding(horizontal = PromptLayout.questionPadX, vertical = PromptLayout.questionPadY),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PromptLayout.gap),
    ) {
        Column(Modifier.weight(1f)) {
            Text(question.text, style = t.type.bodyStrong, color = if (answered) t.colors.text3 else t.colors.text)
            val under = if (answered) brandString(R.string.onboarding_prompts_answered) else AnswerExample.of(question.text)?.words()
            if (under != null) Text(under, style = t.type.bodySm, color = t.colors.text3)
        }
        if (answered || now) Icon(AppIcons.Check, contentDescription = null, tint = if (now) t.colors.primary else t.colors.text3, modifier = Modifier.size(PromptLayout.check))
    }
}

/**
 * «یه سؤال انتخاب کن»: the catalogue's questions as cards, each with an
 * example, the answered ones last. A tap takes one and the sheet leaves with
 * it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PromptPickSheet(catalog: List<PromptDef>, answered: Set<Int>, current: Int?, onPick: (Int) -> Unit, onDismiss: () -> Unit) {
    val (done, open) = catalog.partition { it.id in answered }
    AppBottomSheet(onDismissRequest = onDismiss) {
        val close = LocalSheetClose.current
        SheetBody(title = brandString(R.string.onboarding_prompts_pick)) {
            Column(verticalArrangement = Arrangement.spacedBy(OnboardingLayout.optionGap)) {
                for (question in open) QuestionCard(question, now = question.id == current) { close { onPick(question.id) } }
                for (question in done) QuestionCard(question, answered = true) {}
            }
        }
    }
}

private object PromptLayout {
    val gap = 12.dp
    val ring = 2.dp

    /** The pencil's disc: the question's line is as high while it is written under, so nothing moves. */
    val mark = 36.dp

    /** Under the pencil and clear of it, on an answer of one line too. */
    val quoteEnd = 11.dp
    val quoteBottom = 2.dp
    val footTop = 14.dp

    val question = 64.dp
    val questionPadX = 18.dp
    val questionPadY = 14.dp
    val check = 20.dp
}
