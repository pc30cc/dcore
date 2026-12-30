package app.core.feature.chat

import app.core.model.MessageMedia
import java.io.File
import java.util.Locale
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A voice message's wave: how loud the sound is along its length, read once, and never made up. */
@OptIn(ExperimentalCoroutinesApi::class)
class VoiceLevelsTest {

    @Test
    fun eachStretchIsMeasuredBesideTheLoudest() {
        val sums = LevelSums(count = 4, lengthUs = 4_000)
        for (at in 0L until 1_000 step 100) sums.add(at, 16_000.toShort())
        for (at in 1_000L until 2_000 step 100) sums.add(at, 4_000.toShort())
        // Nothing at all in the third; the fourth is as loud as the first, whatever its sign.
        for (at in 3_000L until 4_000 step 100) sums.add(at, (-16_000).toShort())
        val levels = sums.levels()
        assertEquals(1f, levels[0], 0.001f)
        assertTrue("a quieter stretch is lower: ${levels[1]}", levels[1] in 0.2f..0.9f)
        assertEquals(0f, levels[2], 0.001f)
        assertEquals(1f, levels[3], 0.001f)
    }

    @Test
    fun aRecordingThatIsQuietAllThroughStaysLow() {
        val sums = LevelSums(count = 2, lengthUs = 2_000)
        for (at in 0L until 2_000 step 100) sums.add(at, 12.toShort())
        assertTrue(sums.levels().all { it < 0.5f })
    }

    @Test
    fun aSampleAfterTheEndCountsForTheLastStretch() {
        val sums = LevelSums(count = 2, lengthUs = 1_000)
        sums.add(5_000, 20_000.toShort())
        assertArrayEquals(floatArrayOf(0f, 1f), sums.levels(), 0.001f)
    }

    @Test
    fun aBarStandsForTheLoudestOfItsLevels() {
        val levels = floatArrayOf(0.1f, 0.9f, 0.2f, 0.3f)
        assertEquals(0.9f, levelAt(levels, 0, 2), 0f)
        assertEquals(0.3f, levelAt(levels, 1, 2), 0f)
        // More bars than levels: each level is drawn by the bars over it.
        assertEquals(listOf(0.1f, 0.1f, 0.9f, 0.9f, 0.2f, 0.2f, 0.3f, 0.3f), (0 until 8).map { levelAt(levels, it, 8) })
    }

    @Test
    fun aWaveIsReadOnceAndKeptUnderTheNameTheServerGives() = runTest {
        var reads = 0
        val waves = VoiceWaves(file = { File("sound") }, read = { reads++; floatArrayOf(1f) }, background = StandardTestDispatcher(testScheduler))
        val recorded = MessageMedia(mime = "audio/mp4", local = "a.m4a")
        assertNull(waves.of(recorded))
        launch { waves.look(recorded) }
        launch { waves.look(recorded) }
        runCurrent()
        assertEquals(1, reads)
        waves.look(recorded.copy(id = "7"))
        assertEquals("sent, it is the same sound", 1, reads)
        assertArrayEquals(floatArrayOf(1f), waves.of(MessageMedia(id = "7", mime = "audio/mp4")), 0f)
    }

    @Test
    fun aSoundThatIsNotHereHasNoWave() = runTest {
        var reads = 0
        val waves = VoiceWaves(file = { null }, read = { reads++; floatArrayOf(1f) }, background = StandardTestDispatcher(testScheduler))
        val theirs = MessageMedia(id = "7", mime = "audio/mp4")
        waves.look(theirs)
        assertEquals(0, reads)
        assertNull(waves.of(theirs))
    }

    @Test
    fun thePacesGoRound() {
        assertEquals(listOf(1.5f, 2f, 1f), listOf(1f, 1.5f, 2f).map(::nextPace))
        assertEquals("1.5", paceText(1.5f, Locale.ENGLISH))
        assertEquals("2", paceText(2f, Locale.ENGLISH))
    }
}
