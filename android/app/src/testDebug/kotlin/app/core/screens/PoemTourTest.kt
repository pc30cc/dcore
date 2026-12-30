package app.core.screens

import android.content.Context
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import app.core.feature.poem.Couplet
import app.core.feature.poem.DailyPoem
import app.core.feature.poem.PoemBook
import app.core.feature.poem.PoemCard
import app.core.feature.poem.PoemPicture
import app.core.feature.poem.PoemScreen
import app.core.feature.poem.SUN_TAG
import app.core.feature.poem.SharedCouplet
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.runBlocking
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** Pictures of the poem's page, its cards and what it sends, for somebody to look at (`SCREENS_DIR`); without it nothing runs. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fa-w411dp-h891dp-xhdpi")
class PoemTourTest {
    @get:Rule
    val rule = createAndroidComposeRule<ComponentActivity>()

    private val dir = System.getenv("SCREENS_DIR")
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val book = PoemBook(context)

    @Before
    fun onlyWhenAsked() = assumeTrue(dir != null)

    private fun save(name: String, picture: Bitmap) = File(dir!!).run {
        mkdirs()
        File(this, "$name.png").outputStream().use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun shot(name: String) = save(name, rule.onRoot().captureToImage().asAndroidBitmap())

    private fun today(number: Int, opened: Boolean) = runBlocking { DailyPoem.Today(1, book.ghazal(number)!!, opened) }

    private fun show(template: AppTemplate, content: @Composable () -> Unit) = rule.setContent { AppTheme(template = template, content = content) }

    @Test
    fun wishLight() = wish(Templates.White, "wish-light")

    @Test
    fun wishDark() = wish(Templates.Neon, "wish-dark")

    private fun wish(template: AppTemplate, name: String) {
        rule.mainClock.autoAdvance = false
        show(template) { PoemScreen(today(184, false), {}, {}, { _, _ -> }) }
        rule.mainClock.advanceTimeBy(600)
        shot(name)
        rule.onNodeWithTag(SUN_TAG).performTouchInput { down(center) }
        rule.waitForIdle()
        rule.mainClock.advanceTimeBy(900)
        shot("$name-held")
    }

    @Test
    fun pageLight() = page(Templates.White, 184, "page-light")

    @Test
    fun pageDark() = page(Templates.Neon, 255, "page-dark")

    private fun page(template: AppTemplate, number: Int, name: String) {
        rule.mainClock.autoAdvance = false
        show(template) { PoemScreen(today(number, true), {}, {}, { _, _ -> }) }
        rule.mainClock.advanceTimeBy(600)
        shot(name)
    }

    @Test
    fun cardsLight() = cards(Templates.White, "cards-light")

    @Test
    fun cardsDark() = cards(Templates.Neon, "cards-dark")

    private fun cards(template: AppTemplate, name: String) {
        val couplets = runBlocking { listOf("a", "b").map { book.shared(it)!! } }
        val waiting = today(1, false)
        val open = today(22, true)
        rule.mainClock.autoAdvance = false
        show(template) {
            Column(Modifier.fillMaxSize().background(template.colors.bg).padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                PoemCard(waiting, {})
                PoemCard(open, {})
                couplets.forEach { SharedCouplet(it) }
            }
        }
        rule.mainClock.advanceTimeBy(600)
        shot(name)
    }

    @Test
    fun pictures() = runBlocking {
        listOf(184 to 0, 152 to 0, 255 to 0).forEach { (number, at) ->
            val couplet: Couplet = book.ghazal(number)!!.couplets[at]
            save("picture-$number", PoemPicture.draw(context, couplet, "حافظ، غزل ۱۸۴", "دوستی"))
        }
    }
}
