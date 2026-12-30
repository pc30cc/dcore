package app.core.ui.components

import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.Dp
import kotlinx.coroutines.flow.collectLatest

/**
 * The line somebody writes stays in what is seen of the sheet or the page
 * around the field: while it is written, and once the keyboard is up. By
 * itself a field shows its line only as it is tapped, so in a field that
 * grows the writing goes on behind the keyboard.
 *
 * The field says how its words are [laid] out, and [inSight] goes on what
 * holds it. All that stands there under the last line belongs to that line:
 * how much room is left, and what is wrong with it.
 */
@Stable
class LineSight internal constructor() {
    internal val asks = BringIntoViewRequester()
    internal var high by mutableIntStateOf(0)
    var laid by mutableStateOf<TextLayoutResult?>(null)
}

/** The sight of a field that is [focused], its caret at [caret] and its first line [over] below the top of what holds it. */
@Composable
fun rememberLineSight(focused: Boolean, caret: Int, over: Dp): LineSight {
    val sight = remember { LineSight() }
    if (focused) FollowLine(sight, caret, over)
    return sight
}

/** What the line of [sight] is part of, from the top of the field to the last thing said under it. */
fun Modifier.inSight(sight: LineSight): Modifier = onSizeChanged { sight.high = it.height }.bringIntoViewRequester(sight.asks)

@Composable
private fun FollowLine(sight: LineSight, end: Int, over: Dp) {
    val density = LocalDensity.current
    val keyboard = WindowInsets.ime
    val caret by rememberUpdatedState(end)
    LaunchedEffect(sight, density, keyboard, over) {
        snapshotFlow { Written(sight.laid, caret, sight.high, keyboard.getBottom(density)) }.collectLatest { now ->
            // How much is seen around the field then is known once the next frame is laid out.
            withFrameNanos {}
            val text = now.text ?: return@collectLatest
            val at = now.caret.coerceAtMost(text.layoutInput.text.length)
            val line = text.getCursorRect(at).translate(0f, with(density) { over.toPx() })
            val last = text.getLineForOffset(at) == text.lineCount - 1
            // Half of the last line is enough to ask for: a sheet keeps more than that free around what asks. In large words
            // over a keyboard there is room for the line and what is said under it, and for no more.
            sight.asks.bringIntoView(if (last) line.copy(top = line.center.y, bottom = now.high.toFloat()) else line)
        }
    }
}

/** Everything that moves the line that is written, or the room it is seen in. */
private data class Written(val text: TextLayoutResult?, val caret: Int, val high: Int, val keyboard: Int)

/**
 * A field of several lines that grows as it is written in, the line that is
 * written always in sight ([LineSight]). Its first line stands [over] below
 * the field's top, in the frame [decorationBox] draws.
 */
@Composable
internal fun GrowingField(
    value: String,
    onValueChange: (String) -> Unit,
    textStyle: TextStyle,
    cursorBrush: Brush,
    over: Dp,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    interactionSource: MutableInteractionSource = remember { MutableInteractionSource() },
    decorationBox: @Composable (words: @Composable () -> Unit) -> Unit,
) {
    // The words are the caller's; where the caret is among them is the field's own, as in a field that is given a plain string.
    var own by remember { mutableStateOf(TextFieldValue(value)) }
    var told by remember(value) { mutableStateOf(value) }
    val typed = if (own.text == value) own else own.copy(text = value)
    val focused by interactionSource.collectIsFocusedAsState()
    val sight = rememberLineSight(focused, typed.selection.end, over)
    BasicTextField(
        value = typed,
        onValueChange = { next ->
            own = next
            if (next.text != told) {
                told = next.text
                onValueChange(next.text)
            }
        },
        enabled = enabled,
        textStyle = textStyle,
        cursorBrush = cursorBrush,
        interactionSource = interactionSource,
        onTextLayout = { sight.laid = it },
        modifier = modifier.inSight(sight),
        decorationBox = decorationBox,
    )
}
