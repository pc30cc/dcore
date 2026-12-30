package app.core.feature.auth

import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** The page of an account that is not in: a decision that arrives while it is read further down is seen, not only heard. */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w320dp-h480dp")
class StatePageTest {

    @get:Rule val compose = createComposeRule()

    @Test
    fun newsBringsThePageBackToItsTop() {
        var title by mutableStateOf("Being looked at")
        compose.setContent {
            AppTheme(template = Templates.White) {
                StatePage(title = title, body = "A line", picture = {}) { repeat(30) { Text("Step $it") } }
            }
        }
        compose.onNodeWithText("Step 29").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Being looked at").assertIsNotDisplayed()
        title = "It needs a change"
        compose.onNodeWithText("It needs a change").assertIsDisplayed()
    }
}
