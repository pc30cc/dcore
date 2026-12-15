package app.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** `config.verification`: off when absent, and read leniently so a newer shape never fails the configuration. */
class VerificationConfigTest {

    private fun read(body: String): Config = Wire.json.decodeFromString(Config.serializer(), body)

    @Test
    fun absentIsOffAndTrueIsOn() {
        assertFalse(read("""{"v":1}""").verification.enabled)
        assertFalse(read("""{"v":1,"verification":{}}""").verification.enabled)
        assertFalse(read("""{"v":1,"verification":{"enabled":false}}""").verification.enabled)
        assertTrue(read("""{"v":1,"verification":{"enabled":true,"since":"2027-01-01"}}""").verification.enabled)
    }

    @Test
    fun anyOtherShapeIsOffAndTheRestStillReads() {
        for (odd in listOf("null", "true", "\"on\"", "[]", "{\"enabled\":\"true\"}", "{\"enabled\":1}", "{\"enabled\":null}", "{\"enabled\":{}}")) {
            val config = read("""{"v":7,"verification":$odd,"limits":{"messageMax":900}}""")
            assertFalse(odd, config.verification.enabled)
            assertEquals(odd, 7L, config.v)
            assertEquals(odd, 900, config.limits.messageMax)
        }
    }

    @Test
    fun itRoundTrips() {
        val on = Config(verification = VerificationConfig(enabled = true))
        assertEquals(on, read(Wire.json.encodeToString(Config.serializer(), on)))
        assertEquals(Config(), read(Wire.json.encodeToString(Config.serializer(), Config())))
    }
}
