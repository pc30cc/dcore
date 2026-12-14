package app.core.media

import app.core.common.Diag
import app.core.model.ChatMediaLink
import app.core.model.ChatMediaTicket
import app.core.model.ChatMediaUploadRequest
import app.core.model.Id
import app.core.model.MessageMedia
import app.core.model.Problem
import app.core.model.UploadTarget
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.testing.unsupportedApi
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** Recordings on the phone: the outbox's files, the played copies, their uploads and the player's states. */
@OptIn(ExperimentalCoroutinesApi::class)
class VoiceFilesTest {

    @get:Rule
    val folder = TemporaryFolder()

    private val files by lazy { MediaFiles(File(folder.root, "out"), File(folder.root, "played")) }

    @Test
    fun aRowNamesItsRecordingByNameAndNothingElseIsReadByIt() {
        val file = files.newRecording("m4a")
        file.writeBytes(ByteArray(10))
        assertEquals(file, files.outboxFile(file.name))
        assertNull("a path is never followed", files.outboxFile("../played/1"))
        assertNull(files.outboxFile("/etc/passwd"))
        assertNull("not there", files.outboxFile("r-00000000-0000-0000-0000-000000000000.m4a"))
        assertNull("a media id is digits only", files.playedFile("../x"))
    }

    @Test
    fun aSentRecordingBecomesThePlayedCopyAndADiscardedOneGoes() {
        val sent = files.newRecording("m4a").apply { writeBytes(ByteArray(10) { 7 }) }
        files.keep(sent.name, "1287390234923417850")
        assertFalse(sent.exists())
        assertArrayEquals(ByteArray(10) { 7 }, files.played("1287390234923417850")!!.readBytes())

        val dropped = files.newRecording("m4a").apply { writeBytes(ByteArray(10)) }
        files.delete(dropped.name)
        assertFalse(dropped.exists())
    }

    @Test
    fun aSweepKeepsTheOutboxsFilesAndOnesBeingMade() {
        val now = 10_000_000L
        val kept = files.newRecording("m4a").apply { writeBytes(ByteArray(1)); setLastModified(now - 2 * MediaFiles.SWEEP_GRACE_MS) }
        val left = files.newRecording("m4a").apply { writeBytes(ByteArray(1)); setLastModified(now - 2 * MediaFiles.SWEEP_GRACE_MS) }
        val recording = files.newRecording("m4a").apply { writeBytes(ByteArray(1)); setLastModified(now - 1_000) }
        assertEquals(1, files.sweep(setOf(kept.name), now))
        assertTrue(kept.exists())
        assertFalse(left.exists())
        assertTrue("a recording being made now is left alone", recording.exists())
    }

    @Test
    fun playedCopiesAreTrimmedLeastRecentlyUsedFirst() {
        val old = files.playedFile("1")!!.apply { writeBytes(ByteArray(600)); setLastModified(1_000) }
        val recent = files.playedFile("2")!!.apply { writeBytes(ByteArray(600)); setLastModified(2_000) }
        files.trim(maxBytes = 1_000)
        assertFalse(old.exists())
        assertTrue(recent.exists())
        files.clear()
        assertFalse(recent.exists())
    }

    private class Blobs(var putError: ApiError? = null) : BlobTransport {
        val puts = mutableListOf<Pair<UploadTarget, ByteArray>>()
        val types = mutableListOf<String>()
        val gets = mutableListOf<String>()
        val maxes = mutableListOf<Long>()
        var body = ByteArray(2_000) { 1 }

        override suspend fun put(target: UploadTarget, body: ByteArray, contentType: String, onProgress: (Float) -> Unit) {
            putError?.let { throw it }
            puts += target to body
            types += contentType
        }

        override suspend fun get(url: String, maxBytes: Long): ByteArray {
            gets += url
            maxes += maxBytes
            return body
        }
    }

    private class Api : ServerApi by unsupportedApi() {
        val tickets = mutableListOf<ChatMediaUploadRequest>()
        val links = mutableListOf<Id>()

        override suspend fun startChatMedia(conversationId: Id, request: ChatMediaUploadRequest): ChatMediaTicket {
            tickets += request
            return ChatMediaTicket("1287390234923417850", UploadTarget(url = "https://storage.example.com/m/$conversationId/1287390234923417850?sig"))
        }

        override suspend fun chatMediaLink(conversationId: Id, mediaId: Id): ChatMediaLink {
            links += mediaId
            return ChatMediaLink("https://storage.example.com/m/$conversationId/$mediaId?get", null)
        }
    }

    @Test
    fun anUploadAsksForATicketOfTheFilesSizeAndAStorageRefusalIsTriedAgain() = runTest {
        val api = Api()
        val blobs = Blobs()
        val uploads = ChatVoiceUploads(api, blobs, files)
        val file = files.newRecording("m4a").apply { writeBytes(ByteArray(3_210) { 2 }) }
        assertEquals("1287390234923417850", uploads.upload("1287390234923400001", file.name, "audio/mp4", 4_200))
        assertEquals(ChatMediaUploadRequest(kind = "voice", mime = "audio/mp4", bytes = 3_210, durationMs = 4_200), api.tickets.single())
        assertArrayEquals(file.readBytes(), blobs.puts.single().second)

        // An expired signature (403) is the network's fault, not the message's: the outbox asks for a new ticket.
        blobs.putError = ApiError.Http(403, Problem(status = 403, code = null))
        try {
            uploads.upload("1287390234923400001", file.name, "audio/mp4", 4_200)
            fail("expected a retry")
        } catch (e: ApiError.Network) {
            // retried
        }
        try {
            uploads.upload("1287390234923400001", "r-00000000-0000-0000-0000-000000000000.m4a", "audio/mp4", 4_200)
            fail("expected the file to be missing")
        } catch (e: java.io.IOException) {
            // the outbox fails it for good
        }
    }

    @Test
    fun aMessageIsPlayedFromThePhonesOwnFileElseFetchedOnceThroughItsLink() = runTest {
        val api = Api()
        val blobs = Blobs()
        val source = MediaSource(api, blobs, files)
        val own = files.newRecording("m4a").apply { writeBytes(ByteArray(5)) }
        assertEquals(own, source.file("c1", MessageMedia(mime = "audio/mp4", local = own.name)))
        assertTrue("nothing asked for one's own recording", api.links.isEmpty())

        val theirs = MessageMedia(id = "1287390234923417851", mime = "audio/mp4", durationMs = 2_000)
        val fetched = source.file("c1", theirs)!!
        assertArrayEquals(blobs.body, fetched.readBytes())
        assertEquals(1, api.links.size)
        source.file("c1", theirs)
        assertEquals("the copy is played again without a new link", 1, api.links.size)
        assertEquals(1, blobs.gets.size)
        assertNull("no id and no file: nothing to play", source.file("c1", MessageMedia(mime = "audio/mp4")))
    }

    @Test
    fun aPhotoAsksForAnImageTicketWithoutALengthAndBecomesTheShownCopyOnceSent() = runTest {
        val api = Api()
        val blobs = Blobs()
        val uploads = ChatPhotoUploads(api, blobs, files)
        val file = files.newRecording("jpg").apply { writeBytes(ByteArray(48_000) { 3 }) }
        assertEquals("1287390234923417850", uploads.upload("1287390234923400001", file.name, "image/jpeg"))
        val ticket = api.tickets.single()
        assertEquals(ChatMediaUploadRequest(kind = "image", mime = "image/jpeg", bytes = 48_000), ticket)
        assertFalse("a photo's ticket carries no length", app.core.model.Wire.json.encodeToString(ChatMediaUploadRequest.serializer(), ticket).contains("durationMs"))
        assertArrayEquals(file.readBytes(), blobs.puts.single().second)
        assertEquals("image/jpeg", blobs.types.single())

        val bytes = file.readBytes()
        uploads.sent(file.name, "1287390234923417850")
        assertNull("the outbox's file moved", files.outboxFile(file.name))
        assertArrayEquals(bytes, files.played("1287390234923417850")!!.readBytes())

        val dropped = files.newRecording("jpg").apply { writeBytes(ByteArray(10)) }
        uploads.discard(dropped.name)
        assertFalse(dropped.exists())

        blobs.putError = ApiError.Http(403, Problem(status = 403, code = null))
        val again = files.newRecording("jpg").apply { writeBytes(ByteArray(300)) }
        try {
            uploads.upload("1287390234923400001", again.name, "image/jpeg")
            fail("expected a retry")
        } catch (e: ApiError.Network) {
            // a storage refusal is tried again with a new ticket
        }
    }

    @Test
    fun aPhotoIsFetchedWithinItsOwnBoundAndKeptWithinItsOwnShare() = runTest {
        val api = Api()
        val blobs = Blobs().apply { body = ByteArray(3_000) { 4 } }
        val source = MediaSource(api, blobs, files, maxFetchBytes = ChatPhotoUploads.MAX_FETCH_BYTES, keepBytes = 5_000)
        val first = source.file("c1", MessageMedia(id = "1287390234923417861", mime = "image/webp", w = 800, h = 1600))!!
        assertArrayEquals(blobs.body, first.readBytes())
        assertEquals(listOf(ChatPhotoUploads.MAX_FETCH_BYTES), blobs.maxes)
        first.setLastModified(System.currentTimeMillis() - 60_000)
        val second = source.file("c1", MessageMedia(id = "1287390234923417862", mime = "image/webp", w = 800, h = 600))!!
        assertTrue(second.isFile)
        assertFalse("past the share, the least recently shown copy goes", first.exists())
    }

    @Test
    fun aPickedPhotoIsFittedInsideTheServersSideNeverEnlargedAndNeverTooThin() {
        assertEquals(1600 to 800, ChatPhotoPrep.fitted(2400, 1200))
        assertEquals(900 to 1600, ChatPhotoPrep.fitted(3024, 5376))
        assertEquals(800 to 600, ChatPhotoPrep.fitted(800, 600))
        assertEquals(1600 to 1600, ChatPhotoPrep.fitted(1600, 1600))
        assertNull("a strip the server would refuse", ChatPhotoPrep.fitted(10, 4000))
        assertNull(ChatPhotoPrep.fitted(0, 300))
    }

    private class Engine : VoiceEngine {
        var started: File? = null
        var position = 0L
        var paused = false
        var released = 0
        var startError: Exception? = null
        lateinit var end: () -> Unit

        override fun start(file: File, onEnd: () -> Unit, onError: () -> Unit): Long {
            startError?.let { throw it }
            started = file
            end = onEnd
            paused = false
            return 4_000
        }

        override fun pause() {
            paused = true
        }

        override fun resume() {
            paused = false
        }

        override fun positionMs(): Long = position

        override fun release() {
            released++
        }
    }

    @Test
    fun aTapPlaysATapPausesAnotherMessageStopsTheFirstAndTheEndClears() = runTest {
        val engine = Engine()
        val file = File(folder.root, "a").apply { writeBytes(ByteArray(1)) }
        val player = VoicePlayer(backgroundScope, { _, _ -> file }, engine, Diag.Silent)
        val media = MessageMedia(id = "1", mime = "audio/mp4", durationMs = 4_000)

        player.toggle("a", "c1", media)
        runCurrent()
        assertEquals(file, engine.started)
        assertTrue(player.state.value!!.playing)
        engine.position = 1_000
        advanceTimeBy(VoicePlayer.TICK_MS + 1)
        assertEquals(0.25f, player.state.value!!.progress)

        player.toggle("a", "c1", media)
        assertTrue(engine.paused)
        assertFalse(player.state.value!!.playing)
        assertEquals("a pause keeps its place", 1_000L, player.state.value!!.positionMs)
        player.toggle("a", "c1", media)
        assertFalse(engine.paused)
        assertTrue(player.state.value!!.playing)

        player.toggle("b", "c1", media)
        runCurrent()
        assertEquals("b", player.state.value!!.key)
        engine.end()
        assertNull("played to its end", player.state.value)
    }

    @Test
    fun aMessageThatCannotBeFetchedOrPlayedIsSaidOnce() = runTest {
        val engine = Engine()
        val failures = mutableListOf<Boolean>()
        val offline = VoicePlayer(backgroundScope, { _, _ -> throw ApiError.Network(java.io.IOException("down")) }, engine, Diag.Silent, onFailed = { failures += it })
        offline.toggle("a", "c1", MessageMedia(id = "1", mime = "audio/mp4"))
        runCurrent()
        assertNull(offline.state.value)
        assertEquals(listOf(true), failures)

        engine.startError = IllegalStateException("bad file")
        val file = File(folder.root, "b").apply { writeBytes(ByteArray(1)) }
        val broken = VoicePlayer(backgroundScope, { _, _ -> file }, engine, Diag.Silent, onFailed = { failures += it })
        broken.toggle("a", "c1", MessageMedia(id = "1", mime = "audio/mp4"))
        runCurrent()
        assertNull(broken.state.value)
        assertEquals(listOf(true, false), failures)
    }
}
