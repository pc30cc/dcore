package app.core.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.settings.TemplateSheet
import app.core.template.TemplateRule
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The sheets of Settings that draw something of their own: the templates as small pages of the app. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class SettingsSheetsTourTest : PictureTour() {

    override var part = "sheet-"

    @Test @Config(qualifiers = "+fa") fun templatesLight() = templates()
    @Test @Config(qualifiers = "+fa-night") fun templatesDark() = templates()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun templatesLargeText() = templates()

    private fun templates() {
        var choice by mutableStateOf(TemplateRule.DEFAULT)
        show(emptyMap()) {
            Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg)) {
                TemplateSheet(choice, listOf(Templates.WHITE, Templates.NEON), drawn = AppTheme.template.id, onDismiss = {}, onChoose = { choice = it })
            }
        }
        write("templates")
        compose.onNode(hasText("تیره") and hasClickAction()).performClick()
        compose.waitForIdle()
        write("templates-dark-chosen")
    }
}
