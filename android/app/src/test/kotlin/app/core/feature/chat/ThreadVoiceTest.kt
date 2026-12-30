package app.core.feature.chat

import app.core.common.Diag
import app.core.media.VoiceEngine
import app.core.media.VoicePlayer
import app.core.model.MessageMedia
import java.io.File
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A voice message taken to another place, and played faster. */
@OptIn(ExperimentalCoroutinesApi::class)
class ThreadVoiceTest {

    private open class Plain : VoiceEngine {
        var position = 0L
        override fun start(file: File, onEnd: () -> Unit, onError: () -> Unit): Long = 10_000
        override fun pause() {}
        override fun resume() {}
        override fun positionMs(): Long = position
        override fun release() {}
    }

    private class Seeking : Plain(), SeekingVoiceEngine {
        val paces = mutableListOf<Float>()
        override fun seekTo(ms: Long) { position = ms }
        override fun pace(pace: Float) { paces += pace }
    }

    private val media = MessageMedia(id = "1", mime = "audio/mp4", durationMs = 10_000)

    private fun TestScope.player(engine: VoiceEngine) = ThreadVoicePlayer(backgroundScope, { _, _ -> File("sound") }, engine, Diag.Silent)

    @Test
    fun aPausedMessageIsTakenToAPlaceAndGoesOnFromThere() = runTest {
        val engine = Seeking()
        val player = player(engine)
        player.toggle("a", "c", media)
        runCurrent()
        engine.position = 2_000
        player.toggle("a", "c", media)
        runCurrent()
        assertEquals(2_000L, player.state.value!!.positionMs)

        player.seek("a", 0.7f)
        runCurrent()
        assertEquals("shown there while it is still paused", 7_000L, player.state.value!!.positionMs)
        assertEquals(7_000L, engine.position)
        player.toggle("a", "c", media)
        runCurrent()
        assertTrue(player.state.value!!.playing)
        assertEquals(7_000L, player.state.value!!.positionMs)
        engine.position = 7_300
        advanceTimeBy(VoicePlayer.TICK_MS + 1)
        assertEquals("from there on it is the player that says where it is", 7_300L, player.state.value!!.positionMs)
    }

    @Test
    fun whilePlayingItJumpsAndTheClockFollowsThePlayerAgain() = runTest {
        val engine = Seeking()
        val player = player(engine)
        player.toggle("a", "c", media)
        runCurrent()
        player.seek("a", 1.4f)
        runCurrent()
        assertEquals("never past its end", 10_000L, player.state.value!!.positionMs)
        player.seek("a", 0.5f)
        engine.position = 5_250
        advanceTimeBy(VoicePlayer.TICK_MS * 3)
        assertEquals(5_250L, player.state.value!!.positionMs)
    }

    @Test
    fun anotherMessageStaysWhereItIs() = runTest {
        val engine = Seeking()
        val player = player(engine)
        player.toggle("a", "c", media)
        runCurrent()
        player.seek("b", 0.5f)
        runCurrent()
        assertEquals(0L, player.state.value!!.positionMs)
        assertEquals(0L, engine.position)
    }

    @Test
    fun aFasterPaceIsForAllThatPlays() = runTest {
        val engine = Seeking()
        val player = player(engine)
        assertEquals(1f, player.pace.value)
        player.pace(1.5f)
        assertEquals(1.5f, player.pace.value)
        assertEquals(listOf(1.5f), engine.paces)
    }

    @Test
    fun aPlayerWithOnePaceOffersNoneAndGoesNowhere() = runTest {
        val engine = Plain()
        val player = player(engine)
        assertNull(player.pace.value)
        player.toggle("a", "c", media)
        runCurrent()
        player.seek("a", 0.5f)
        player.pace(2f)
        runCurrent()
        assertEquals(0L, player.state.value!!.positionMs)
        assertNull(player.pace.value)
    }
}
