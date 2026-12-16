package app.core.feature.social

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.media.LocalRemoteImages
import app.core.model.SocialCard
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * A person's row in Social: a name too long for the row is cut, while the
 * age after it and the verified badge stay inside the row; the line reads
 * as one text, the name isolated.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w320dp-h700dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SocialPersonRowTest {

    @get:Rule val compose = createComposeRule()

    @Test
    fun aLongNameIsCutWhileTheAgeAndTheBadgeStay() {
        val name = "Bahar Example With A Very Long Family Name"
        compose.setContent {
            AppTheme(template = Templates.of(Templates.WHITE)) {
                CompositionLocalProvider(LocalRemoteImages provides false) {
                    PersonRow(SocialCard("a", name, age = 30, verified = true), emptyMap(), SocialUiState(), onOpen = {}, onWave = {}, onHide = null)
                }
            }
        }
        compose.onNodeWithText("\u2068$name\u2069, 30", useUnmergedTree = true).assertExists()
        val row = compose.onNodeWithTag(ROW_TAG_PREFIX + "a").getBoundsInRoot()
        val badge = compose.onNodeWithContentDescription("Verified", useUnmergedTree = true)
        badge.assertIsDisplayed()
        val seal = badge.getBoundsInRoot()
        assertTrue("badge has its size: $seal", seal.right - seal.left >= 15.dp)
        assertTrue("badge inside the row: $seal in $row", seal.left >= row.left && seal.right <= row.right)
    }
}
