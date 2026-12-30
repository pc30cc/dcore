package app.core.feature.hints

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.IntrinsicMeasurable
import androidx.compose.ui.layout.IntrinsicMeasureScope
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasurePolicy
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import app.core.R
import app.core.feature.card.isolate
import app.core.feature.chat.WholeWords
import app.core.feature.requests.paperInk
import app.core.i18n.brandString
import app.core.ui.components.GlassBox
import app.core.ui.components.GlassStyle
import app.core.ui.components.choiceFrame
import app.core.ui.components.evenLines
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.ShadowLayer
import kotlinx.coroutines.launch

/**
 * How first words look on what they lie on: the card they are on and the ink
 * of their two lines. [framed] ones have the edge of every choice, and its
 * one selected look; the others turn white with violet words.
 */
@Immutable
internal data class HintTones(val card: GlassStyle, val words: Color, val quiet: Color, val framed: Boolean = false) {
    companion object {
        /** On a photo's glass and on the match's festive ground: what lies under is soft already, so this only lightens it and catches the light on its edge. */
        @Composable
        fun onPhoto(): HintTones {
            val t = AppTheme.template
            return HintTones(OnPhoto, t.colors.onPhoto, t.colors.onPhoto2)
        }

        /** On a page of the app: a card of [paper] with the shadow [lift]. */
        @Composable
        fun onPage(paper: Color, lift: List<ShadowLayer>): HintTones {
            val t = AppTheme.template
            return remember(t, paper, lift) { HintTones(GlassStyle(fill = paper, fallback = paper, blur = 0.dp, shadow = lift), t.colors.text, t.colors.text2) }
        }

        /** On a sheet, among other choices. */
        @Composable
        fun onSheet(): HintTones {
            val t = AppTheme.template
            return HintTones(Clear, t.colors.text, t.colors.text2, framed = true)
        }

        private val Clear = GlassStyle(fill = Color.Transparent, fallback = Color.Transparent, blur = 0.dp)
        private val OnPhoto = Color.White.copy(alpha = 0.17f).let { GlassStyle(fill = it, fallback = it, blur = 0.dp, stroke = Color.White.copy(alpha = 0.34f)) }
    }
}

/**
 * First words beside each other, in a row that scrolls sideways: each a card
 * as wide as its words and as tall as the tallest, with the edge of the next
 * one in sight. A tap on one gives it to [onChoose]; it is written, never
 * sent. [chosen] is the one the field holds now.
 *
 * Where the other asks something themselves ([question]), it takes the first
 * one's place, whenever it comes, and a tap on it is [onAnswer]. Nothing new
 * comes under a finger that lies on the row, nor while the field holds one
 * of its words; what is no longer offered goes at once.
 */
@Composable
internal fun HintRow(
    hints: List<String>,
    tones: HintTones,
    onChoose: (String) -> Unit,
    modifier: Modifier = Modifier,
    side: Dp = HintLayout.side,
    chosen: String? = null,
    enabled: Boolean = true,
    /** Few or short ones stand in the middle instead of where the reading starts. */
    centred: Boolean = false,
    /** The row ends on something, not at the edge of the screen: it fades out there. */
    soft: Boolean = false,
    question: String? = null,
    /** Whose [question] it is. */
    name: String = "",
    onAnswer: () -> Unit = {},
    /** What a tap does, as TalkBack says it. */
    use: String = brandString(R.string.hint_use),
) {
    var touched by remember { mutableStateOf(false) }
    var row by remember { mutableStateOf(question to hints) }
    val held = touched || (chosen != null && chosen in row.second)
    LaunchedEffect(question, hints, held) { if (!held) row = question to hints }
    val asked = row.first.takeIf { question != null }
    val words = if (hints.isEmpty()) hints else row.second
    if (asked == null && words.isEmpty()) return
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val alone = (if (asked == null) words.size else words.size.coerceAtLeast(1)) == 1
        val type = LocalDensity.current.fontScale
        // Large type needs the room of the next one's edge for its words: a line less makes the whole row lower.
        val next = if (alone || type >= HintLayout.LARGE) 0.dp else HintLayout.next
        val scroll = rememberScrollState()
        val card = Modifier.fillMaxHeight().widthIn(max = (maxWidth - side * 2 - next).coerceAtMost(HintLayout.widest * type.coerceAtLeast(1f)))
        Row(
            Modifier
                .pointerInput(Unit) { whileTouched { touched = it } }
                .then(if (soft) Modifier.softEnds(scroll, Orientation.Horizontal) else Modifier)
                .horizontalScroll(scroll)
                .widthIn(min = maxWidth)
                .padding(horizontal = side)
                .height(IntrinsicSize.Max),
            horizontalArrangement = Arrangement.spacedBy(HintLayout.between, if (centred) Alignment.CenterHorizontally else Alignment.Start),
        ) {
            FirstOfRow(asked) { theirs ->
                val first = words.firstOrNull()
                when {
                    theirs != null -> QuestionChip(name, theirs, tones, card, enabled, onAnswer)
                    first != null -> HintChip(first, use, tones, card, chosen = first == chosen, enabled = enabled) { onChoose(first) }
                }
            }
            for (hint in words.drop(1)) key(hint) { HintChip(hint, use, tones, card, chosen = hint == chosen, enabled = enabled) { onChoose(hint) } }
        }
    }
}

/**
 * The row's first place. What stood there leaves and what comes fades in
 * over it, both where the reading starts, and the place goes from the one's
 * size to the other's meanwhile: its neighbours glide along, and where the
 * row grows taller by it, so does all that stands over the row.
 */
@Composable
private fun FirstOfRow(asked: String?, chip: @Composable (String?) -> Unit) {
    val still = LocalReducedMotion.current
    var turn by remember { mutableStateOf(Turn(listOf(asked))) }
    LaunchedEffect(asked) {
        val stood = turn.here.last()
        if (stood == asked) return@LaunchedEffect
        val next = Turn(listOf(stood, asked), from = 0f)
        turn = next
        launch { next.left.animateTo(0f, tween(if (still) Motion.REDUCED_MS else Motion.SHORT_MS)) }
        next.come.animateTo(1f, tween(if (still) Motion.REDUCED_MS else Motion.MEDIUM_MS))
        turn = Turn(listOf(asked))
    }
    val now = turn
    Layout(
        content = {
            now.here.forEachIndexed { at, one ->
                key(one) { Box(Modifier.graphicsLayer { alpha = (if (at == now.here.lastIndex) now.come else now.left).value }) { chip(one) } }
            }
        },
        measurePolicy = remember(still, now) { InTurn { if (still) 1f else now.come.value } },
    )
}

/**
 * What is [here], the last of it on its way in: how far that one has [come],
 * and how much is [left] of the one before it. One object, so that no frame
 * draws what is here now with the shares of what was here before.
 */
private class Turn(val here: List<String?>, from: Float = 1f) {
    val come = Animatable(from)
    val left = Animatable(1f)
}

/**
 * What goes and what comes in one place: as large as the first of them until
 * the second has [come]. Each is as tall as at its own width: at one on the
 * way to the other's its words would break into lines they never have, and
 * the row would hop.
 */
private class InTurn(private val come: () -> Float) : MeasurePolicy {
    override fun MeasureScope.measure(measurables: List<Measurable>, constraints: Constraints): MeasureResult {
        val all = measurables.map { it.measure(constraints) }
        return layout(lerp(all.first().width, all.last().width, come()), all.maxOf { it.height }) { for (one in all) one.placeRelative(0, 0) }
    }

    override fun IntrinsicMeasureScope.maxIntrinsicHeight(measurables: List<IntrinsicMeasurable>, width: Int): Int =
        lerp(measurables.first().ownHeight(), measurables.last().ownHeight(), come())

    private fun IntrinsicMeasurable.ownHeight(): Int = maxIntrinsicHeight(maxIntrinsicWidth(Constraints.Infinity))
}

/** Says when a finger comes to lie here and when the last one is gone, without taking anything from it. */
private suspend fun PointerInputScope.whileTouched(touched: (Boolean) -> Unit) = awaitEachGesture {
    awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
    touched(true)
    try {
        do {
            val event = awaitPointerEvent(PointerEventPass.Final)
        } while (event.changes.any { it.pressed })
    } finally {
        touched(false)
    }
}

/** One first word: what is known on its first line, what it asks on its second. */
@Composable
private fun HintChip(hint: String, use: String, tones: HintTones, modifier: Modifier, chosen: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val (said, asked) = remember(hint) { halves(hint) }
    WordsCard(said, asked, tones, spoken = hint, action = use, modifier, chosen, enabled, onClick = onClick)
}

/** The other's own question among the first words, quoted: it is not written anywhere, a tap leads to its answer ([onAnswer]). */
@Composable
private fun QuestionChip(name: String, question: String, tones: HintTones, modifier: Modifier, enabled: Boolean, onAnswer: () -> Unit) {
    val whose = brandString(R.string.opener_of, isolate(name))
    val spoken = brandString(R.string.opener_asks, isolate(name), question)
    val lines = if (roomFor(lines = 12)) HintLayout.QUESTION_LINES else HintLayout.LINES
    WordsCard(whose, question, tones, spoken, action = brandString(R.string.opener_answer), modifier, enabled = enabled, quoted = true, lines = lines, onClick = onAnswer)
}

@Composable
private fun WordsCard(
    said: String?,
    asked: String,
    tones: HintTones,
    spoken: String,
    action: String,
    modifier: Modifier,
    chosen: Boolean = false,
    enabled: Boolean = true,
    /** Somebody's words, with the line a messenger puts before what one replies to. */
    quoted: Boolean = false,
    /** How many lines [asked] may take. */
    lines: Int = HintLayout.LINES,
    onClick: () -> Unit,
) {
    val t = AppTheme.template
    val shape = RoundedCornerShape(HintLayout.corner)
    val interaction = remember { MutableInteractionSource() }
    val paper = paperInk()
    val white = chosen && !tones.framed
    Box(
        modifier
            .heightIn(min = HintLayout.target)
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, onClickLabel = action, role = Role.Button, onClick = onClick)
            // Both lines are one sentence to whoever hears them.
            .clearAndSetSemantics {
                text = AnnotatedString(spoken)
                if (chosen) selected = true
            },
    ) {
        val frame = if (tones.framed) Modifier.choiceFrame(chosen, shape, restFill = Color.Transparent) else Modifier
        GlassBox(shape, if (white) White else tones.card, Modifier.fillMaxHeight().then(frame), contentAlignment = Alignment.CenterStart) {
            Column(
                Modifier
                    .clip(shape)
                    .indication(interaction, ripple())
                    .fillMaxHeight()
                    .heightIn(min = HintLayout.target)
                    .padding(horizontal = HintLayout.padH, vertical = HintLayout.padV),
                verticalArrangement = Arrangement.Center,
            ) {
                Row(Modifier.height(IntrinsicSize.Min)) {
                    if (quoted) Box(Modifier.padding(end = HintLayout.barGap).width(HintLayout.bar).fillMaxHeight().background(t.paints.likeFill, CircleShape))
                    Column {
                        if (said != null) Line(said, t.type.bodySm, if (white) paper.text2 else tones.quiet, HintLayout.LINES)
                        Line(asked, t.type.labelSm, if (white) paper.primary else tones.words, lines)
                    }
                }
            }
        }
    }
}

@Composable
private fun Line(words: String, style: TextStyle, color: Color, lines: Int) =
    WholeWords(words, style.copy(textDirection = TextDirection.Content).evenLines(), color, lines = lines)

/**
 * [hint] as a card shows it: what comes before its last question, and the
 * question («هر دومون سفر دوست داریم» over «آخرین بار کجا رفتی؟»). One that is
 * all question, or none, stays whole.
 */
internal fun halves(hint: String): Pair<String?, String> {
    if (hint.lastOrNull() !in QUESTION_MARKS) return null to hint
    val at = hint.dropLast(1).lastIndexOfAny(BREAKS)
    // The new line is the pause that a semicolon is in the message.
    val said = if (at < 0) "" else hint.substring(0, at + 1).trim().trimEnd('؛', ';')
    val asked = hint.substring(at + 1).trim()
    return if (said.length < SAID_LEAST || asked.length < 2) null to hint else said to asked
}

private val QUESTION_MARKS = setOf('?', '؟')
private val BREAKS = charArrayOf('؛', '!', '.', ';', ':', '؟', '?')

/** «سلام!» alone is no line of its own. */
private const val SAID_LEAST = 7

private val White = GlassStyle(fill = Color.White, fallback = Color.White, blur = 0.dp)

private object HintLayout {
    val side = 16.dp
    val between = 8.dp
    /** What stays free for the next one's edge, up to type as [LARGE] as this. */
    val next = 28.dp
    const val LARGE = 1.3f
    val widest = 320.dp
    val target = 48.dp
    /** One line makes a capsule of it, two a card with the same corners. */
    val corner = 24.dp
    val padH = 16.dp
    val padV = 9.dp
    val bar = 4.dp
    val barGap = 10.dp
    const val LINES = 3

    /** Who answers a question has to have read it: as many as the longest takes, where the page has room for them. */
    const val QUESTION_LINES = 4
}
