package app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The video's wire shapes, from inline JSON: what a server sends, an older one that sends nothing, and broken shapes. */
class ProfileVideoWireTest {

    private fun config(json: String): Config = Wire.json.decodeFromString(Config.serializer(), json)

    private fun own(json: String): OwnProfile = Wire.json.decodeFromString(OwnProfile.serializer(), json)

    private fun card(json: String): ProfileCard = Wire.json.decodeFromString(ProfileCard.serializer(), json)

    @Test
    fun configReadsTheSwitchAndTheLength() {
        val on = config("""{"v":3,"profileVideo":{"enabled":true,"maxSeconds":20}}""").profileVideo
        assertTrue(on.enabled)
        assertEquals(20, on.maxSeconds)
        assertEquals(20_000L, on.maxMs)
    }

    @Test
    fun aConfigWithoutItIsOffWithFifteenSeconds() {
        val absent = config("""{"v":3}""").profileVideo
        assertEquals(ProfileVideoConfig(enabled = false, maxSeconds = 15), absent)
        assertEquals(ProfileVideoConfig(), config("""{"v":3,"profileVideo":null}""").profileVideo)
    }

    @Test
    fun aBrokenConfigReadsAsOffAndTheLengthIsHeldInRange() {
        assertEquals(ProfileVideoConfig(), config("""{"v":3,"profileVideo":"yes"}""").profileVideo)
        assertEquals(ProfileVideoConfig(), config("""{"v":3,"profileVideo":{"enabled":"true","maxSeconds":"20"}}""").profileVideo)
        assertEquals(30, config("""{"v":3,"profileVideo":{"enabled":true,"maxSeconds":90}}""").profileVideo.maxSeconds)
        assertEquals(5, config("""{"v":3,"profileVideo":{"enabled":true,"maxSeconds":1}}""").profileVideo.maxSeconds)
        // The rest of the document is untouched by a broken video entry.
        assertEquals(3L, config("""{"v":3,"profileVideo":[1,2]}""").v)
    }

    @Test
    fun theOwnVideoReadsInEachState() {
        val review = own(
            """{"id":"aaaaaaaaaaaaa","video":{"id":"1287390234923420017","status":"review","durationMs":12480,"w":720,"h":1280,
               "blurhash":"LEHV6nWB2yk8pyo0adR*.7kCMdnj","posterUrl":"https://media.test/v/1/poster.webp?sig=a","url":"https://media.test/v/1/720.mp4?sig=a"}}""",
        ).video
        assertNotNull(review)
        review!!
        assertEquals("1287390234923420017", review.id)
        assertEquals(PhotoStatus.Review, review.status)
        assertEquals(12_480L, review.durationMs)
        assertEquals(720, review.w)
        assertEquals(1280, review.h)
        assertEquals("https://media.test/v/1/720.mp4?sig=a", review.url)

        val processing = own("""{"id":"aaaaaaaaaaaaa","video":{"id":"v1","status":"processing"}}""").video!!
        assertEquals(PhotoStatus.Processing, processing.status)
        assertNull(processing.url)
        assertNull(processing.posterUrl)

        val rejected = own("""{"id":"aaaaaaaaaaaaa","video":{"id":"v1","status":"rejected","rejectReason":"Not you"}}""").video!!
        assertEquals(PhotoStatus.Rejected, rejected.status)
        assertEquals("Not you", rejected.rejectReason)

        assertEquals(PhotoStatus.Approved, own("""{"id":"aaaaaaaaaaaaa","video":{"id":"v1","status":"approved"}}""").video!!.status)
        // A state this build does not know.
        assertEquals(PhotoStatus.Unknown, own("""{"id":"aaaaaaaaaaaaa","video":{"id":"v1","status":"frozen"}}""").video!!.status)
    }

    @Test
    fun noVideoOrABrokenOneIsNoneAndTheProfileStillReads() {
        assertNull(own("""{"id":"aaaaaaaaaaaaa","name":"Negar"}""").video)
        assertNull(own("""{"id":"aaaaaaaaaaaaa","video":null}""").video)
        val broken = own("""{"id":"aaaaaaaaaaaaa","name":"Negar","video":{"status":"approved"}}""")
        assertNull(broken.video)
        assertEquals("Negar", broken.name)
        assertNull(own("""{"id":"aaaaaaaaaaaaa","video":5}""").video)
    }

    @Test
    fun aCardCarriesItsApprovedVideo() {
        val video = card(
            """{"id":"bnegar2kq7xm4","name":"Negar","video":{"url":"https://media.test/v/1/720.mp4?sig=b","posterUrl":"https://media.test/v/1/poster.webp?sig=b",
               "w":720,"h":1280,"durationMs":15000,"blurhash":"LEHV6nWB2yk8pyo0adR*.7kCMdnj"}}""",
        ).video
        assertEquals(CardVideo("https://media.test/v/1/720.mp4?sig=b", "https://media.test/v/1/poster.webp?sig=b", 720, 1280, 15_000, "LEHV6nWB2yk8pyo0adR*.7kCMdnj"), video)
    }

    @Test
    fun aCardWithoutAVideoOrWithABrokenOneHasNone() {
        assertNull(card("""{"id":"bnegar2kq7xm4","name":"Negar"}""").video)
        val broken = card("""{"id":"bnegar2kq7xm4","name":"Negar","age":28,"video":{"posterUrl":"https://media.test/p.webp"}}""")
        assertNull(broken.video)
        assertEquals(28, broken.age)
    }

    @Test
    fun theUploadAsksForAnMp4ItsSizeAndLength() {
        val sent = Wire.json.encodeToString(ProfileVideoUpload.serializer(), ProfileVideoUpload(ProfileVideoUpload.MIME, 4_200_000, 12_480))
        assertEquals("""{"mime":"video/mp4","bytes":4200000,"durationMs":12480}""", sent)
        assertEquals(26_214_400L, ProfileVideoUpload.MAX_BYTES)
    }

    @Test
    fun theTicketAndTheCompletionRead() {
        val ticket = Wire.json.decodeFromString(
            ProfileVideoTicket.serializer(),
            """{"videoId":"v9","upload":{"url":"https://uploads.test/v/v9?X-Amz-Signature=a","method":"PUT","headers":{"Content-Type":"video/mp4"},"expiresAt":"2026-12-17T10:14:03Z"}}""",
        )
        assertEquals("v9", ticket.videoId)
        assertEquals("PUT", ticket.upload.method)
        assertEquals("video/mp4", ticket.upload.headers["Content-Type"])
        val done = Wire.json.decodeFromString(ProfileVideoCompleted.serializer(), """{"video":{"id":"v9","status":"processing","durationMs":9000}}""")
        assertEquals(OwnVideo("v9", PhotoStatus.Processing, durationMs = 9_000), done.video)
    }

    @Test
    fun theProfileEventCarriesTheVideosOutcome() {
        val event = Wire.json.decodeFromString(ProfileEvent.serializer(), """{"video":{"id":"v9","status":"rejected","rejectReason":"Not you"}}""")
        assertEquals(PhotoModeration("v9", PhotoStatus.Rejected, "Not you"), event.video)
        assertNull(Wire.json.decodeFromString(ProfileEvent.serializer(), """{"photo":{"id":"p1","status":"approved"}}""").video)
    }

    @Test
    fun theVideoOffProblemIsKnown() {
        assertEquals("profile_video_off", ProblemCodes.PROFILE_VIDEO_OFF)
        assertFalse(ProblemCodes.PROFILE_VIDEO_OFF in ProblemCodes.ACCOUNT_STATE)
    }
}
