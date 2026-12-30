package app.core.feature.profile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The wave a recording draws: while it comes in, and of the take that is listened to. */
class VoiceWaveTest {
    @Test
    fun `while it is recorded the newest sound stands at the end, silence before the first`() {
        assertEquals(listOf(0f, 0f, 0.2f, 0.4f), lastOf(listOf(0.2f, 0.4f), bars = 4))
        assertEquals("the oldest leave first", listOf(0.3f, 0.4f), lastOf(listOf(0.1f, 0.2f, 0.3f, 0.4f), bars = 2))
        assertEquals("nothing heard yet", listOf(0f, 0f, 0f), lastOf(emptyList(), bars = 3))
    }

    @Test
    fun `a take's wave holds all of it, its loudest moment full`() {
        val wave = waveOf(listOf(0.1f, 0.4f, 0.8f, 0.2f, 0.4f, 0.4f), bars = 3)
        assertEquals(listOf(0.5f, 1f, 0.5f), wave)
    }

    @Test
    fun `a take shorter than the wave has bars fills it all the same`() {
        val wave = waveOf(listOf(0.5f, 1f), bars = 4)
        assertEquals(listOf(0.5f, 0.5f, 1f, 1f), wave)
    }

    @Test
    fun `a room with nobody talking stays low`() {
        assertTrue(waveOf(listOf(0.02f, 0.03f), bars = 2).all { it < 0.2f })
        assertEquals("nothing heard", listOf(0f, 0f), waveOf(emptyList(), bars = 2))
    }
}
