package app.core.feature.referral

import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import android.os.Looper
import androidx.compose.ui.unit.LayoutDirection
import androidx.test.core.app.ApplicationProvider
import kotlin.math.cos
import kotlin.math.sin
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The ticket that is sent: the size it is made for, away from the main thread, and with a code in it that a camera can read. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fa-w411dp-h891dp-xhdpi")
class TicketPictureTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    private val words = TicketWords(
        app = "نام", kind = "بلیت دعوت", from = "نگار دعوتت کرده", gift = "هر دوتون یه بوست می‌گیرین", giftWhen = "عکست که تأیید بشه، می‌رسه",
        codeName = "کد دعوت", code = "K7M2Q9TX", link = "https://link.example.com/i/K7M2Q9TX",
    )

    private fun draw(words: TicketWords = this.words, direction: LayoutDirection = LayoutDirection.Rtl, context: Context = this.context): Bitmap =
        runBlocking { TicketPicture.draw(context, words, direction) }

    @Test
    fun itIsAsLargeAsItIsMadeForWhateverStandsOnIt() {
        for (each in listOf(
            words,
            words.copy(gift = null, giftWhen = null),
            words.copy(from = "یک نام خیلی خیلی بلند که در یک خط جا نمی‌شود دعوتت کرده"),
        )) {
            val picture = draw(each)
            assertEquals(1080 to 1350, picture.width to picture.height)
        }
    }

    @Test
    fun itIsDrawnAwayFromTheMainThread() {
        val used = mutableListOf<Boolean>()
        val watching = object : ContextWrapper(context) {
            override fun getApplicationContext(): Context {
                used += Looper.myLooper() == Looper.getMainLooper()
                return context
            }
        }
        assertEquals(Looper.getMainLooper(), Looper.myLooper())
        draw(context = watching)
        assertFalse("nothing was drawn", used.isEmpty())
        assertFalse("on the main thread", used.any { it })
    }

    @Test
    fun aCameraFindsTheCodeInItDotByDot() {
        val qr = TicketQr.of(words.link)
        val ends = listOf(0 until EYE, qr.modules - EYE until qr.modules)
        // The eyes are known by their rings; their soft corners carry nothing.
        val dots = (0 until qr.modules).flatMap { y -> (0 until qr.modules).map { x -> x to y } }
            .filterNot { (x, y) -> (x in ends[0] && (y in ends[0] || y in ends[1])) || (x in ends[1] && y in ends[0]) }
        for (direction in LayoutDirection.entries) {
            for (each in listOf(words, words.copy(gift = null, giftWhen = null))) {
                val reader = Reader(draw(each, direction), qr.modules)
                assertTrue("$direction: the three eyes are not seen", reader.sees)
                val wrong = dots.filter { (x, y) -> qr.shows(x, y)?.let { it != reader.dark(x, y) } == true }
                assertEquals("$direction: dots that read as something else", emptyList<Pair<Int, Int>>(), wrong)
            }
        }
    }

    @Test
    fun aLongAddressStaysWhole() {
        val picture = draw(words.copy(link = "https://a-much-longer-address-of-a-brand.example.com/i/K7M2Q9TX"))
        val foot = (1_200 until 1_350).flatMap { y -> ((0 until 40) + (1_040 until 1_080)).map { x -> picture.getPixel(x, y) } }
        assertEquals(0, foot.count { (it and 0xff) > 235 && (it shr 8 and 0xff) > 235 && (it shr 16 and 0xff) > 235 })
    }

    @Test
    fun theHeartTakesLessThanACodeCanLose() {
        // The longest address a brand is likely to have, and a short one.
        for (link in listOf(words.link, "https://a.example/i/K7M2Q9TX", "https://a-much-longer-address-of-a-brand.example.com/i/K7M2Q9TX")) {
            val qr = TicketQr.of(link)
            val all = qr.modules * qr.modules
            val lost = (0 until all).count { qr.shows(it % qr.modules, it / qr.modules) == null }
            assertTrue("$link: $lost of $all", lost > 0 && lost < all * 0.09f)
            // The three eyes, and the light around them, are whole.
            for ((x, y) in listOf(0 to 0, qr.modules - 7 to 0, 0 to qr.modules - 7)) {
                assertEquals(true, qr.shows(x, y))
                assertEquals(true, qr.shows(x + 3, y + 3))
                assertEquals(false, qr.shows(x + 1, y + 1))
            }
            assertNull(qr.shows(qr.modules / 2, qr.modules / 2))
        }
    }

    private data class Point(val x: Double, val y: Double)

    /**
     * Reads a code out of a picture as a camera does: it looks for the three
     * eyes, and between their middles it knows where each dot stands. The
     * ticket lies two degrees askew, and its code is as large as the words
     * leave it room.
     */
    private class Reader(picture: Bitmap, private val modules: Int) {
        private val width = picture.width
        private val pixels = IntArray(width * picture.height).also { picture.getPixels(it, 0, width, 0, 0, width, picture.height) }
        private val askew = Math.toRadians(-2.0).let { cos(it) to sin(it) }

        /** How many squares lie between the middles of two eyes. */
        private val between = modules - EYE

        /** The middles of the three eyes, upper left, upper right and lower left; empty when they are not seen. */
        private val eyes: List<Point> = run {
            // Wherever all three are seen at once with squares of one size: all around the right place, so the middle of those is near it.
            val seen = buildList {
                for (tenths in 80..240 step 2) {
                    val side = tenths / 10.0
                    for (y in 250..900 step 3) for (x in 150..700 step 3) Point(x.toDouble(), y.toDouble()).let { at -> if (EYES.all { eye(place(at, it, side), side) }) add(at to side) }
                }
            }
            if (seen.isEmpty()) return@run emptyList()
            val near = Point(seen.map { it.first.x }.average(), seen.map { it.first.y }.average())
            val side = seen.map { it.second }.average()
            EYES.map { middle(place(near, it, side), side) }
        }

        val sees get() = eyes.isNotEmpty()

        fun dark(column: Int, row: Int): Boolean {
            val (corner, right, down) = eyes
            val along = (column - EYE / 2) / between.toDouble()
            val below = (row - EYE / 2) / between.toDouble()
            return dark(
                corner.x + along * (right.x - corner.x) + below * (down.x - corner.x),
                corner.y + along * (right.y - corner.y) + below * (down.y - corner.y),
            )
        }

        /** Where an eye lies when the first one is at [at] and a square is [side] wide. */
        private fun place(at: Point, eye: Pair<Int, Int>, side: Double) = at.moved(eye.first * between * side, eye.second * between * side)

        /** A dark middle, a light ring around it and a dark one around that, in all four directions. */
        private fun eye(at: Point, side: Double): Boolean =
            dark(at.x, at.y) && WAYS.all { (dx, dy) -> (1..3).all { ring -> at.moved(dx * ring * side, dy * ring * side).let { dark(it.x, it.y) } == (ring != 2) } }

        /** The middle of what is dark within an eye's light ring. */
        private fun middle(near: Point, side: Double): Point {
            val reach = (side * 2.2).toInt()
            val found = (-reach..reach).flatMap { down -> (-reach..reach).map { right -> Point(near.x + right, near.y + down) } }.filter { dark(it.x, it.y) }
            return Point(found.map { it.x }.average(), found.map { it.y }.average())
        }

        /** So far [right] and [down], in the code's own directions. */
        private fun Point.moved(right: Double, down: Double) = Point(x + right * askew.first - down * askew.second, y + right * askew.second + down * askew.first)

        private fun dark(x: Double, y: Double): Boolean {
            val color = pixels.getOrElse(y.toInt() * width + x.toInt()) { -1 }
            return (color shr 16 and 0xff) * 0.299 + (color shr 8 and 0xff) * 0.587 + (color and 0xff) * 0.114 < 140
        }
    }

    private companion object {
        /** An eye's side, in squares. */
        const val EYE = 7
        val EYES = listOf(0 to 0, 1 to 0, 0 to 1)
        val WAYS = listOf(1 to 0, -1 to 0, 0 to 1, 0 to -1)
    }
}
