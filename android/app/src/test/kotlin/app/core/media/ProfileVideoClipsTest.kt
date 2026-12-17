package app.core.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Where a long clip is cut, how far the output is scaled, and when a video plays on its own. */
class ProfileVideoClipsTest {

    private val max = 15_000L

    @Test
    fun aClipNoLongerThanTheLimitIsKeptWhole() {
        assertFalse(VideoTrim.needsTrim(9_000, max))
        assertEquals(TrimWindow(0, 9_000), VideoTrim.window(9_000, max))
        // A camera stopping a little after its limit: still whole.
        assertFalse(VideoTrim.needsTrim(15_400, max))
        assertEquals(TrimWindow(0, 15_400), VideoTrim.window(15_400, max, startMs = 3_000))
        assertEquals(0L, VideoTrim.maxStartMs(15_400, max))
    }

    @Test
    fun aLongerClipIsCutToAWindowOfTheLimit() {
        assertTrue(VideoTrim.needsTrim(40_000, max))
        assertEquals(25_000L, VideoTrim.maxStartMs(40_000, max))
        assertEquals(TrimWindow(0, 15_000), VideoTrim.window(40_000, max))
        assertEquals(TrimWindow(10_000, 25_000), VideoTrim.window(40_000, max, startMs = 10_000))
        assertEquals(15_000L, VideoTrim.window(40_000, max, startMs = 7_321).lengthMs)
    }

    @Test
    fun theStartIsHeldInsideTheClip() {
        assertEquals(TrimWindow(25_000, 40_000), VideoTrim.window(40_000, max, startMs = 39_000))
        assertEquals(TrimWindow(0, 15_000), VideoTrim.window(40_000, max, startMs = -500))
    }

    @Test
    fun theSliderMapsToTheStartBothWays() {
        assertEquals(0L, VideoTrim.startAt(0f, 40_000, max))
        assertEquals(25_000L, VideoTrim.startAt(1f, 40_000, max))
        assertEquals(12_500L, VideoTrim.startAt(0.5f, 40_000, max))
        assertEquals(25_000L, VideoTrim.startAt(3f, 40_000, max))
        assertEquals(0.4f, VideoTrim.fractionOf(10_000, 40_000, max), 0.0001f)
        // Nothing to slide on a clip kept whole.
        assertEquals(0f, VideoTrim.fractionOf(2_000, 9_000, max))
        assertEquals(0L, VideoTrim.startAt(0.7f, 9_000, max))
    }

    @Test
    fun theShortSideComesDownTo720AndNeverGoesUp() {
        assertEquals(720, ClipScale.shortSide(1080, 1920))
        assertEquals(720, ClipScale.shortSide(3840, 2160))
        assertNull(ClipScale.shortSide(720, 1280))
        assertNull(ClipScale.shortSide(480, 640))
    }

    @Test
    fun aVideoPlaysOnItsOwnOnlyOnAnUnmeteredNetworkWithAnimationsOn() {
        assertTrue(videoAutoplays(unmetered = true, animationsOn = true))
        assertFalse(videoAutoplays(unmetered = false, animationsOn = true))
        assertFalse(videoAutoplays(unmetered = true, animationsOn = false))
        assertFalse(videoAutoplays(unmetered = false, animationsOn = false))
    }

    @Test
    fun theCacheKeyIsThePathWithoutTheSignature() {
        val first = "https://cdn.test/v/1287390234923420017/720.mp4?X-Amz-Signature=aaa&X-Amz-Expires=900"
        val resigned = "https://cdn.test/v/1287390234923420017/720.mp4?X-Amz-Signature=bbb&X-Amz-Expires=900"
        assertEquals("https://cdn.test/v/1287390234923420017/720.mp4", VideoCacheKey.of(first))
        assertEquals(VideoCacheKey.of(first), VideoCacheKey.of(resigned))
        assertEquals("https://cdn.test/v/2/720.mp4", VideoCacheKey.of("https://cdn.test/v/2/720.mp4"))
        assertTrue(VideoCacheKey.of("https://cdn.test/v/1/720.mp4") != VideoCacheKey.of("https://cdn.test/v/2/720.mp4"))
    }

    @Test
    fun atMostTwoPlayersLiveAndTheOldestGoesFirst() {
        val made = mutableListOf<String>()
        val destroyed = mutableListOf<String>()
        var n = 0
        val pool = VideoPlayerPool(2, create = { "player${++n}".also(made::add) }, destroy = { destroyed += it })
        val evicted = mutableListOf<String>()
        val a = pool.acquire("deck") { evicted += "deck" }
        val b = pool.acquire("profile") { evicted += "profile" }
        assertEquals(2, pool.alive)
        // The same owner keeps its player.
        assertEquals(a, pool.acquire("deck") { evicted += "deck" })
        assertEquals(2, made.size)
        // A third owner takes the oldest one's place: that one is told and its player released.
        val c = pool.acquire("explore") { evicted += "explore" }
        assertEquals(2, pool.alive)
        assertEquals(listOf("deck"), evicted)
        assertEquals(listOf(a), destroyed)
        assertTrue(pool.holds("profile"))
        assertFalse(pool.holds("deck"))
        assertEquals("player3", c)
        assertEquals("player2", b)
    }

    @Test
    fun aPlayerLeavingTheScreenIsReleasedAtOnce() {
        val destroyed = mutableListOf<String>()
        var n = 0
        val pool = VideoPlayerPool(2, create = { "player${++n}" }, destroy = { destroyed += it })
        pool.acquire("deck") {}
        pool.release("deck")
        assertEquals(0, pool.alive)
        assertEquals(listOf("player1"), destroyed)
        // Releasing again, or an owner holding nothing, does nothing.
        pool.release("deck")
        pool.release("nobody")
        assertEquals(1, destroyed.size)
        pool.acquire("a") {}
        pool.acquire("b") {}
        pool.releaseAll()
        assertEquals(0, pool.alive)
        assertEquals(3, destroyed.size)
    }
}
