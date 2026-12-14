package app.core.model

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Instagram and Spotify: the addresses the app builds, and the patch it sends. */
class ProfileLinksTest {

    @Test
    fun aKeptHandleBecomesItsAddressAndAnythingElseIsLeftOut() {
        assertEquals("https://instagram.com/sara.k_92", ProfileLinks(instagram = "sara.k_92").instagramUrl)
        for (bad in listOf(".sara", "sara.", "sa..ra", "Sara", "sara/../x", "sara?x=1", "", "a".repeat(31))) {
            assertNull(bad, ProfileLinks(instagram = bad).instagramUrl)
        }
        assertTrue(ProfileLinks.isHandle("a"))
        assertFalse(ProfileLinks.isHandle("a b"))
    }

    @Test
    fun aSpotifyValueNamesItsKindAndItsAddress() {
        val song = ProfileLinks(spotify = "track:4uLU6hMCjMI75M1A2tKUQC")
        assertEquals(SpotifyKind.Track, song.spotifyKind)
        assertEquals("https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC", song.spotifyUrl)
        val user = ProfileLinks(spotify = "user:sara.k-92")
        assertEquals(SpotifyKind.User, user.spotifyKind)
        assertEquals("https://open.spotify.com/user/sara.k-92", user.spotifyUrl)
        // A kind this build cannot name, an id of the wrong shape, or a path: nothing is drawn.
        for (bad in listOf("episode:4uLU6hMCjMI75M1A2tKUQC", "track:short", "track:4uLU6hMCjMI75M1A2tKUQC/x", "user:a/b", "track")) {
            val links = ProfileLinks(spotify = bad)
            assertNull(bad, links.spotifyUrl)
            assertNull(bad, links.spotifyKind)
        }
        assertTrue(ProfileLinks(instagram = "Bad", spotify = "track:x").isEmpty)
        assertFalse(song.isEmpty)
    }

    @Test
    fun thePatchSendsWhatWasTypedAndNullToRemove() {
        val set = ProfileLinks.patch(instagram = " @sara ")
        assertEquals(JsonPrimitive("@sara"), set["instagram"])
        assertFalse("spotify" in set)
        assertEquals(JsonNull, ProfileLinks.patch(spotify = "  ")["spotify"])
        val body = Wire.json.encodeToString(ProfilePatch.serializer(), ProfilePatch(links = ProfileLinks.patch(instagram = "")))
        assertEquals("""{"links":{"instagram":null}}""", body)
        // A patch without links says nothing about them.
        assertEquals("""{"about":"Hi"}""", Wire.json.encodeToString(ProfilePatch.serializer(), ProfilePatch(about = "Hi")))
    }

    @Test
    fun theConfigurationAndProfilesReadTheirLinks() {
        val config = Wire.json.decodeFromString(ProfileLinksConfig.serializer(), """{"instagram":true}""")
        assertTrue(config.instagram)
        assertFalse(config.spotify)
        val card = Wire.json.decodeFromString(
            ProfileCard.serializer(),
            """{"id":"zpeer0000001","name":"Sara","links":{"instagram":"sara","spotify":"artist:0OdUWJ0sBjDrqHygGUXeCF"}}""",
        )
        assertEquals("https://instagram.com/sara", card.links?.instagramUrl)
        assertEquals(SpotifyKind.Artist, card.links?.spotifyKind)
        assertNull(Wire.json.decodeFromString(ProfileCard.serializer(), """{"id":"z","name":"S"}""").links)
    }
}
