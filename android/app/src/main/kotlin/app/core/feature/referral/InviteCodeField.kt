package app.core.feature.referral

import android.content.ClipDescription
import android.content.ClipboardManager
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PointMode
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import app.core.R
import app.core.i18n.brandString
import app.core.model.ReferralCodes
import app.core.ui.components.AuroraLights
import app.core.ui.components.TextAction
import app.core.ui.components.auroraColors
import app.core.ui.components.slowDrift
import app.core.ui.theme.AppTheme
import app.core.ui.theme.LocalReducedMotion
import app.core.ui.theme.Motion
import app.core.ui.theme.Touch
import app.core.ui.theme.rememberHaptics
import kotlin.math.asin
import kotlinx.coroutines.delay

/**
 * The field for a friend's code: a coupon with eight places, four on each
 * side of the line where it tears, always from left to right as codes are.
 * One text field underneath takes the keyboard, and a paste, be it all of
 * the message the code came in; the places only draw what it holds. What is
 * refused shakes it, and a code that was refused stands in `--error` until
 * it is changed; once saved, the coupon fills with the festive ground from
 * its first letter to its last. [ready] opens the keyboard with the page.
 */
@Composable
internal fun InviteCodeField(state: CodeState, onWrite: (String) -> Unit, onSend: () -> Unit, modifier: Modifier = Modifier, ready: Boolean = false) {
    val focus = remember { FocusRequester() }
    var focused by remember { mutableStateOf(false) }
    val shake = remember { Animatable(0f) }
    val still = LocalReducedMotion.current
    val haptics = rememberHaptics()
    // What was refused before the page was made again was felt then.
    val felt = remember { intArrayOf(state.refusals) }
    LaunchedEffect(state.refusals) {
        val news = state.refusals > felt[0]
        felt[0] = state.refusals
        if (!news) return@LaunchedEffect
        haptics(Touch.Refuse)
        if (!still) for (x in SHAKE) shake.animateTo(x, tween(SHAKE_MS))
    }
    LaunchedEffect(state.saved) { if (state.saved) haptics(Touch.Success) }
    LaunchedEffect(ready) { if (ready) runCatching { focus.requestFocus() } }

    val label = brandString(R.string.invite_your_code)
    val problem = state.problem?.let { brandString(it.words) }
    // Letter by letter: as a word it would be read as nothing at all.
    val none = brandString(R.string.invite_code_placeholder)
    val spelled = remember(state.code, none) { state.code.toList().joinToString(" ").ifEmpty { none } }
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        BasicTextField(
            // The selection always sits at the end: the places have no caret to move.
            value = TextFieldValue(state.code, TextRange(state.code.length)),
            onValueChange = { if (it.text != state.code) onWrite(it.text) },
            enabled = !state.saved && !state.over,
            singleLine = true,
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.Characters,
                autoCorrectEnabled = false,
                keyboardType = KeyboardType.Ascii,
                imeAction = ImeAction.Done,
            ),
            keyboardActions = KeyboardActions(onDone = { onSend() }),
            cursorBrush = SolidColor(Color.Transparent),
            modifier = modifier
                .widthIn(max = CouponLayout.widest)
                .fillMaxWidth()
                .focusRequester(focus)
                .onFocusChanged { focused = it.isFocused }
                .semantics {
                    contentDescription = label
                    stateDescription = spelled
                    if (problem != null) error(problem)
                }
                .testTag(CLAIM_TAG),
            decorationBox = { field ->
                Box {
                    // The real field stays in the tree for the keyboard and the paste menu, drawn invisibly behind the places.
                    Box(Modifier.matchParentSize().graphicsLayer { alpha = 0f }) { field() }
                    Coupon(state, focused, Modifier.graphicsLayer { translationX = shake.value * density })
                }
            },
        )
    }
}

/** The coupon, its places and the letters in them. */
@Composable
private fun Coupon(state: CodeState, focused: Boolean, modifier: Modifier) {
    val t = AppTheme.template
    val still = LocalReducedMotion.current
    val red = state.problem?.lies == CodeProblem.Lies.InTheCode
    val lit = animateFloatAsState(if (state.saved) 1f else 0f, tween(if (still) Motion.REDUCED_MS else FILL_MS, easing = Motion.Standard), label = "saved")
    val edge = animateColorAsState(if (red) t.colors.error else t.colors.lineStrong, tween(if (still) 0 else Motion.SHORT_MS), label = "edge")
    val words = animateColorAsState(if (red) t.colors.error else t.colors.text, tween(if (still) 0 else Motion.INSTANT_MS), label = "words")
    val before = lettersBefore(state.code)
    BoxWithConstraints(
        modifier.fillMaxWidth().height(CouponLayout.height * LocalDensity.current.fontScale.coerceIn(1f, CouponLayout.TALLER)).drawWithCache {
            val cut = couponPath(size, this)
            val line = CouponLayout.edge.toPx()
            val along = couponPath(size, this, inside = line / 2f)
            val lights = AuroraLights(auroraColors(t), size)
            val from = CouponLayout.bite.toPx() + CouponLayout.hole.toPx() * 2
            val holes = generateSequence(from) { it + CouponLayout.holeEvery.toPx() }.takeWhile { it <= size.height - from }.map { Offset(size.width / 2f, it) }.toList()
            val light = LeaningLight(size.height * 1.6f, size.height, strongest = 0.5f)
            onDrawBehind {
                val done = lit.value
                drawPath(cut, t.colors.surfaceField)
                if (done > 0f) {
                    clipPath(cut) {
                        // A light goes over it and leaves the colours behind.
                        clipPath(light.behind(size.width, done)) { lights.draw(this) }
                        if (done < 1f && !still) light.leading(this, size.width, done)
                    }
                }
                drawPoints(holes, PointMode.Points, lerp(t.colors.lineStrong, Color.White.copy(alpha = 0.7f), done), strokeWidth = CouponLayout.hole.toPx(), cap = StrokeCap.Round)
                if (done < 1f) drawPath(along, edge.value, alpha = 1f - done, style = Stroke(line))
            }
        },
        contentAlignment = Alignment.Center,
    ) {
        val place = (maxWidth - CouponLayout.side * 2 - CouponLayout.middle) / ReferralCodes.LENGTH
        // The same for all of them, and none ever cut: on a narrow phone, or with large text, they are written smaller.
        val size = with(LocalDensity.current) { minOf(t.type.number.fontSize.toPx(), (place * CouponLayout.LETTER).toPx()).toSp() }
        Row(Modifier.fillMaxHeight().padding(horizontal = CouponLayout.side), verticalAlignment = Alignment.CenterVertically) {
            for (i in 0 until ReferralCodes.LENGTH) {
                if (i == ReferralCodes.LENGTH / 2) Spacer(Modifier.width(CouponLayout.middle))
                val letter = state.code.getOrNull(i)
                val next = i == state.code.length && focused && !state.saved
                val beat = if (next) slowDrift(BEAT_MS) else null
                Box(
                    Modifier.width(place).fillMaxHeight().drawBehind {
                        if (letter != null) return@drawBehind
                        // Where the next one lands the line is lit, and beats.
                        val line = CouponLayout.line.toPx()
                        val y = this.size.height / 2f + CouponLayout.lineLow.toPx()
                        val inset = CouponLayout.lineInset.toPx()
                        drawLine(if (next) t.colors.primary else t.colors.lineStrong, Offset(inset, y), Offset(this.size.width - inset, y), line, StrokeCap.Round, alpha = if (next) 1f - 0.6f * (beat?.value ?: 0f) else 1f)
                    },
                    contentAlignment = Alignment.Center,
                ) {
                    if (letter != null) {
                        val pop = popping(letter, (i - before).coerceAtLeast(0))
                        BasicText(
                            letter.toString(),
                            Modifier.graphicsLayer {
                                alpha = (pop.value * 2f).coerceIn(0f, 1f)
                                scaleX = POP_FROM + (1f - POP_FROM) * pop.value
                                scaleY = scaleX
                            },
                            style = t.type.number.copy(fontFamily = t.type.fontLat, fontSize = size),
                            color = { lerp(words.value, Color.White, (lit.value * ReferralCodes.LENGTH - i).coerceIn(0f, 1f)) },
                            softWrap = false,
                            maxLines = 1,
                        )
                    }
                }
            }
        }
    }
}

/** How many letters there were before the last ones came or went: those that come together run in one after the other. */
@Composable
private fun lettersBefore(code: String): Int {
    val seen = remember { intArrayOf(code.length, code.length) }
    if (seen[1] != code.length) {
        seen[0] = seen[1]
        seen[1] = code.length
    }
    return seen[0]
}

/** 0 to 1 as [letter] pops into its place, a little later for each that came with it and stands before it. */
@Composable
private fun popping(letter: Char, late: Int): State<Float> {
    val still = LocalReducedMotion.current
    val pop = remember(letter) { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(pop) {
        if (pop.value < 1f) {
            delay(late * RUN_MS)
            pop.animateTo(1f, spring(dampingRatio = 0.5f, stiffness = 620f))
        }
    }
    return pop.asState()
}

/**
 * Round corners, and a bite out of the upper and the lower edge in the
 * middle, where it tears; so far [inside] of that everywhere for a line
 * along it, whose outer half would else be cut off by what it lies in.
 */
private fun couponPath(size: Size, density: Density, inside: Float = 0f): Path = with(density) {
    val corner = CouponLayout.corner.toPx()
    val round = corner - inside
    val bite = CouponLayout.bite.toPx() + inside
    val (w, h) = size.width to size.height
    // Where the edge meets the bite: from there down it is no longer half a circle.
    val less = Math.toDegrees(asin(inside / bite).toDouble()).toFloat()
    Path().apply {
        moveTo(corner, inside)
        arcTo(Rect(Offset(w / 2f, 0f), bite), 180f - less, 2f * less - 180f, false)
        arcTo(Rect(Offset(w - corner, corner), round), -90f, 90f, false)
        arcTo(Rect(Offset(w - corner, h - corner), round), 0f, 90f, false)
        arcTo(Rect(Offset(w / 2f, h), bite), -less, 2f * less - 180f, false)
        arcTo(Rect(Offset(corner, h - corner), round), 90f, 90f, false)
        arcTo(Rect(Offset(corner, corner), round), 180f, 90f, false)
        close()
    }
}

/**
 * «بچسبون», while something written was copied. Android tells everybody
 * when an app reads what was copied, so it is read only when this is
 * touched; until then it is known only that there are words.
 */
@Composable
internal fun PasteAction(onPaste: (String) -> Unit, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val board = remember(context) { context.getSystemService(ClipboardManager::class.java) }
    // Copied in another app: known when this one is in front again.
    val inFront = LocalWindowInfo.current.isWindowFocused
    val written = remember(board, inFront) {
        val what = runCatching { board?.primaryClipDescription }.getOrNull()
        what != null && (what.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN) || what.hasMimeType(ClipDescription.MIMETYPE_TEXT_HTML))
    }
    if (!written) return
    TextAction(
        brandString(R.string.invite_code_paste),
        {
            val words = runCatching { board?.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text }.getOrNull()
            onPaste(words?.take(CodeText.MOST)?.toString().orEmpty())
        },
        modifier.testTag(PASTE_TAG),
    )
}

/** The field for another's code, and the way to paste into it, for tests. */
internal const val CLAIM_TAG = "invite.claim"
internal const val PASTE_TAG = "invite.paste"

/** The shake of what is refused: how far to each side, one after the other, and how long each takes. */
private val SHAKE = listOf(14f, -12f, 9f, -6f, 3f, 0f)
private const val SHAKE_MS = 40
private const val FILL_MS = 760
private const val BEAT_MS = 620
private const val POP_FROM = 0.4f
private const val RUN_MS = 45L

private object CouponLayout {
    val widest = 400.dp
    val height = 80.dp

    /** With large text it grows by this much at most: the letters keep to their places. */
    const val TALLER = 1.3f
    val corner = 20.dp
    val bite = 8.dp
    val side = 14.dp
    val middle = 22.dp
    val edge = 1.5.dp
    val hole = 3.dp
    val holeEvery = 8.dp
    val line = 2.5.dp
    val lineLow = 16.dp
    val lineInset = 5.dp

    /** A letter's size, as a share of its place. */
    const val LETTER = 0.94f
}
