package app.core.model

import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Where an install came from, as sign-up may tell it: only what the server accepts, never the raw referrer. */
class InstallSourceTest {

    @Test
    fun theInstallerIsSentOnlyWhenItIsAPackageName() {
        assertEquals("com.example.store", InstallSource.installer("com.example.store"))
        assertEquals("com.example.store", InstallSource.installer(" com.example.store "))
        assertNull(InstallSource.installer(null))
        assertNull(InstallSource.installer(""))
        assertNull(InstallSource.installer("com.example/store"))
        assertNull(InstallSource.installer("com.example-store"))
        assertNull(InstallSource.installer("a".repeat(101)))
        assertEquals("a".repeat(100), InstallSource.installer("a".repeat(100)))
    }

    @Test
    fun campaignTagsAreReadFromTheReferrer() {
        assertEquals(
            InstallCampaign(source = "google-play", medium = "organic"),
            InstallSource.campaign("utm_source=google-play&utm_medium=organic"),
        )
        assertEquals(
            InstallCampaign(source = "partner.site", medium = "cpc", name = "spring_2027"),
            InstallSource.campaign("ref_H4WJ8NRB&utm_campaign=spring_2027&utm_medium=cpc&utm_source=partner%2Esite&gclid=abc"),
        )
        // Percent-encoded values are decoded before they are checked.
        assertEquals(InstallCampaign(name = "a-b"), InstallSource.campaign("utm_campaign=a%2Db"))
    }

    @Test
    fun aTagTheServerWouldRefuseIsCutOrDropped() {
        // Too long: cut to the server's 40.
        assertEquals(InstallCampaign(name = "x".repeat(40)), InstallSource.campaign("utm_campaign=" + "x".repeat(55)))
        // Other characters (a space, a slash, a letter outside ASCII): that tag is dropped, the others kept.
        assertEquals(
            InstallCampaign(source = "ok"),
            InstallSource.campaign("utm_source=ok&utm_medium=a+b&utm_campaign=a%2Fb"),
        )
        assertNull(InstallSource.campaign("utm_source=%D8%B3%D9%84%D8%A7%D9%85"))
        // A broken escape drops that tag only.
        assertEquals(InstallCampaign(medium = "cpc"), InstallSource.campaign("utm_source=%E0%A4&utm_medium=cpc"))
    }

    @Test
    fun noTagsIsNoCampaign() {
        assertNull(InstallSource.campaign(null))
        assertNull(InstallSource.campaign(""))
        assertNull(InstallSource.campaign("ref_H4WJ8NRB"))
        assertNull(InstallSource.campaign("utm_source=&utm_medium="))
        assertNull(InstallSource.campaign("gclid=abc&utm_term=shoes"))
    }

    @Test
    fun anUnknownSourceLeavesTheFieldsOutOfTheBody() {
        val plain = DeviceInfo(model = "M", osVersion = "15", appVersion = "1.0", locale = "fa")
        val body = Wire.json.encodeToJsonElement(DeviceInfo.serializer(), plain).jsonObject
        assertFalse("installer" in body)
        assertFalse("campaign" in body)

        val tagged = plain.copy(installer = "com.example.store", campaign = InstallCampaign(source = "s"))
        val sent = Wire.json.encodeToJsonElement(DeviceInfo.serializer(), tagged).jsonObject
        assertTrue("installer" in sent)
        assertEquals(setOf("source"), sent.getValue("campaign").jsonObject.keys)
    }
}
