package app.core.push

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.PushData
import app.core.model.Wire
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import java.io.File

/**
 * A notification tap read back from the activity's intent, with the campaign
 * push's open proof whichever way the notification was drawn; the same
 * intent handed back by Recents is no tap.
 */
@RunWith(AndroidJUnit4::class)
class OpenTargetsIntentTest {

    private fun tap(push: PushData): Intent = Intent(OpenTargets.ACTION_OPEN).apply {
        for ((key, value) in OpenTargets.extras(push)) putExtra(key, value)
    }

    /** The server's offer push, as FCM hands its data over. */
    private fun offerFixture(): Map<String, String> {
        val root = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
            .map { File(it, "server/packages/shared/fixtures/push") }
            .first { it.isDirectory }
        return Wire.json.decodeFromString(MapSerializer(String.serializer(), String.serializer()), File(root, "offer.json").readText())
    }

    @Test
    fun aCampaignTapOpensItsPathWithItsIdAndItsProof() {
        assertEquals(OpenTarget.Offer("42", "/likes", SIG), OpenTargets.fromIntent(tap(PushData.Offer("42", "/likes", SIG))))
        // A test push (campaign 0) carries no proof: it opens its destination with nothing to report.
        assertEquals(OpenTarget.Offer("0", "/likes", null), OpenTargets.fromIntent(tap(PushData.Offer("0", "/likes"))))
        assertEquals(OpenTarget.Thread("12"), OpenTargets.fromIntent(tap(PushData.NewMessage("12", "13"))))
    }

    /**
     * In the background the system draws the push and puts its data keys,
     * as they came, on the launch intent (with its own keys beside them).
     */
    @Test
    fun aTapOnAPushTheSystemDrewKeepsItsProof() {
        val data = offerFixture()
        val launch = Intent(Intent.ACTION_MAIN).putExtra("google.message_id", "0:1").putExtra("from", "1234")
        for ((key, value) in data) launch.putExtra(key, value)
        val target = OpenTargets.fromIntent(launch) as OpenTarget.Offer
        assertEquals(data["campaignId"], target.campaignId)
        assertEquals(data["deeplink"], target.deeplink)
        assertEquals(data["openSig"], target.openSig)

        // A malformed proof is no proof; the tap still opens its destination.
        val malformed = OpenTargets.fromIntent(Intent(launch).putExtra("openSig", "not-a-proof")) as OpenTarget.Offer
        assertEquals(OpenTarget.Offer(target.campaignId, target.deeplink, null), malformed)
        // Nor does a target's text form carry it.
        assertFalse(target.toString().contains(data.getValue("openSig")))
    }

    /** In front the app draws the push: its notification's tap carries the same proof. */
    @Test
    fun aPushTheAppDrewCarriesItsProofOnItsTap() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        PushChannels.ensure(app)
        Notifications(app).show(PushData.Offer("42", "/store?plan=plus", SIG), "A new plan", "Open it.")
        Notifications(app).show(PushData.Offer("0", "/likes"), "A test", "Open it.")
        val posted = shadowOf(app.getSystemService(NotificationManager::class.java)).activeNotifications.associateBy { it.tag }
        val campaign = shadowOf(posted.getValue("offer:42").notification.contentIntent).savedIntent
        assertEquals(OpenTarget.Offer("42", "/store?plan=plus", SIG), OpenTargets.fromIntent(campaign))
        val test = shadowOf(posted.getValue("offer:0").notification.contentIntent).savedIntent
        assertEquals(OpenTarget.Offer("0", "/likes", null), OpenTargets.fromIntent(test))
        assertNull(test.getStringExtra("openSig"))
    }

    @Test
    fun socialAndReferralPushesOpenTheirPlacesAndTakeTheirOwnSlots() {
        val plan = PushData.parse(mapOf("type" to "social", "kind" to "plan_request", "planId" to "1287390234923430001"))!!
        assertEquals(OpenTarget.Social("1287390234923430001"), OpenTargets.fromIntent(tap(plan)))
        assertEquals("plan:1287390234923430001", NotificationTags.of(plan))
        assertEquals(PushChannels.MATCHES, NotificationTags.channel(plan))

        val wave = PushData.parse(mapOf("type" to "social", "kind" to "wave"))!!
        assertEquals(OpenTarget.Social(null), OpenTargets.fromIntent(tap(wave)))
        assertEquals("social:waves", NotificationTags.of(wave))
        // A kind this build does not know is no push at all.
        assertNull(PushData.parse(mapOf("type" to "social", "kind" to "party")))

        val reward = PushData.parse(mapOf("type" to "referral_reward"))!!
        assertEquals(OpenTarget.Invite, OpenTargets.fromIntent(tap(reward)))
        assertEquals("referral", NotificationTags.of(reward))
        assertEquals(PushChannels.ACCOUNT, NotificationTags.channel(reward))
    }

    @Test
    fun anIntentReopenedFromRecentsIsNoTap() {
        for (push in listOf(PushData.Offer("42", "/likes", SIG), PushData.NewMessage("12", "13"))) {
            val again = tap(push).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)
            assertNull("$push", OpenTargets.fromIntent(again))
        }
    }

    @Test
    fun aPathThatIsNotInTheAppOpensNothing() {
        val web = Intent(OpenTargets.ACTION_OPEN).putExtra("type", "offer").putExtra("campaignId", "42")
            .putExtra("deeplink", "https://example.test/x").putExtra("openSig", SIG)
        assertNull(OpenTargets.fromIntent(web))
        assertNull(OpenTargets.fromIntent(null))
        assertNull(OpenTargets.fromIntent(Intent(Intent.ACTION_MAIN)))
    }

    private companion object {
        /** The shared offer fixture's proof. */
        const val SIG = "Jx3fQ0mZtR8bWk-2"
    }
}
