package app.core.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.feature.settings.BrandPage
import app.core.feature.settings.BrandPages
import app.core.i18n.brandString
import app.core.ui.components.AppSnackbar
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The brand's own pages as they stand at the foot of Settings, one, three and all of them, and the small question for a rating over a page. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class OwnPagesTourTest : PictureTour() {

    override val part get() = "o"

    @Test @Config(qualifiers = "+fa") fun pagesPersianLight() = pages()
    @Test @Config(qualifiers = "+fa-night") fun pagesPersianDark() = pages()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f) fun pagesPersianSmallPhoneLargeText() = pages()

    private fun pages() {
        show(emptyMap()) {
            Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg)) {
                Column(Modifier.padding(Space.gutter)) {
                    for (count in listOf(1, 3, BrandPage.entries.size)) BrandPages(BrandPage.entries.take(count).associateWith { "https://app.example/${it.wire}" }, onOpen = {})
                }
                AppSnackbar(
                    brandString(R.string.rating_prompt, brandString(R.string.store_name)),
                    Modifier.align(Alignment.BottomCenter).padding(Space.gutter),
                    action = brandString(R.string.rating_prompt_action),
                    onAction = {},
                )
            }
        }
        write("01-own-pages")
    }
}
