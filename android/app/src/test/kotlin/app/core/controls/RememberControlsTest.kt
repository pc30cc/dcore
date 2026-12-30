package app.core.controls

import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.common.FakeClock
import app.core.model.Controls
import app.core.model.SwitchControl
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** When a phone takes the panel's word over: at once, or when the place is opened anew, so that nothing moves under a finger. */
@RunWith(AndroidJUnit4::class)
class RememberControlsTest {

    @get:Rule val compose = createComposeRule()

    private class Phone : LifecycleOwner {
        override val lifecycle = LifecycleRegistry(this)
    }

    private val now = SwitchControl("now", own = true)
    private val later = SwitchControl("later", own = true, later = true)
    private val clock = FakeClock()
    private val phone = Phone()
    private var said by mutableStateOf<Controls?>(null)
    private var built by mutableStateOf(Controls.Own)

    private fun off() = Controls(JsonObject(mapOf("now" to JsonPrimitive(false), "later" to JsonPrimitive(false))))

    private fun show() {
        compose.runOnUiThread { phone.lifecycle.currentState = Lifecycle.State.RESUMED }
        compose.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides phone) {
                CompositionLocalProvider(LocalControls provides rememberControls(said, clock, built)) {
                    Text("${rememberControl(now)} ${rememberControl(later)}", Modifier.testTag("says"))
                }
            }
        }
    }

    private fun says(now: Boolean, later: Boolean) = compose.onNode(hasTestTag("says")).assertTextEquals("$now $later")

    /** Away for [ms], and back. */
    private fun away(ms: Long) {
        compose.runOnUiThread { phone.lifecycle.currentState = Lifecycle.State.CREATED }
        clock.advance(ms)
        compose.runOnUiThread { phone.lifecycle.currentState = Lifecycle.State.RESUMED }
        compose.waitForIdle()
    }

    @Test
    fun theFirstCopyIsTakenAtOnceWhateverItSays() {
        show()
        says(now = true, later = true)
        compose.runOnUiThread { said = off() }
        compose.waitForIdle()
        says(now = false, later = false)
    }

    @Test
    fun theDayOfTheBuildStandsInUntilTheFirstCopy() {
        show()
        says(now = true, later = true)
        // Read a moment after the start: nothing was drawn from the app's own yet.
        compose.runOnUiThread { built = off() }
        compose.waitForIdle()
        says(now = false, later = false)
        compose.runOnUiThread { said = Controls.Own }
        compose.waitForIdle()
        says(now = true, later = true)
    }

    @Test
    fun aLaterCopyMovesNothingThatWaitsUntilTheAppWasAwayForAWhile() {
        said = Controls.Own
        show()
        compose.runOnUiThread { said = off() }
        compose.waitForIdle()
        says(now = false, later = true)
        away(AWAY_MS - 1)
        says(now = false, later = true)
        away(AWAY_MS)
        says(now = false, later = false)
    }
}
