package app.core.push

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.PushData
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

/** A notification tap read back from the activity's intent; the same intent handed back by Recents is no tap. */
@RunWith(AndroidJUnit4::class)
class OpenTargetsIntentTest {

    private fun tap(push: PushData): Intent = Intent(OpenTargets.ACTION_OPEN).apply {
        for ((key, value) in OpenTargets.extras(push)) putExtra(key, value)
    }

    @Test
    fun aCampaignTapOpensItsPathWithItsId() {
        assertEquals(OpenTarget.Offer("42", "/likes"), OpenTargets.fromIntent(tap(PushData.Offer("42", "/likes"))))
        assertEquals(OpenTarget.Thread("12"), OpenTargets.fromIntent(tap(PushData.NewMessage("12", "13"))))
    }

    @Test
    fun anIntentReopenedFromRecentsIsNoTap() {
        for (push in listOf(PushData.Offer("42", "/likes"), PushData.NewMessage("12", "13"))) {
            val again = tap(push).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)
            assertNull("$push", OpenTargets.fromIntent(again))
        }
    }

    @Test
    fun aPathThatIsNotInTheAppOpensNothing() {
        val web = Intent(OpenTargets.ACTION_OPEN).putExtra("type", "offer").putExtra("campaignId", "42").putExtra("deeplink", "https://example.test/x")
        assertNull(OpenTargets.fromIntent(web))
        assertNull(OpenTargets.fromIntent(null))
        assertNull(OpenTargets.fromIntent(Intent(Intent.ACTION_MAIN)))
    }
}
