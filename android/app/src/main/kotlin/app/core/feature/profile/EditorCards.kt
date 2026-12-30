package app.core.feature.profile

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.feature.card.PlaySign
import app.core.feature.card.QuoteCard
import app.core.feature.card.VoiceFrame
import app.core.feature.card.aboutType
import app.core.feature.card.goalTint
import app.core.feature.card.intentionLabel
import app.core.feature.card.of
import app.core.feature.card.rememberWave
import app.core.feature.card.tinted
import app.core.feature.onboarding.AnswerFaces
import app.core.i18n.Numerals
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.Catalog
import app.core.model.Gender
import app.core.model.Intention
import app.core.ui.components.PILL_FONT_SCALE_MAX
import app.core.ui.components.pressScale
import app.core.ui.components.templateCard
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Tint

/** A card that is a button: it gives a little under the finger. [label] is what TalkBack says a tap does. */
@Composable
internal fun Modifier.pressable(onClick: () -> Unit, label: String? = null): Modifier {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale = pressScale(pressed)
    return graphicsLayer {
        scaleX = scale.value
        scaleY = scale.value
    }.clickable(interactionSource = interaction, indication = null, onClickLabel = label, role = Role.Button, onClick = onClick)
}

/** What a part of the editor holds, how much of it is there across from it ([end]), and under it the one thing to know. */
@Composable
internal fun EditorHeading(text: String, end: String? = null, note: String? = null) {
    val t = AppTheme.template
    Column(Modifier.fillMaxWidth().padding(top = EditorLayout.partTop, bottom = EditorLayout.partBottom).semantics(mergeDescendants = true) { heading() }) {
        Row(horizontalArrangement = Arrangement.spacedBy(EditorLayout.gap), verticalAlignment = Alignment.CenterVertically) {
            Text(text, style = t.type.h2, color = t.colors.text, modifier = Modifier.weight(1f))
            if (end != null) Text(end, style = t.type.section, color = t.colors.text2)
        }
        if (note != null) Text(note, style = t.type.bodySm, color = t.colors.text2, modifier = Modifier.padding(top = EditorLayout.noteTop))
    }
}

/**
 * How complete the page is and the one step that adds the most to it: a tap
 * goes and does it ([onStep]). With nothing left the ring is full and says
 * so.
 */
@Composable
internal fun CompletionCard(percent: Int, step: NextStep?, onStep: (() -> Unit)?, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val tint = t.tints.violet
    val left = step?.takeIf { percent < WHOLE && onStep != null }
    val language = screenLanguage()
    Row(
        modifier
            .fillMaxWidth()
            .then(if (left != null && onStep != null) Modifier.pressable(onStep) else Modifier.semantics(mergeDescendants = true) { })
            .tinted(tint, RoundedCornerShape(t.radii.xl))
            .padding(horizontal = EditorLayout.pad, vertical = EditorLayout.pad),
        horizontalArrangement = Arrangement.spacedBy(EditorLayout.pad),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CompletionRing(percent)
        Column(Modifier.weight(1f)) {
            Text(if (left != null) nextStepTitle(left.kind) else brandString(if (percent >= WHOLE) R.string.edit_complete else R.string.me_complete), style = t.type.h3, color = t.colors.text)
            Text(
                if (left != null) brandString(R.string.edit_next_step, nextStepShare(percent, left, language)) else brandString(R.string.me_complete_why),
                style = t.type.bodySm,
                color = tint.ink,
                modifier = Modifier.padding(top = EditorLayout.lineGap),
            )
        }
        if (left != null) Icon(AppIcons.ChevronEnd, contentDescription = null, tint = tint.ink, modifier = Modifier.size(EditorLayout.chevron))
    }
}

/** The share as a ring that closes; it moves only when the share does. */
@Composable
private fun CompletionRing(percent: Int) {
    val t = AppTheme.template
    val shown = animateFloatAsState(percent.coerceIn(0, WHOLE) / WHOLE.toFloat(), if (LocalReducedMotion.current) snap() else spring(dampingRatio = 0.8f, stiffness = 90f), label = "complete")
    val share = Numerals.percent(percent, screenLanguage())
    val said = brandString(R.string.home_complete, share)
    val fill = t.paints.progressFill
    val ground = t.colors.bg
    val density = LocalDensity.current
    Box(Modifier.size(EditorLayout.ring).clearAndSetSemantics { contentDescription = said }, contentAlignment = Alignment.Center) {
        Canvas(Modifier.matchParentSize()) {
            val line = EditorLayout.ringLine.toPx()
            val box = Size(size.width - line, size.height - line)
            val at = Offset(line / 2f, line / 2f)
            drawArc(ground, 0f, 360f, useCenter = false, topLeft = at, size = box, style = Stroke(line))
            drawArc(fill, -90f, 360f * shown.value, useCenter = false, topLeft = at, size = box, style = Stroke(line, cap = StrokeCap.Round))
        }
        if (percent >= WHOLE) {
            Icon(AppIcons.CheckBold, contentDescription = null, tint = t.tints.violet.ink, modifier = Modifier.size(EditorLayout.ringCheck))
        } else {
            CompositionLocalProvider(LocalDensity provides Density(density.density, minOf(density.fontScale, PILL_FONT_SCALE_MAX))) {
                // On its own the Persian sign would stand before its number; the mark keeps it after, as in a sentence.
                Text(share.replace("٪", "\u200F٪"), style = t.type.h3, color = t.colors.text, maxLines = 1)
            }
        }
    }
}

/** Two cards side by side, as high as the higher one; one under the other where the phone or the type leaves them less than [room]. */
@Composable
internal fun PairOfCards(room: Float = EditorLayout.TWO_CARDS, first: @Composable (Modifier) -> Unit, second: @Composable (Modifier) -> Unit) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        if (roomForTwo(maxWidth.value, LocalDensity.current.fontScale, room)) {
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(EditorLayout.gap)) {
                first(Modifier.weight(1f).fillMaxHeight())
                second(Modifier.weight(1f).fillMaxHeight())
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(EditorLayout.gap)) {
                first(Modifier.fillMaxWidth())
                second(Modifier.fillMaxWidth())
            }
        }
    }
}

/** Whether two cards that need [room] dp together fit side by side in [width] dp with type [scale] times as large. */
internal fun roomForTwo(width: Float, scale: Float, room: Float = EditorLayout.TWO_CARDS): Boolean = width / scale >= room

/** What everything starts from: what they look for, and whom they want to meet. */
@Composable
internal fun ChoiceCards(intention: Intention?, meets: Set<Gender>, catalog: Catalog, onGoal: () -> Unit, onMeets: () -> Unit) {
    val t = AppTheme.template
    val goal = intention?.takeIf { it != Intention.Unknown }
    val whom = Meets.of(meets)
    PairOfCards(
        first = { modifier ->
            val tint = t.tints.of(goalTint(goal ?: Intention.Unknown))
            ChoiceCard(brandString(R.string.onboarding_goal_title), intentionLabel(goal, catalog), tint, onGoal, modifier) { GoalSign(goal, onTint = true) }
        },
        second = { modifier ->
            ChoiceCard(brandString(R.string.edit_meets), whom?.let { brandString(it.label) }, t.tints.violet, onMeets, modifier) {
                (whom ?: Meets.Everyone).let { AnswerFaces(it.face, it.second) }
            }
        },
    )
}

@Composable
private fun ChoiceCard(label: String, answer: String?, tint: Tint, onClick: () -> Unit, modifier: Modifier, lead: @Composable () -> Unit) {
    val t = AppTheme.template
    Column(modifier.pressable(onClick).tinted(tint, RoundedCornerShape(t.radii.xl)).padding(EditorLayout.pad)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { lead() }
            EditMark(tint.ink)
        }
        // The words stand on the card's own foot, however high the card beside it is.
        Spacer(Modifier.weight(1f, fill = false).heightIn(min = EditorLayout.pad))
        Text(label, style = t.type.section, color = tint.ink)
        Text(answer ?: brandString(R.string.edit_choose), style = t.type.h2, color = if (answer != null) t.colors.text else t.colors.primary, modifier = Modifier.padding(top = EditorLayout.lineGap))
    }
}

/** «ویرایش», where the page has its heart: this card's words can be changed. */
@Composable
internal fun EditMark(ink: Color, ground: Color = ink.copy(alpha = EditorLayout.MARK_GROUND)) {
    Box(Modifier.size(EditorLayout.mark).background(ground, CircleShape), contentAlignment = Alignment.Center) {
        Icon(AppIcons.Pencil, contentDescription = null, tint = ink, modifier = Modifier.size(EditorLayout.markIcon))
    }
}

/** Their own words as the page shows them, or an invitation to write some. */
@Composable
internal fun AboutCard(about: String?, onClick: () -> Unit) {
    val t = AppTheme.template
    if (about.isNullOrBlank()) {
        InviteCard(nextStepTitle(NextStep.Kind.About), AppIcons.Pencil, Modifier.fillMaxWidth(), onClick)
        return
    }
    Row(
        Modifier.fillMaxWidth().pressable(onClick).templateCard(RoundedCornerShape(t.radii.xl)).padding(EditorLayout.pad),
        horizontalArrangement = Arrangement.spacedBy(EditorLayout.pad),
        verticalAlignment = Alignment.Bottom,
    ) {
        Text(
            about,
            style = aboutType(),
            color = t.colors.text,
            maxLines = EditorLayout.ABOUT_LINES,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        EditMark(t.colors.text2, t.colors.surface2)
    }
}

/** Why the team did not take what is above it. */
@Composable
internal fun Declined(text: String) {
    val t = AppTheme.template
    Text(text, style = t.type.bodySm, color = t.colors.error, modifier = Modifier.padding(top = EditorLayout.gap))
}

/** An answer in writing, looking as it does on the page. */
@Composable
internal fun OwnAnswerCard(question: String, answer: String, tint: Tint, declined: String?, onClick: () -> Unit) {
    QuoteCard(question, answer, tint, Modifier.pressable(onClick), below = declined?.let { { Declined(it) } }) { EditMark(tint.ink) }
}

/** An answer in their own voice, looking as it does on the page: a tap opens its player. [state] is its length and how the team stands to it. */
@Composable
internal fun OwnVoiceCard(prompt: Int, question: String, state: String, declined: String?, onClick: () -> Unit) {
    val wave = rememberWave(prompt)
    VoiceFrame(
        question = question,
        levels = { wave },
        played = { 0f },
        modifier = Modifier.pressable(onClick),
        below = listOfNotNull(state, declined).joinToString("\n"),
        player = { PlaySign() },
        corner = { EditMark(Color.White, Color.White.copy(alpha = EditorLayout.ON_VIOLET)) },
    )
}

/** Something that is not there yet, and a tap that adds it. */
@Composable
internal fun InviteCard(text: String, icon: ImageVector, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val t = AppTheme.template
    val tint = t.tints.violet
    Row(
        modifier
            .heightIn(min = EditorLayout.invite)
            .pressable(onClick)
            .freePlace(RoundedCornerShape(t.radii.xl), next = true)
            .padding(horizontal = EditorLayout.pad, vertical = EditorLayout.gap),
        horizontalArrangement = Arrangement.spacedBy(EditorLayout.inviteGap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(EditorLayout.mark).background(t.colors.surface1, CircleShape), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(EditorLayout.markIcon))
        }
        Text(text, style = t.type.bodyStrong, color = tint.ink, modifier = Modifier.weight(1f))
    }
}

/** One thing about them: what it is, the answer (null for none yet) and what opens it. [long] answers have a line of their own. */
@Immutable
internal class OwnFact(val key: String, val icon: ImageVector, val label: String, val answer: String?, val long: Boolean = false, val tag: String? = null, val onOpen: () -> Unit)

/** What is told of [facts] as small cards with the answer on each, then what is still to tell as chips to tap, after a line that says so ([more]). */
@Composable
internal fun FactCards(facts: List<OwnFact>, modifier: Modifier = Modifier, more: String? = null) {
    val (told, open) = facts.partition { it.answer != null }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(EditorLayout.gap)) {
        if (told.isNotEmpty()) ToldFacts(told)
        if (open.isNotEmpty()) OpenFacts(open, more)
    }
}

/** [facts] two by two, the long ones after them a line each; one that is left over has a line too. */
internal fun <T> factLines(facts: List<T>, long: (T) -> Boolean, two: Boolean): List<List<T>> {
    val (wide, short) = facts.partition(long)
    return if (two) short.chunked(2) + wide.map(::listOf) else facts.map(::listOf)
}

/** An answer with a word too long for half a line has the whole of it. */
@Composable
private fun ToldFacts(facts: List<OwnFact>) {
    val density = LocalDensity.current
    val style = AppTheme.template.type.bodyStrong
    val measurer = rememberTextMeasurer()
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val two = roomForTwo(maxWidth.value, density.fontScale)
        val room = with(density) { ((maxWidth - EditorLayout.factGap) / 2 - EditorLayout.factPad * 2 - EditorLayout.factIcon - EditorLayout.factPadY).toPx() }
        val long = remember(facts.map { it.key to it.answer }, room, style, measurer) {
            facts.filter { it.long || (two && it.answer.orEmpty().split(' ').any { word -> measurer.measure(word, style, maxLines = 1, softWrap = false).size.width > room }) }.map { it.key }.toSet()
        }
        Column(verticalArrangement = Arrangement.spacedBy(EditorLayout.factGap)) {
            factLines(facts, { it.key in long }, two).forEach { line ->
                Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(EditorLayout.factGap)) {
                    line.forEach { ToldFact(it, Modifier.weight(1f).fillMaxHeight()) }
                }
            }
        }
    }
}

@Composable
private fun ToldFact(fact: OwnFact, modifier: Modifier) {
    val t = AppTheme.template
    Row(
        modifier
            .tagged(fact.tag)
            .heightIn(min = EditorLayout.fact)
            .pressable(fact.onOpen)
            .templateCard(RoundedCornerShape(t.radii.lg))
            .padding(horizontal = EditorLayout.factPad, vertical = EditorLayout.factPadY),
        horizontalArrangement = Arrangement.spacedBy(EditorLayout.factPadY),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(fact.icon, contentDescription = null, tint = t.colors.text2, modifier = Modifier.size(EditorLayout.factIcon))
        Column(Modifier.weight(1f)) {
            Text(fact.label, style = t.type.caption, color = t.colors.text2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(fact.answer.orEmpty(), style = t.type.bodyStrong, color = t.colors.text, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun OpenFacts(facts: List<OwnFact>, more: String?) {
    val t = AppTheme.template
    Column {
        if (more != null) Text(more, style = t.type.section, color = t.colors.text2, modifier = Modifier.padding(top = EditorLayout.lineGap, bottom = EditorLayout.factPadY))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(EditorLayout.factGap), verticalArrangement = Arrangement.spacedBy(EditorLayout.factGap)) {
            facts.forEach { OpenFact(it) }
        }
    }
}

/** Something they have not told: what it is, and a plus. */
@Composable
private fun OpenFact(fact: OwnFact) {
    val t = AppTheme.template
    val tint = t.tints.violet
    Row(
        Modifier
            .tagged(fact.tag)
            .heightIn(min = EditorLayout.open)
            .pressable(fact.onOpen, label = brandString(R.string.edit_add))
            .background(tint.fill, CircleShape)
            .padding(horizontal = EditorLayout.factPad, vertical = EditorLayout.factGap),
        horizontalArrangement = Arrangement.spacedBy(EditorLayout.factGap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(fact.icon, contentDescription = null, tint = tint.ink, modifier = Modifier.size(EditorLayout.openIcon))
        Text(fact.label, style = t.type.chipStrong, color = tint.ink, modifier = Modifier.weight(1f, fill = false))
        Icon(AppIcons.Plus, contentDescription = null, tint = tint.ink, modifier = Modifier.size(EditorLayout.openPlus))
    }
}

private fun Modifier.tagged(tag: String?): Modifier = if (tag != null) testTag(tag) else this

/** The name the team put in place of theirs, why, and the way to choose another. */
@Composable
internal fun RenamedCard(name: String, reason: String, onChoose: () -> Unit) {
    val t = AppTheme.template
    val tint = t.tints.rose
    Row(
        Modifier.fillMaxWidth().pressable(onChoose).tinted(tint, RoundedCornerShape(t.radii.xl)).padding(EditorLayout.pad),
        horizontalArrangement = Arrangement.spacedBy(EditorLayout.pad),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(name, style = t.type.h2.copy(textDirection = TextDirection.Content), color = t.colors.text)
            Text(brandString(R.string.edit_name_replaced, reason), style = t.type.bodySm, color = tint.ink, modifier = Modifier.padding(top = EditorLayout.lineGap))
            Text(brandString(R.string.edit_name_choose), style = t.type.bodyStrong, color = t.colors.primary, modifier = Modifier.padding(top = EditorLayout.gap))
        }
        EditMark(tint.ink)
    }
}

private const val WHOLE = 100

/** The editor's cards (dp). */
internal object EditorLayout {
    val partTop = 32.dp
    val partBottom = 12.dp
    val noteTop = 2.dp
    val lineGap = 2.dp
    val gap = 12.dp
    val pad = 16.dp

    val ring = 68.dp
    val ringLine = 6.dp
    val ringCheck = 28.dp
    val chevron = 20.dp

    /** The least width two cards share at the usual size of type, and two invitations, whose words are longer. */
    const val TWO_CARDS = 270f
    const val TWO_INVITES = 320f
    val mark = 36.dp
    const val MARK_GROUND = 0.12f
    val markIcon = 18.dp
    const val ON_VIOLET = 0.22f

    const val ABOUT_LINES = 7
    val invite = 64.dp
    val inviteGap = 12.dp

    val fact = 64.dp
    val factGap = 8.dp
    val factPad = 14.dp
    val factPadY = 10.dp
    val factIcon = 22.dp

    /** One still to tell. */
    val open = 48.dp
    val openIcon = 20.dp
    val openPlus = 16.dp
}
