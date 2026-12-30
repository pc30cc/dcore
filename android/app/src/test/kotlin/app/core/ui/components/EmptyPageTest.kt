package app.core.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * A page with nothing on it: over its photograph the words begin a little
 * under the middle, wherever the page would have put them, so the face is
 * never covered; on a small phone with large text they move up, only as far
 * as the button needs to stay on the page. A failed page says what happened
 * in its own words, never the server's, and tries again.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class EmptyPageTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    private fun showPhotographed(alignment: Alignment) {
        compose.setContent {
            AppTheme(template = Templates.White) {
                PagePhotoBox(Modifier.fillMaxSize()) {
                    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = alignment) {
                        EmptyState(
                            title = "Nobody here yet",
                            body = "The people you like come here.",
                            action = "See people",
                            onAction = { calls += "go" },
                            photo = R.drawable.empty_calm,
                        )
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun top(text: String) = compose.onNode(hasText(text)).fetchSemanticsNode().boundsInRoot.top
    private fun bottom(text: String) = compose.onNode(hasText(text)).fetchSemanticsNode().boundsInRoot.bottom
    private fun page() = compose.onRoot().fetchSemanticsNode().size.height.toFloat()

    @Test
    fun theWordsLeaveThePhotographFree() {
        showPhotographed(Alignment.Center)
        assertEquals(0.57f, top("Nobody here yet") / page(), 0.02f)
        assertTrue(bottom("See people") < page())
    }

    @Test
    fun soTheyDoOnAPageThatStartsAtItsTop() {
        showPhotographed(Alignment.TopCenter)
        assertEquals(0.57f, top("Nobody here yet") / page(), 0.02f)
    }

    @Test
    @Config(qualifiers = "fa-w320dp-h568dp", fontScale = 1.5f)
    fun onASmallPhoneTheyMoveUpAndTheButtonStays() {
        showPhotographed(Alignment.Center)
        assertTrue("the face stays free", top("Nobody here yet") / page() >= 0.3f)
        assertTrue("the button is on the page", bottom("See people") <= page())
        compose.onNode(hasText("See people")).performSemanticsAction(SemanticsActions.OnClick)
        assertEquals(listOf("go"), calls)
    }

    @Test
    fun aFailedPageSaysItInTheAppsWordsAndTriesAgain() {
        compose.setContent {
            AppTheme(template = Templates.White) {
                var offline by remember { mutableStateOf(true) }
                FailedState(offline = offline, onRetry = {
                    calls += "retry"
                    offline = false
                })
            }
        }
        compose.waitForIdle()
        compose.onAllNodes(hasText("You’re offline")).assertCountEquals(1)
        compose.onNode(hasText("Try again")).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
        compose.onAllNodes(hasText("Something got stuck")).assertCountEquals(1)
        assertEquals(listOf("retry"), calls)
    }

    @Test
    fun aSkeletonGivesWayToWhatItStoodFor() {
        var loading by mutableStateOf(true)
        compose.setContent {
            AppTheme(template = Templates.White) {
                SkeletonSwap(loading = loading, skeleton = { Text("waiting") }) { Text("here") }
            }
        }
        compose.onAllNodes(hasText("waiting")).assertCountEquals(1)
        compose.onAllNodes(hasText("here")).assertCountEquals(0)
        loading = false
        compose.waitForIdle()
        compose.onAllNodes(hasText("waiting")).assertCountEquals(0)
        compose.onAllNodes(hasText("here")).assertCountEquals(1)
    }
}
