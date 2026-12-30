package app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The switches of the newer features in `GET /v1/config`: off when a server
 * does not name them, read as sent when it does, and an odd shape costs only
 * the feature, never the configuration around it.
 */
class NewFeatureConfigTest {

    private fun read(body: String): Config = Wire.json.decodeFromString(Config.serializer(), body)

    @Test
    fun aServerThatDoesNotKnowThemHasThemOff() {
        val config = read("""{"v":1}""")
        assertFalse(config.hiddenContacts.enabled)
        assertFalse(config.opener.enabled)
        assertFalse(config.news.enabled)
        assertFalse(config.news.live)
        assertFalse(config.crashReports.enabled)
    }

    @Test
    fun theyReadAsSent() {
        val config = read(
            """{"v":1,
              "hiddenContacts":{"enabled":true,"perDay":10,"max":120},
              "opener":{"enabled":true,"maxLength":120,"ideas":["یک","دو"]},
              "news":{"enabled":true,"checkMinutes":30,"live":true},
              "crashReports":{"enabled":true,"perDay":3}}""",
        )
        assertEquals(HiddenContactsConfig(enabled = true, perDay = 10, max = 120), config.hiddenContacts)
        assertEquals(OpenerConfig(enabled = true, maxLength = 120, ideas = listOf("یک", "دو")), config.opener)
        assertEquals(NewsConfig(enabled = true, checkMinutes = 30, live = true), config.news)
        assertEquals(CrashReportsConfig(enabled = true, perDay = 3), config.crashReports)
    }

    @Test
    fun anOddShapeIsOffAndTheRestStillReads() {
        for (key in listOf("hiddenContacts", "opener", "news", "crashReports")) {
            for (odd in listOf("null", "true", "\"on\"", "[]", "{\"enabled\":{}}", "{\"enabled\":[true]}")) {
                val config = read("""{"v":7,"$key":$odd,"limits":{"messageMax":900}}""")
                assertFalse("$key $odd", config.hiddenContacts.enabled || config.opener.enabled || config.news.enabled || config.crashReports.enabled)
                assertEquals("$key $odd", 7L, config.v)
                assertEquals("$key $odd", 900, config.limits.messageMax)
            }
        }
        // A key this build does not know, inside one it does.
        assertTrue(read("""{"v":7,"news":{"enabled":true,"quiet":{"from":1}}}""").news.enabled)
        // A number of another kind costs the feature alone.
        assertFalse(read("""{"v":7,"news":{"enabled":true,"checkMinutes":"often"}}""").news.enabled)
    }

    @Test
    fun theyRoundTrip() {
        val on = Config(
            hiddenContacts = HiddenContactsConfig(enabled = true, perDay = 5, max = 40),
            opener = OpenerConfig(enabled = true, ideas = listOf("یک")),
            news = NewsConfig(enabled = true, checkMinutes = 60, live = true),
            crashReports = CrashReportsConfig(enabled = true, perDay = 9),
        )
        assertEquals(on, read(Wire.json.encodeToString(Config.serializer(), on)))
    }

    @Test
    fun whatIsPrivateIsNotWrittenOut() {
        val number = "+989121234567"
        assertFalse(HideContactRequest(number).toString().contains("912"))
        val token = NewsToken("wss://rt.example.com", "secret-token", java.time.Instant.EPOCH, "news:#a")
        assertFalse(token.toString().contains("secret-token"))
    }
}
