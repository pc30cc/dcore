package app.core.feature.poem

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.CacheDrawScope
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp
import app.core.R
import app.core.ui.theme.AppTheme
import app.core.ui.theme.PersianFamily
import app.core.ui.theme.Trimmed
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * Nastaliq, for poems and nothing else (Noto Nastaliq Urdu, SIL OFL 1.1, cut
 * down to Persian). Its words hang from the right and need the tall lines of
 * [nastaliq].
 */
internal val PoemFamily = FontFamily(Font(R.font.poem_nastaliq, FontWeight.Medium))

/** A half-line in Nastaliq: right to left whatever the screen's language. */
internal fun nastaliq(size: TextUnit, color: Color): TextStyle = TextStyle(
    fontFamily = PoemFamily,
    fontWeight = FontWeight.Medium,
    fontSize = size,
    lineHeight = size * NASTALIQ_LINE,
    letterSpacing = 0.sp,
    color = color,
    textAlign = TextAlign.Center,
    textDirection = TextDirection.Rtl,
    platformStyle = Trimmed,
)

/** A half-line in the app's own Persian face, for the lines after the first. */
internal fun halfLine(style: TextStyle, color: Color): TextStyle =
    style.copy(fontFamily = PersianFamily, color = color, textDirection = TextDirection.Rtl)

/** The colours of an old book: its paper, its ink and its gold, by day and by lamplight. */
@Immutable
internal class PoemInk(
    val paperTop: Color,
    val paperBottom: Color,
    val ink: Color,
    val quiet: Color,
    /** Small words in gold on the paper: dark enough to read. */
    val goldWord: Color,
    val gold: GoldLeaf,
)

/** Gold leaf: where the light falls on it, its own colour, and its shade. */
@Immutable
internal class GoldLeaf(val light: Color, val mid: Color, val shade: Color) {
    fun brush(size: Size): Brush = Brush.linearGradient(
        0f to light,
        0.45f to mid,
        1f to shade,
        start = Offset(size.width * 0.12f, 0f),
        end = Offset(size.width * 0.88f, size.height),
    )
}

private val Leaf = GoldLeaf(Color(0xFFFFF1C4), Color(0xFFEDC064), Color(0xFFB67E2B))

/** On paper gold needs its darker side, or it is lost in the light. */
private val PaperLeaf = GoldLeaf(Color(0xFFE9BE63), Color(0xFFCB9638), Color(0xFF9A6A1E))

internal val PaperInk = PoemInk(
    paperTop = Color(0xFFFFFCF3),
    paperBottom = Color(0xFFF7ECD3),
    ink = Color(0xFF2A1B4D),
    quiet = Color(0xFF5E5275),
    goldWord = Color(0xFF85560F),
    gold = PaperLeaf,
)

internal val LampInk = PoemInk(
    paperTop = Color(0xFF241A45),
    paperBottom = Color(0xFF150F2B),
    ink = Color(0xFFFBF1DC),
    quiet = Color(0xFFC9BEE0),
    goldWord = Color(0xFFF1CB7C),
    gold = Leaf,
)

/** The page's colours in the template on screen. */
@Composable
@ReadOnlyComposable
internal fun poemInk(): PoemInk = if (AppTheme.template.dark) LampInk else PaperInk

/** Poems are laid out right to left in every language of the app. */
@Composable
internal fun RightToLeft(content: @Composable () -> Unit) =
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl, content = content)

/**
 * The shamseh, the gilt sun on an old book's first page: rays, two rounds of
 * petals and an eight-pointed star around an empty middle ([SHAMSEH_MIDDLE]
 * of its radius), for a word to stand in.
 */
internal class Shamseh(private val radius: Float, gold: GoldLeaf, private val deep: Color) {
    private val brush = gold.brush(Size(radius * 2, radius * 2))
    private val light = gold.light
    private val outer = petal(0.5f, 0.86f, 0.098f)
    private val inner = petal(0.31f, 0.58f, 0.082f)
    private val star = star(0.355f)
    private val hair = Stroke(radius * 0.009f)
    private val line = Stroke(radius * 0.016f)

    /** How much of petal [i] is lit when [lit] of the sun is; a breath of light goes round with [wave]. */
    private fun share(i: Int, lit: Float, wave: Float?): Float {
        val own = (lit * PETALS - i).coerceIn(0f, 1f)
        if (wave == null) return own
        val behind = (wave * PETALS - i).mod(PETALS.toFloat())
        return maxOf(own, WAVE * (1f - behind / WAVE_LONG).coerceAtLeast(0f))
    }

    /**
     * Around [center]: every part lit when [lit] is 1, only drawn in outline
     * at 0; [turn] in degrees; [wave], 0 to 1, is how far round the petals the
     * light that invites a finger has come.
     */
    fun draw(scope: DrawScope, center: Offset, lit: Float = 1f, turn: Float = 0f, wave: Float? = null) = with(scope) {
        translate(center.x - radius, center.y - radius) {
            val middle = Offset(radius, radius)
            rotate(turn, middle) {
                for (i in 0 until PETALS * 2) {
                    val on = share(i / 2, lit, wave)
                    val angle = (i * PI / PETALS).toFloat()
                    val long = i % 2 == 1
                    val from = radius * (if (long) 0.8f else 0.9f)
                    val to = radius * (if (long) 0.955f else 0.965f)
                    val away = Offset(sin(angle), -cos(angle))
                    drawLine(brush, middle + away * from, middle + away * to, radius * 0.008f, alpha = 0.26f + 0.6f * on)
                    if (long) drawCircle(brush, radius * 0.017f, middle + away * (radius * 0.985f), alpha = 0.34f + 0.66f * on)
                }
                for (i in 0 until PETALS) {
                    val on = share(i, lit, wave)
                    rotate(i * STEP, middle) {
                        drawPath(outer, deep, alpha = 0.42f)
                        drawPath(outer, brush, alpha = 0.04f + 0.52f * on)
                        drawPath(outer, brush, alpha = 0.62f + 0.38f * on, style = line)
                        if (on > 0f) drawCircle(light, radius * 0.02f, Offset(middle.x, middle.y - radius * 0.69f), alpha = on)
                    }
                }
                drawCircle(brush, radius * 0.5f, middle, alpha = 0.5f + 0.5f * lit, style = hair)
                for (i in 0 until PETALS) {
                    val on = share(i, lit, wave)
                    rotate((i + 0.5f) * STEP, middle) {
                        drawPath(inner, deep, alpha = 0.86f)
                        drawPath(inner, brush, alpha = 0.06f + 0.86f * on)
                        drawPath(inner, brush, alpha = 0.66f + 0.34f * on, style = hair)
                    }
                }
            }
            rotate(-turn, middle) {
                drawPath(star, deep)
                drawPath(star, brush, alpha = 0.16f + 0.84f * lit)
                drawPath(star, brush, style = line)
            }
            drawCircle(deep, radius * SHAMSEH_MIDDLE, middle)
            drawCircle(brush, radius * SHAMSEH_MIDDLE, middle, style = line)
            drawCircle(brush, radius * (SHAMSEH_MIDDLE - 0.024f), middle, alpha = 0.6f, style = hair)
        }
    }

    /** A pointed petal standing on the middle, from [from] to [to] of the radius, [half] wide each side. */
    private fun petal(from: Float, to: Float, half: Float): Path = Path().apply {
        fun x(v: Float) = radius + v * radius
        fun y(v: Float) = radius - v * radius
        val long = to - from
        moveTo(x(0f), y(from))
        cubicTo(x(half * 1.25f), y(from + long * 0.1f), x(half * 1.45f), y(from + long * 0.5f), x(half * 0.5f), y(from + long * 0.78f))
        quadraticTo(x(half * 0.12f), y(from + long * 0.88f), x(0f), y(to))
        quadraticTo(x(-half * 0.12f), y(from + long * 0.88f), x(-half * 0.5f), y(from + long * 0.78f))
        cubicTo(x(-half * 1.45f), y(from + long * 0.5f), x(-half * 1.25f), y(from + long * 0.1f), x(0f), y(from))
        close()
    }

    /** Two squares, one turned an eighth: the star of Persian tiles. */
    private fun star(reach: Float): Path = Path().apply {
        val dent = reach * 0.765f
        for (i in 0 until 16) {
            val angle = (i * PI / 8).toFloat()
            val r = radius * (if (i % 2 == 0) reach else dent)
            val at = Offset(radius + r * sin(angle), radius - r * cos(angle))
            if (i == 0) moveTo(at.x, at.y) else lineTo(at.x, at.y)
        }
        close()
    }

    private companion object {
        const val PETALS = SHAMSEH_PETALS
        const val STEP = 360f / PETALS

        /** The wave at its brightest, and how many petals it takes to fade. */
        const val WAVE = 0.6f
        const val WAVE_LONG = 6f
    }
}

internal const val SHAMSEH_PETALS = 16

/** The empty middle's radius as a share of the sun's. */
internal const val SHAMSEH_MIDDLE = 0.262f

/** A small [Shamseh] as a drawing of its own; it says nothing. */
@Composable
internal fun ShamsehMark(size: Dp, modifier: Modifier = Modifier, ink: PoemInk = poemInk()) {
    Spacer(
        modifier.size(size).clearAndSetSemantics {}.drawWithCache {
            val sun = Shamseh(this.size.minDimension / 2f, ink.gold, ink.paperBottom)
            onDrawBehind { sun.draw(this, Offset(this.size.width / 2f, this.size.height / 2f)) }
        },
    )
}

/** A page of the old book behind what it holds: paper, a double line of gold and a quarter sun in each corner. */
@Composable
internal fun Modifier.poemPaper(ink: PoemInk = poemInk()): Modifier = drawWithCache {
    val page = PoemPaper(this, ink)
    onDrawBehind { page.draw(this) }
}

/** [poemPaper]'s drawing for one size, so a picture to share is drawn by the same hand. */
internal class PoemPaper(size: Size, density: Float, private val ink: PoemInk) {
    constructor(scope: CacheDrawScope, ink: PoemInk) : this(scope.size, scope.density, ink)

    private val dp = density
    private val paper = Brush.verticalGradient(listOf(ink.paperTop, ink.paperBottom), 0f, size.height)
    private val gold = ink.gold.brush(size)
    private val corner = CORNER * dp
    private val outline = Path().apply { addRoundRect(RoundRect(0f, 0f, size.width, size.height, CornerRadius(corner))) }
    private val frame = Path().apply {
        val inset = FRAME * dp
        addRoundRect(RoundRect(inset, inset, size.width - inset, size.height - inset, CornerRadius(corner - inset)))
    }
    private val inset = INNER * dp
    private val inner = Size(size.width - 2 * inset, size.height - 2 * inset)
    private val sunRadius = SUN * dp
    private val sun = Shamseh(sunRadius, ink.gold, ink.paperBottom)
    private val corners = listOf(Offset.Zero, Offset(size.width, 0f), Offset(0f, size.height), Offset(size.width, size.height))
        .map { Offset(if (it.x == 0f) FRAME * dp else it.x - FRAME * dp, if (it.y == 0f) FRAME * dp else it.y - FRAME * dp) }

    fun draw(scope: DrawScope) = with(scope) {
        drawPath(outline, paper)
        clipPath(frame) { corners.forEach { sun.draw(this, it) } }
        drawPath(frame, gold, style = Stroke(1.6f * dp))
        drawRoundRect(gold, Offset(inset, inset), inner, CornerRadius(corner - inset), style = Stroke(0.7f * dp), alpha = 0.55f)
    }

    companion object {
        const val CORNER = 26f
        const val FRAME = 7f
        const val INNER = 11f
        const val SUN = 46f
    }
}

/** A short ornament between the first couplet and the rest: a line, a lozenge, a line. */
@Composable
internal fun Modifier.poemDivider(ink: PoemInk = poemInk()): Modifier = remember(ink) {
    Modifier.drawBehind {
        val y = size.height / 2f
        val middle = size.width / 2f
        val gap = size.height * 0.9f
        val reach = size.width * 0.28f
        val gold = ink.gold
        val side = size.height * 0.34f
        listOf(-1f, 1f).forEach { way ->
            val from = Offset(middle + way * gap, y)
            val to = Offset(middle + way * reach, y)
            drawLine(Brush.linearGradient(listOf(gold.mid, gold.mid.copy(alpha = 0f)), from, to), from, to, 1.2f * density)
            drawCircle(gold.mid, 1.6f * density, Offset(middle + way * gap * 0.78f, y))
        }
        rotate(45f, Offset(middle, y)) {
            drawRect(gold.brush(Size(side, side)), Offset(middle - side / 2f, y - side / 2f), Size(side, side))
        }
    }
}.let { this then it }

private const val NASTALIQ_LINE = 2.05f
