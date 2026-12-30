package app.core.feature.chat

import androidx.compose.runtime.Stable
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextDecoration

/** A link in a message: where it stands in the words ([start] until [end]), and what it opens. */
internal data class LinkSpan(val start: Int, val end: Int, val url: String)

/** What follows an address: anything but a space and the signs that quote it. */
private const val REST = """[^\s<>"«»]*"""

/** One or more names with a dot after each, not inside a word, another address or an e-mail's. */
private const val NAMES = """(?<![\p{L}\p{N}@/._-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+"""

/**
 * A link with its scheme or from «www.» on; or only a name, when it ends the
 * way sites do («cafe.ir/menu»). The endings that are also words («call.me»)
 * need a page after them («t.me/cafe»).
 */
private val LINK = Regex(
    """(?i)(?<![a-z0-9@/])(?:https?://|www\.)$REST""" +
        """|$NAMES(?:com|ir|net|org|app|io|info|dev|tv|xyz|tr|uk|eu)(?![\p{L}\p{N}@-]|\.[\p{L}\p{N}])(?:[/?#]$REST)?""" +
        """|$NAMES(?:me|co|be|ly|gl|gg|to|cc|ai|de|page|link|site|shop|online|store|club)/$REST""",
)

/** «https://» is this long: what comes later belongs to the address. */
private const val SCHEME = 8

/** What ends a sentence after a link, and is not the link's. */
private const val AFTER_LINK = ".,!?;:)]}'…،؛؟"

/** The web addresses in [text], as people type them: with their scheme or without it. */
internal fun linksIn(text: String): List<LinkSpan> = LINK.findAll(text).mapNotNull { found ->
    val shown = found.value.trimEnd { it in AFTER_LINK }
    val url = if ("://" in shown.take(SCHEME)) shown else "https://$shown"
    // Nothing after the scheme is not an address.
    if (url.substringAfter("//").count { it == '.' } == 0) null else LinkSpan(found.range.first, found.range.first + shown.length, url)
}.toList()

/** [text] with its [links] underlined, in the bubble's own colour. */
internal fun withLinks(text: String, links: List<LinkSpan>): AnnotatedString =
    if (links.isEmpty()) AnnotatedString(text) else buildAnnotatedString {
        append(text)
        for (link in links) addStyle(SpanStyle(textDecoration = TextDecoration.Underline), link.start, link.end)
    }

/**
 * Which link of a bubble a tap fell on. The bubble has one click and one long
 * press for all of it, so a link inside is told by where the finger was, and
 * a long press on a link still lifts the message.
 */
@Stable
internal class LinkTouch {
    /** Where the finger went down, in the bubble. */
    var at: Offset = Offset.Unspecified
    var bubble: LayoutCoordinates? = null
    var words: LayoutCoordinates? = null
    var lines: TextLayoutResult? = null

    fun link(links: List<LinkSpan>): LinkSpan? {
        val from = bubble?.takeIf { it.isAttached } ?: return null
        val to = words?.takeIf { it.isAttached } ?: return null
        val laid = lines ?: return null
        if (links.isEmpty() || at == Offset.Unspecified) return null
        val p = to.localPositionOf(from, at)
        val line = laid.getLineForVerticalPosition(p.y)
        if (p.y < 0f || p.y > laid.size.height || p.x < laid.getLineLeft(line) || p.x > laid.getLineRight(line)) return null
        val offset = laid.getOffsetForPosition(p)
        return links.firstOrNull { offset >= it.start && offset <= it.end }
    }
}

/**
 * How many emoji [text] is, when it is nothing else and at most
 * [EMOJI_ALONE] of them; 0 otherwise. A family, a flag or a hand with its
 * skin tone is one.
 */
internal fun emojiAlone(text: String): Int {
    val s = text.trim()
    if (s.isEmpty() || s.length > EMOJI_CHARS) return 0
    var count = 0
    var joined = false
    var flag = false
    var i = 0
    while (i < s.length) {
        val c = s.codePointAt(i)
        i += Character.charCount(c)
        when {
            Character.isWhitespace(c) -> flag = false
            c == ZWJ -> joined = count > 0
            // A variation selector, a skin tone or a flag's tag belongs to the emoji before it.
            c == 0xFE0F || c in 0x1F3FB..0x1F3FF || c in 0xE0020..0xE007F -> if (count == 0) return 0
            c in 0x1F1E6..0x1F1FF -> {
                if (!flag) count++
                flag = !flag
            }
            isEmoji(c, s.getOrNull(i)?.code == 0xFE0F) -> {
                if (!joined) count++
                joined = false
                flag = false
            }
            else -> return 0
        }
        if (count > EMOJI_ALONE) return 0
    }
    return count
}

/** At most this many emoji by themselves are drawn large, without a bubble. */
internal const val EMOJI_ALONE = 3

private const val EMOJI_CHARS = 48
private const val ZWJ = 0x200D

/** Whether [c] is drawn as an emoji: the picture blocks always, the older symbols only when they ask for it ([colour]) or have no text form. */
private fun isEmoji(c: Int, colour: Boolean): Boolean = when (c) {
    in 0x1F300..0x1FAFF, in 0x1F000..0x1F2FF -> true
    in 0x2600..0x27BF, in 0x2B00..0x2BFF, in 0x2300..0x23FF, in 0x2190..0x21FF, in 0x25A0..0x25FF -> colour || c in ALWAYS_EMOJI
    0x00A9, 0x00AE, 0x203C, 0x2049, 0x2122, 0x2139, 0x3030, 0x303D, 0x3297, 0x3299 -> colour
    else -> false
}

/** The older symbols phones draw in colour without being asked. */
private val ALWAYS_EMOJI = setOf(
    0x231A, 0x231B, 0x23E9, 0x23EA, 0x23EB, 0x23EC, 0x23F0, 0x23F3, 0x25FD, 0x25FE, 0x2614, 0x2615,
    0x2648, 0x2649, 0x264A, 0x264B, 0x264C, 0x264D, 0x264E, 0x264F, 0x2650, 0x2651, 0x2652, 0x2653,
    0x267F, 0x2693, 0x26A1, 0x26AA, 0x26AB, 0x26BD, 0x26BE, 0x26C4, 0x26C5, 0x26CE, 0x26D4, 0x26EA,
    0x26F2, 0x26F3, 0x26F5, 0x26FA, 0x26FD, 0x2705, 0x270A, 0x270B, 0x2728, 0x274C, 0x274E, 0x2753,
    0x2754, 0x2755, 0x2757, 0x2764, 0x2795, 0x2796, 0x2797, 0x27B0, 0x27BF, 0x2B1B, 0x2B1C, 0x2B50, 0x2B55,
)
