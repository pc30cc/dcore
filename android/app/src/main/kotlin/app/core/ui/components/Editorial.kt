package app.core.ui.components

import app.core.i18n.brandString
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.inset
import androidx.compose.ui.layout.layout
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.runtime.mutableStateOf
import kotlin.math.floor
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.runtime.remember
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.i18n.screenLanguage
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import androidx.compose.runtime.setValue
import androidx.compose.runtime.getValue

/** One cell of a [FactRow]: a small label over a short value; no icon. */
data class Fact(val label: String, val value: String)

/**
 * Facts in rows of three (height, education, what they look for): the
 * label (`--type-caption`, `--text-3`) over the value (`--type-body-strong`),
 * hairlines between cells; values wrap between words rather than being cut.
 * A word never breaks: when the longest word of any label or value does not
 * fit a third of the width (large text, long words), the rows hold two, or
 * one, measured with the text as it will be drawn.
 */
@Composable
fun FactRow(facts: List<Fact>, modifier: Modifier = Modifier) {
    val t = AppTheme.template
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    // The widest word: every label word as one line of one text, every value word of another (two
    // layouts, not one a word); a text's width is its widest line.
    val widest = remember(facts, t, density) {
        fun words(of: (Fact) -> String) = facts.flatMap { of(it).split(WORD_BREAK) }.filter { it.isNotEmpty() }.joinToString("\n")
        fun measured(text: String, style: TextStyle) = if (text.isEmpty()) 0 else measurer.measure(text, style, softWrap = false).size.width
        maxOf(measured(words { it.label }, t.type.caption), measured(words { it.value }, t.type.bodyStrong))
    }
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val width = constraints.maxWidth
        val columns = remember(facts.size, widest, width, density) {
            val fitting = with(density) {
                FACT_COLUMNS.filter { n ->
                    val cell = (width - (n - 1) * 1.dp.toPx()) / n - (FACT_PAD_START + FACT_PAD_END).toPx()
                    widest <= cell
                }
            }
            factColumns(facts.size, fitting)
        }
        Column(Modifier.fillMaxWidth()) {
            HorizontalDivider(thickness = 1.dp, color = t.colors.line)
            // A short last row shares the whole width: no empty cell, no hairline before nothing.
            facts.chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
                    row.forEachIndexed { index, fact ->
                        if (index > 0) VerticalDivider(Modifier.fillMaxHeight(), thickness = 1.dp, color = t.colors.line)
                        Column(
                            Modifier.weight(1f).padding(top = 12.dp, bottom = 11.dp, start = FACT_PAD_START, end = FACT_PAD_END).semantics(mergeDescendants = true) {},
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(fact.label, style = t.type.caption, color = t.colors.text3, textAlign = TextAlign.Center)
                            Text(fact.value, style = t.type.bodyStrong, color = t.colors.text, textAlign = TextAlign.Center, maxLines = 3, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
                HorizontalDivider(thickness = 1.dp, color = t.colors.line)
            }
        }
    }
}

/**
 * How many facts a row holds: of the counts whose cells fit the longest word
 * ([fitting], widest first), one that splits [count] into full rows (four
 * facts as two and two, not three and one), else the widest; never more
 * than there are facts.
 */
internal fun factColumns(count: Int, fitting: List<Int>): Int {
    if (fitting.isEmpty() || count <= 0) return 1
    if (count <= fitting.first()) return count
    return fitting.firstOrNull { count % it == 0 } ?: fitting.first()
}

private val WORD_BREAK = Regex("\\s+")
private val FACT_COLUMNS = listOf(3, 2)
private val FACT_PAD_START = 6.dp
private val FACT_PAD_END = 6.dp

/**
 * A prompt and its answer as a pull quote: a 3 dp `--quote-bar` at the
 * start, the question (`--type-section`, `--text-2`), the answer
 * (`--type-quote`), and the like (a 48 dp `--line-strong` ring with the
 * `--like` heart) at the end.
 */
@Composable
fun PromptQuote(
    question: String,
    answer: String,
    modifier: Modifier = Modifier,
    onLike: (() -> Unit)? = null,
) {
    val t = AppTheme.template
    val bar = t.paints.quoteBar
    Row(
        modifier
            .fillMaxWidth()
            // The bar is drawn, not laid out: the answer is measured once, not again for an intrinsic height.
            .drawBehind {
                val w = QUOTE_BAR.toPx()
                val inset = QUOTE_BAR_INSET.toPx()
                if (size.height > 2 * inset) {
                    val start = if (layoutDirection == LayoutDirection.Rtl) size.width - w else 0f
                    inset(left = start, top = inset, right = size.width - start - w, bottom = inset) {
                        drawRoundRect(bar, cornerRadius = CornerRadius(w / 2f))
                    }
                }
            },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(start = QUOTE_BAR + 15.dp, end = 12.dp, top = 2.dp, bottom = 2.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(question, style = t.type.section, color = t.colors.text2)
            // The whole width, so a Persian answer in an English page starts at the right, as it reads.
            Text(answer, style = t.type.quote.copy(textDirection = TextDirection.Content), color = t.colors.text, modifier = Modifier.fillMaxWidth())
        }
        if (onLike != null) LikeAnswerButton(onLike)
    }
}

private val QUOTE_BAR = 3.dp
private val QUOTE_BAR_INSET = 4.dp

/** «لایک همین جواب»: a 48 dp ring (1.5 dp `--line-strong`) with the heart in `--like`; also on a voice answer's card. */
@Composable
fun LikeAnswerButton(onClick: () -> Unit) {
    val t = AppTheme.template
    val label = brandString(R.string.ui_like_answer)
    Box(
        Modifier
            .size(48.dp)
            .clip(CircleShape)
            .border(1.5.dp, t.colors.lineStrong, CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(AppIcons.HeartLine, contentDescription = null, tint = t.colors.like, modifier = Modifier.size(22.dp))
    }
}

/**
 * The story bars over a photo: one segment per photo, filling from the
 * start (the right in Persian): `--story-fill` over `--story-track`, each
 * with a 1 dp `--story-edge` around it so they read on the brightest photo.
 * [progress] is how far the current one has filled. A whole step fills (or
 * empties) smoothly; a part of one, given by a finger, is drawn as it is.
 */
@Composable
fun StoryProgress(count: Int, current: Int, modifier: Modifier = Modifier, progress: Float = 1f) {
    val c = AppTheme.template.colors
    val whole = progress >= 1f && !LocalReducedMotion.current
    val filled = animateFloatAsState(
        targetValue = current + progress.coerceIn(0f, 1f),
        animationSpec = if (whole) tween(Motion.MEDIUM_MS, easing = Motion.Standard) else snap(),
        label = "stories",
    )
    Canvas(modifier.fillMaxWidth().padding(horizontal = STORY_SIDE).height(STORY_BAR)) {
        val gap = STORY_GAP.toPx()
        val edge = 1.dp.toPx()
        val bar = Size((size.width - gap * (count - 1)) / count, size.height)
        val round = CornerRadius(size.height / 2f)
        val rtl = layoutDirection == LayoutDirection.Rtl
        for (i in 0 until count) {
            val start = (bar.width + gap) * i
            val left = if (rtl) size.width - start - bar.width else start
            drawRoundRect(c.storyEdge, Offset(left - edge, -edge), Size(bar.width + 2 * edge, bar.height + 2 * edge), CornerRadius(round.x + edge))
            drawRoundRect(c.storyTrack, Offset(left, 0f), bar, round)
            val fill = bar.width * (filled.value - i).coerceIn(0f, 1f)
            if (fill > 0f) drawRoundRect(c.storyFill, Offset(if (rtl) left + bar.width - fill else left, 0f), Size(fill, bar.height), round)
        }
    }
}

private val STORY_SIDE = 12.dp
private val STORY_GAP = 4.dp
private val STORY_BAR = 3.5.dp

/** The top scrim (190 dp, `--photo-scrim-top`) on every photo that runs under the status bar. */
@Composable
fun PhotoScrimTop(modifier: Modifier = Modifier, height: Dp = 190.dp) {
    Box(modifier.fillMaxWidth().height(height).background(AppTheme.template.paints.photoScrimTop))
}

/** The bottom scrim (`--photo-scrim-bottom`) under a name on a photo; give it 56 % of the photo's height. */
@Composable
fun PhotoScrimBottom(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().background(AppTheme.template.paints.photoScrimBottom))
}

/**
 * A name line: «ترانه، ۲۲», the name bold and the age regular, the
 * verified badge after it and a plain 10 dp online dot. [onPhoto]: on a
 * photo in `--type-name-photo` and `--on-photo` (28 dp badge); otherwise
 * under a card photo in `--type-h1` and
 * `--text` (24 dp badge). A long name shrinks (down to 28 sp on
 * a photo, 22 sp under one), name and age together in one size
 * ([nameLineSize], chosen from the width alone), then ends in an ellipsis;
 * the age always shows.
 */
@Composable
fun NameLine(
    name: String,
    age: String?,
    modifier: Modifier = Modifier,
    verified: Boolean = false,
    online: Boolean = false,
    onPhoto: Boolean = true,
) {
    val t = AppTheme.template
    val badge = badgeShown(verified)
    val style = (if (onPhoto) t.type.namePhoto else t.type.h1).copy(color = if (onPhoto) t.colors.onPhoto else t.colors.text)
    val ageStyle = if (onPhoto) t.type.namePhotoAge else t.type.h1.copy(fontWeight = FontWeight.Normal)
    var size by remember(name, age, onPhoto) { mutableStateOf(style.fontSize) }
    val comma = if (screenLanguage() == app.core.i18n.AppLanguage.FA) "، " else ", "
    // The name as a bidi isolate: a Persian name in an English line (or the reverse) keeps the comma after it.
    val nameText = "\u2068$name\u2069" + if (age != null) comma else ""
    val onlineLabel = brandString(R.string.ui_online)
    val measurer = rememberTextMeasurer()
    val minSp = if (onPhoto) NAME_MIN_ON_PHOTO else NAME_MIN
    // The badge and the dot, with the gaps before them: what the name and the age share the rest with.
    val extras = (if (badge) (if (onPhoto) 28.dp + 10.dp else 24.dp + 8.dp) else 0.dp) +
        (if (online) ONLINE_DOT + 10.dp else 0.dp)
    // One size for the width the line is given, read while measuring: it depends on the width and the
    // texts only, never on the size drawn before, so a change of either settles in one recomposition.
    val fit = remember(nameText, age, style, ageStyle, extras, minSp, measurer) { NameFit() }
    Row(
        modifier.layout { measurable, constraints ->
            if (constraints.hasBoundedWidth) {
                val chosen = fit.size(constraints.maxWidth - extras.roundToPx()) { room ->
                    nameLineSize(
                        min = minSp,
                        max = style.fontSize.value,
                        step = NAME_STEP,
                        room = room,
                        nameWidth = { s -> measurer.measure(nameText, style.copy(fontSize = s.sp), maxLines = 1, softWrap = false).size.width },
                        ageWidth = { s -> age?.let { measurer.measure(it, ageStyle.copy(fontSize = s.sp), maxLines = 1, softWrap = false).size.width } ?: 0 },
                    )
                }.sp
                if (chosen != size) size = chosen
            }
            val placeable = measurable.measure(constraints)
            layout(placeable.width, placeable.height) { placeable.place(0, 0) }
        },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        androidx.compose.foundation.text.BasicText(
            text = nameText,
            style = style.copy(fontSize = size),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        if (age != null) {
            Text(age, style = ageStyle.copy(fontSize = size, color = style.color), maxLines = 1)
        }
        if (badge) VerifiedBadge(if (onPhoto) 28.dp else 24.dp, Modifier.padding(start = if (onPhoto) 10.dp else 8.dp))
        if (online) {
            Box(
                Modifier
                    .padding(start = 10.dp)
                    .size(ONLINE_DOT)
                    .background(if (onPhoto) ONLINE_ON_PHOTO else t.colors.online, CircleShape)
                    .semantics { contentDescription = onlineLabel },
            )
        }
    }
}

private val ONLINE_DOT = 10.dp

/** The green that reads on any photo, whatever the template. */
internal val ONLINE_ON_PHOTO = Color(0xFF2FD07A)

/** The last [nameLineSize] of a [NameLine], by the room it was given. */
private class NameFit {
    private var room = -1
    private var chosen = 0f

    fun size(room: Int, compute: (Int) -> Float): Float {
        if (room != this.room) {
            chosen = compute(room)
            this.room = room
        }
        return chosen
    }
}

private const val NAME_MIN_ON_PHOTO = 28f
private const val NAME_MIN = 22f
private const val NAME_STEP = 0.25f

/**
 * The font size (sp) of a name line: the largest of [min], [min] + [step],
 * ... up to [max] at which the name and the age together fit [room] (px),
 * else [min] (the name then ends in an ellipsis). [nameWidth] and
 * [ageWidth] give the width at a size and grow with it, so the steps are
 * searched by halves.
 */
internal fun nameLineSize(min: Float, max: Float, step: Float, room: Int, nameWidth: (Float) -> Int, ageWidth: (Float) -> Int): Float {
    if (max <= min) return max
    fun fits(size: Float) = nameWidth(size) + ageWidth(size) <= room
    if (fits(max)) return max
    if (!fits(min)) return min
    var low = 0
    var high = floor((max - min) / step).toInt()
    // low fits; find the largest step that does.
    while (low < high) {
        val mid = (low + high + 1) / 2
        if (fits(min + mid * step)) low = mid else high = mid - 1
    }
    return min + low * step
}
