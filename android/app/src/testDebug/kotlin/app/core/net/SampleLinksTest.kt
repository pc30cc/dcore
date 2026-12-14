package app.core.net

import app.core.model.ProfileLinks
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

/** The sample backend reduces links as the server does. */
class SampleLinksTest {

    @Test
    fun instagramIsReducedToALowerCaseHandle() {
        for (raw in listOf("@Sara.K_92", "sara.k_92", "instagram.com/sara.k_92", "https://www.instagram.com/Sara.K_92/?hl=en", "http://m.instagram.com/sara.k_92#x")) {
            assertEquals(raw, "sara.k_92", SampleLinks.instagram(raw))
        }
        for (raw in listOf("https://instagram.com/p/Cx1", "sara..k", ".sara", "sara k", "https://evil.test/sara")) {
            assertThrows(raw, SampleLinks.Invalid::class.java) { SampleLinks.instagram(raw) }
        }
    }

    @Test
    fun spotifyIsReducedToItsKindAndId() {
        assertEquals("track:4uLU6hMCjMI75M1A2tKUQC", SampleLinks.spotify("https://open.spotify.com/intl-tr/track/4uLU6hMCjMI75M1A2tKUQC?si=abc"))
        assertEquals("artist:0OdUWJ0sBjDrqHygGUXeCF", SampleLinks.spotify("spotify:artist:0OdUWJ0sBjDrqHygGUXeCF"))
        assertEquals("user:Sara.K-92", SampleLinks.spotify("open.spotify.com/user/Sara.K-92"))
        for (raw in listOf("https://open.spotify.com/episode/4uLU6hMCjMI75M1A2tKUQC", "https://open.spotify.com/track/short", "https://evil.test/track/4uLU6hMCjMI75M1A2tKUQC")) {
            assertThrows(raw, SampleLinks.Invalid::class.java) { SampleLinks.spotify(raw) }
        }
    }

    @Test
    fun nullRemovesAndAnAbsentKeyKeeps() {
        val now = ProfileLinks(instagram = "sara", spotify = "track:4uLU6hMCjMI75M1A2tKUQC")
        assertEquals(now.copy(instagram = null), SampleLinks.apply(now, JsonObject(mapOf("instagram" to JsonNull))))
        assertNull(SampleLinks.apply(now.copy(spotify = null), JsonObject(mapOf("instagram" to JsonNull))))
        assertEquals(now.copy(instagram = "neda"), SampleLinks.apply(now, JsonObject(mapOf("instagram" to JsonPrimitive("@Neda")))))
        assertThrows(SampleLinks.Invalid::class.java) { SampleLinks.apply(now, JsonObject(mapOf("spotify" to JsonPrimitive(3)))) }
    }
}
