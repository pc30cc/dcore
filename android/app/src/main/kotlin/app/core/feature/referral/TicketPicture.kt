package app.core.feature.referral

import android.content.Context
import android.graphics.Bitmap
import androidx.compose.runtime.Immutable
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.font.createFontFamilyResolver
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import app.core.common.runCatchingUnlessCancelled
import app.core.media.SharedPictures
import app.core.ui.components.AuroraLights
import app.core.ui.components.auroraColors
import app.core.ui.components.heartPath
import app.core.ui.theme.LatinFamily
import app.core.ui.theme.PersianFamily
import app.core.ui.theme.Templates
import app.core.ui.theme.Trimmed
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** What is written on a ticket, in the words of whoever will hold it. */
@Immutable
internal data class TicketWords(
    val app: String,
    /** «بلیت دعوت». */
    val kind: String,
    /** «نگار دعوتت کرده». */
    val from: String,
    /** «هر دوتون یه بوست می‌گیرین»; null where the holder gets nothing. */
    val gift: String?,
    /** When the gift comes. */
    val giftWhen: String?,
    /** «کد دعوت». */
    val codeName: String,
    val code: String,
    val link: String,
) {
    /** The link as somebody would type it from the picture. */
    val address: String get() = link.substringAfter("://")
}

/**
 * The ticket as a picture to send: 1080 by 1350, the same for every phone,
 * text size and template. It carries a first name, the code and the link:
 * never a photo, and nothing that says who is a member.
 */
internal object TicketPicture {
    const val WIDTH = 1080
    const val HEIGHT = 1350

    /** Draws the ticket and opens the share sheet on it with [message]; false when that failed. */
    suspend fun send(context: Context, words: TicketWords, direction: LayoutDirection, message: String, title: String): Boolean {
        val picture = runCatchingUnlessCancelled { draw(context, words, direction) }.getOrNull() ?: return false
        return SharedPictures.send(context, picture, "ticket", title, message)
    }

    suspend fun draw(context: Context, words: TicketWords, direction: LayoutDirection): Bitmap = withContext(Dispatchers.Default) {
        val density = Density(SCALE)
        val image = ImageBitmap(WIDTH, HEIGHT)
        val pen = Pen(TextMeasurer(createFontFamilyResolver(context.applicationContext), density, direction), direction)
        val qr = TicketQr.of(words.link)
        CanvasDrawScope().draw(density, direction, Canvas(image), Size(WIDTH.toFloat(), HEIGHT.toFloat())) { page(pen, words, qr) }
        image.asAndroidBitmap()
    }

    /** Writes in the ticket's one hand. */
    private class Pen(private val measurer: TextMeasurer, private val direction: LayoutDirection) {
        val rtl get() = direction == LayoutDirection.Rtl

        fun line(text: String, size: Float, weight: FontWeight, width: Float, alpha: Float = 1f, lines: Int = 1): TextLayoutResult = measurer.measure(
            text,
            TextStyle(
                fontFamily = if (rtl) PersianFamily else LatinFamily,
                fontWeight = weight,
                fontSize = size.sp,
                color = Color.White.copy(alpha = alpha),
                textAlign = TextAlign.Center,
                textDirection = if (rtl) TextDirection.Rtl else TextDirection.Ltr,
                lineBreak = LineBreak.Heading,
                platformStyle = Trimmed,
            ),
            maxLines = lines,
            constraints = Constraints(maxWidth = width.toInt()),
        )

        /** The largest of [sizes] that keeps [text] whole on one line, or on two at the last of them. */
        fun title(text: String, sizes: IntProgression, width: Float): TextLayoutResult =
            sizes.firstNotNullOfOrNull { size -> line(text, size.toFloat(), FontWeight.Bold, width).takeUnless { it.hasVisualOverflow } }
                ?: line(text, sizes.last.toFloat(), FontWeight.Bold, width, lines = 2)

        /** An address or a code, whole on one line whatever its length: the largest of [sizes] that fits. */
        fun latin(text: String, sizes: IntProgression, width: Float, spacing: Float, alpha: Float = 1f): TextLayoutResult =
            sizes.firstNotNullOfOrNull { size -> latin(text, size.toFloat(), spacing, alpha).takeIf { it.size.width <= width } } ?: latin(text, sizes.last.toFloat(), spacing, alpha)

        private fun latin(text: String, size: Float, spacing: Float, alpha: Float): TextLayoutResult = measurer.measure(
            text,
            TextStyle(
                fontFamily = LatinFamily,
                fontWeight = FontWeight.Bold,
                fontSize = size.sp,
                letterSpacing = spacing.em,
                color = Color.White.copy(alpha = alpha),
                textDirection = TextDirection.Ltr,
                platformStyle = Trimmed,
            ),
            softWrap = false,
            maxLines = 1,
        )
    }

    private fun DrawScope.page(pen: Pen, words: TicketWords, qr: TicketQr) {
        AuroraLights(auroraColors(Templates.White), size).draw(this)
        HEARTS.forEach { heart(it) }
        val paper = Size(size.width - 2 * SIDE.toPx(), PAPER.toPx())
        val address = pen.latin(words.address, 13 downTo 6, paper.width, 0.01f, alpha = 0.92f)
        val top = TOP.toPx()
        // A little askew, as something laid down by a hand; a camera reads it all the same.
        rotate(LEAN, Offset(size.width / 2f, top + paper.height / 2f)) {
            translate(SIDE.toPx(), top) { ticket(pen, words, qr, paper) }
        }
        val under = top + paper.height
        drawText(address, topLeft = Offset((size.width - address.size.width) / 2f, under + (size.height - under - address.size.height) / 2f + FOOT_LOW.toPx()))
    }

    private fun DrawScope.ticket(pen: Pen, words: TicketWords, qr: TicketQr, paper: Size) {
        val pad = PAD.toPx()
        val inner = paper.width - 2 * pad
        val stub = STUB.toPx()
        val tear = paper.height - stub
        fun centred(text: TextLayoutResult, y: Float): Float {
            drawText(text, topLeft = Offset((paper.width - text.size.width) / 2f, y))
            return y + text.size.height
        }

        // What stands over the code decides how much room is left for it.
        val app = pen.line(words.app, 14f, FontWeight.Bold, inner / 2f - HEAD_HEART.toPx() - HEAD_HEART_GAP.toPx())
        val kind = pen.line(words.kind, 12f, FontWeight.Medium, inner / 2f, alpha = 0.88f)
        val from = pen.title(words.from, 28 downTo 20, inner)
        val gift = words.gift?.let { pen.line(it, 15f, FontWeight.Bold, inner, lines = 2) }
        val giftWhen = words.giftWhen?.let { pen.line(it, 11.5f, FontWeight.Normal, inner, alpha = 0.88f, lines = 2) }
        val headTop = HEAD_TOP.toPx()
        val fromTop = headTop + app.size.height + HEAD_GAP.toPx()
        val said = fromTop + from.size.height + (gift?.size?.height ?: 0) + (giftWhen?.size?.height ?: 0)
        val room = tear - said - 2 * TILE_GAP.toPx()
        val tile = room.coerceAtMost(TILE_MOST.toPx())
        val tileTop = said + (tear - said - tile) / 2f

        TicketArt(paper, stub, Offset(paper.width / 2f, tileTop + tile / 2f), this).draw(this)

        // A heart before the app's name, and what this is at the other end.
        val heart = HEAD_HEART.toPx()
        val past = heart + HEAD_HEART_GAP.toPx()
        translate(if (pen.rtl) paper.width - pad - heart / 2f else pad + heart / 2f, headTop + app.size.height / 2f) { scale(heart, heart, Offset.Zero) { drawPath(heartPath(), Color.White) } }
        drawText(app, topLeft = Offset(if (pen.rtl) paper.width - pad - past - app.size.width else pad + past, headTop))
        val end = if (pen.rtl) pad else paper.width - pad - kind.size.width
        drawText(kind, topLeft = Offset(end, headTop + (app.size.height - kind.size.height) / 2f))
        var y = centred(from, fromTop)
        gift?.let { y = centred(it, y) }
        giftWhen?.let { centred(it, y) }
        codeTile(qr, Offset((paper.width - tile) / 2f, tileTop), tile)

        val name = pen.line(words.codeName, 12f, FontWeight.Medium, inner, alpha = 0.88f)
        val code = pen.latin(words.code, 30 downTo 20, inner, CODE_SPACING)
        val codeTop = tear + (stub - name.size.height - code.size.height) / 2f
        centred(code, centred(name, codeTop))
    }

    private fun DrawScope.heart(h: Heart) {
        val side = h.size.dp.toPx()
        translate(size.width * h.x, size.height * h.y) {
            rotate(h.turn, Offset.Zero) {
                scale(side, side, Offset.Zero) {
                    drawPath(heartPath(), Brush.linearGradient(listOf(Color.White.copy(alpha = h.alpha), Color.White.copy(alpha = h.alpha * 0.35f)), Offset(-0.4f, -0.4f), Offset(0.4f, 0.4f)))
                }
            }
        }
    }

    private class Heart(val x: Float, val y: Float, val size: Float, val turn: Float, val alpha: Float)

    /** They float around the ticket and behind it, as shares of the picture. */
    private val HEARTS = listOf(
        Heart(0.055f, 0.13f, 34f, -18f, 0.34f),
        Heart(0.95f, 0.235f, 46f, 16f, 0.3f),
        Heart(0.045f, 0.62f, 52f, 14f, 0.24f),
        Heart(0.965f, 0.7f, 30f, -20f, 0.34f),
        Heart(0.13f, 0.935f, 22f, -12f, 0.34f),
        Heart(0.885f, 0.945f, 28f, 14f, 0.28f),
        Heart(0.8f, 0.03f, 20f, -14f, 0.32f),
    )

    /** Three pixels to a dp: the picture is laid out as a phone 360 dp wide. */
    private const val SCALE = 3f
    private const val LEAN = -2f
    private const val CODE_SPACING = 0.14f
    private val SIDE = 28.dp
    private val TOP = 26.dp
    private val PAPER = 372.dp
    private val PAD = 20.dp
    private val HEAD_TOP = 16.dp
    private val HEAD_GAP = 8.dp
    private val HEAD_HEART = 14.dp
    private val HEAD_HEART_GAP = 7.dp
    private val STUB = 78.dp
    private val TILE_GAP = 12.dp
    private val TILE_MOST = 176.dp
    private val FOOT_LOW = 3.dp
}
