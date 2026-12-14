package app.core.media

import app.core.common.Diag
import app.core.model.UploadTarget
import app.core.net.ApiError
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

/** Voice answers on profiles: fetched once from their signed links, kept by their address, one playing at a time. */
class ProfileVoiceTest {

    @get:Rule
    val folder = TemporaryFolder()

    private class Blobs : BlobTransport {
        val gets = mutableListOf<String>()
        var fail: ApiError? = null

        override suspend fun put(target: UploadTarget, body: ByteArray, contentType: String, onProgress: (Float) -> Unit) = error("not used")

        override suspend fun get(url: String, maxBytes: Long): ByteArray {
            fail?.let { throw it }
            gets += url
            return url.substringBefore('?').toByteArray()
        }
    }

    private class Engine : VoiceEngine {
        var started: File? = null

        override fun start(file: File, onEnd: () -> Unit, onError: () -> Unit): Long {
            started = file
            return 7_000
        }

        override fun pause() = Unit

        override fun resume() = Unit

        override fun positionMs(): Long = 0

        override fun release() = Unit
    }

    @Test
    fun aRecordingIsFetchedOnceAndKeptUnderItsAddressWhateverTheDaysSignature() = runTest {
        val blobs = Blobs()
        val voice = ProfileVoice(backgroundScope, blobs, File(folder.root, "answers"), Engine(), Diag.Silent)
        val monday = "https://cdn.example.com/vp/abc/55?exp=1&sig=one"
        val tuesday = "https://cdn.example.com/vp/abc/55?exp=2&sig=two"
        val first = voice.file(monday)!!
        assertArrayEquals("https://cdn.example.com/vp/abc/55".toByteArray(), first.readBytes())
        assertEquals(first, voice.file(tuesday))
        assertEquals("one fetch for both days' links", listOf(monday), blobs.gets)
        assertEquals("https://cdn.example.com/vp/abc/55", ProfileVoice.keyOf(tuesday))
        assertEquals("https://cdn.example.com/vp/abc/55", ProfileVoice.keyOf("https://cdn.example.com/vp/abc/55#t=1"))
    }

    @Test
    fun onlyTheMostRecentlyPlayedStay() = runTest {
        val dir = File(folder.root, "answers")
        val voice = ProfileVoice(backgroundScope, Blobs(), dir, Engine(), Diag.Silent, keep = 2)
        for (i in 1..4) {
            voice.file("https://cdn.example.com/vp/abc/$i?sig=x")!!.setLastModified(1_000_000L * i)
        }
        val left = dir.listFiles().orEmpty()
        assertEquals(2, left.size)
        assertTrue("no half-written file is left", left.none { it.name.endsWith(".part") })
    }

    @Test
    fun aTapPlaysTheAnswerAndOneThatCannotBeFetchedIsSaid() = runTest {
        val blobs = Blobs()
        val engine = Engine()
        val voice = ProfileVoice(backgroundScope, blobs, File(folder.root, "answers"), engine, Diag.Silent)
        val url = "https://cdn.example.com/vp/abc/77?sig=x"
        voice.toggle(url, 7_000)
        val playing = voice.state.first { it?.playing == true }!!
        assertEquals(ProfileVoice.keyOf(url), playing.key)
        assertEquals(7_000L, playing.durationMs)
        assertTrue(engine.started!!.isFile)
        voice.toggle(url, 7_000)
        assertEquals("a second tap pauses", false, voice.state.value?.playing)
        voice.stop()
        assertNull(voice.state.value)

        val failure = async(start = CoroutineStart.UNDISPATCHED) { voice.failures.first() }
        blobs.fail = ApiError.Network(IOException("down"))
        voice.toggle("https://cdn.example.com/vp/abc/78?sig=x", 3_000)
        assertEquals("offline", true, failure.await())
        assertNull(voice.state.value)
    }
}
