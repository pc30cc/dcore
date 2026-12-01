package app.core.push

import app.core.model.PushData
import app.core.model.Wire
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/** A campaign push's in-app path, read as the server writes it: the closed set, a plan, and Discover for anything else. */
class CampaignLinkTest {

    @Test
    fun everyDestinationOfTheClosedSet() {
        assertEquals(CampaignDestination.Discover, CampaignLink.of("/"))
        assertEquals(CampaignDestination.Likes, CampaignLink.of("/likes"))
        assertEquals(CampaignDestination.Chats, CampaignLink.of("/chats"))
        assertEquals(CampaignDestination.Profile, CampaignLink.of("/profile"))
        assertEquals(CampaignDestination.EditProfile, CampaignLink.of("/profile/edit"))
        assertEquals(CampaignDestination.Plans(null), CampaignLink.of("/store"))
    }

    @Test
    fun thePlansOpenOnThePlanThePushNames() {
        assertEquals(CampaignDestination.Plans("plus"), CampaignLink.of("/store?plan=plus"))
        assertEquals(CampaignDestination.Plans("gold_year"), CampaignLink.of("/store?ref=x&plan=gold_year&plan=other"))
        // A query on another destination changes nothing.
        assertEquals(CampaignDestination.Likes, CampaignLink.of("/likes?plan=plus"))
    }

    @Test
    fun aPlanThatIsNoPlanKeyOpensThePlansUnselected() {
        for (bad in listOf("/store?plan=", "/store?plan=P", "/store?plan=1plus", "/store?plan=a", "/store?plan=plus.x", "/store?plan=" + "a".repeat(33), "/store?offer=spring", "/store?")) {
            assertEquals(bad, CampaignDestination.Plans(null), CampaignLink.of(bad))
        }
        assertEquals(CampaignDestination.Plans("a" + "b".repeat(31)), CampaignLink.of("/store?plan=a" + "b".repeat(31)))
    }

    @Test
    fun anythingElseOpensDiscover() {
        for (other in listOf("", "/nowhere", "/likes/", "/LIKES", "/profile/edit/x", "/store/plus", "/chats/123", "//likes", "likes")) {
            assertEquals(other, CampaignDestination.Discover, CampaignLink.of(other))
        }
    }

    @Test
    fun theServersOfferFixtureOpensItsDestination() {
        val root = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
            .map { File(it, "server/packages/shared/fixtures/push") }
            .first { it.isDirectory }
        val data = Wire.json.decodeFromString(MapSerializer(String.serializer(), String.serializer()), File(root, "offer.json").readText())
        val push = PushData.parse(data) as PushData.Offer
        val target = OpenTargets.of(push) as OpenTarget.Offer
        assertEquals(push.campaignId, target.campaignId)
        assertEquals(CampaignDestination.Plans("plus"), CampaignLink.of(target.deeplink))
    }
}
