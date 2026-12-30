package app.core.feature.poem

import android.content.Context
import android.graphics.Bitmap
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fa-w411dp-h891dp-xhdpi")
class PoemPictureTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    private fun draw(couplet: Couplet): Bitmap = runBlocking { PoemPicture.draw(context, couplet, "حافظ، غزل ۱", "نام") }

    @Test
    fun `every first couplet of the book fits the page`() = runBlocking {
        // The longest lines of the Divan are the ones that could run over the frame.
        val lines = File("src/main/assets/poems/hafez.txt").readLines().map { it.split('\t') }
        val longest = lines.sortedByDescending { maxOf(it[0].length, it[1].length) }.take(3)
        longest.forEach { halves ->
            val picture = draw(Couplet(halves[0], halves[1]))
            assertEquals(1080 to 1350, picture.width to picture.height)
            // Ink nowhere on the paper's margin, between the frame and the words.
            val margin = (300..1000 step 4).flatMap { y -> listOf(120, 960).map { x -> picture.getPixel(x, y) } }
            assertTrue(halves[0], margin.all { it.isPaper() })
        }
    }

    private fun Int.isPaper() = (this shr 16 and 0xff) > 200 && (this shr 8 and 0xff) > 180
}
