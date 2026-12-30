package app.core.feature.paywall

import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.common.FakeClock
import app.core.controls.AppControls
import app.core.model.Config
import app.core.model.Controls
import app.core.storage.MemorySecretStore
import app.core.store.RatingPacing
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** The quiet question for a rating: only where the panel has it asked for, and never before that is known. */
@RunWith(AndroidJUnit4::class)
class RatingAskTest {

    private fun config(asked: Boolean?) = Config(controls = Controls(JsonObject(if (asked == null) emptyMap() else mapOf(AppControls.RatingAsk.id to JsonPrimitive(asked)))))

    @Test
    fun itIsAskedOnlyWhereThePanelHasItAskedFor() = runTest {
        val pacing = RatingPacing(MemorySecretStore(), FakeClock())
        assertFalse("not earned yet", ratingIsAskedFor(config(true), pacing))
        repeat(2) { pacing.noteMatch() }
        assertFalse("nothing is known yet of what the panel wants", ratingIsAskedFor(null, pacing))
        assertFalse("switched off", ratingIsAskedFor(config(false), pacing))
        // Being off spends nothing: it is asked as soon as it is on again.
        assertTrue("the app's own way", ratingIsAskedFor(config(null), pacing))
        assertTrue(ratingIsAskedFor(config(true), pacing))
        pacing.asked()
        assertFalse(ratingIsAskedFor(config(true), pacing))
    }
}
