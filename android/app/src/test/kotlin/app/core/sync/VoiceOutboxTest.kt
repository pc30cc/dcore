package app.core.sync

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.cache.CacheDatabaseHolder
import app.core.cache.ChatMapping
import app.core.cache.ChatStore
import app.core.cache.SendState
import app.core.common.Diag
import app.core.common.FakeClock
import app.core.model.Id
import app.core.model.MessageKind
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.net.ApiError
import app.core.testing.ChatApi
import app.core.testing.ChatApi.Companion.ME
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException

/**
 * Voice messages through the outbox: the recording goes up first, its media
 * id is kept in the row so no retry uploads it twice, and a send the server
 * cannot match to an upload uploads it again.
 */
@RunWith(AndroidJUnit4::class)
class VoiceOutboxTest {

    private class FakeVoice : VoiceOutbox {
        val uploads = mutableListOf<String>()
        var uploadError: Exception? = null
        val kept = mutableMapOf<String, Id>()
        val discarded = mutableListOf<String>()
        lateinit var api: ChatApi

        override suspend fun upload(conversationId: Id, local: String, mime: String, durationMs: Long): Id {
            uploads += local
            uploadError?.let { throw it }
            return api.startChatMedia(
                conversationId,
                app.core.model.ChatMediaUploadRequest(kind = "voice", mime = mime, bytes = 4_000, durationMs = durationMs),
            ).mediaId
        }

        override suspend fun sent(local: String, mediaId: Id) {
            kept[local] = mediaId
        }

        override suspend fun discard(local: String) {
            discarded += local
        }
    }

    private val api = ChatApi()
    private val voice = FakeVoice().also { it.api = api }
    private val clock = FakeClock()
    private var ids = 0
    private val store = ChatStore(CacheDatabaseHolder(ApplicationProvider.getApplicationContext(), name = null, diag = Diag.Silent), Diag.Silent)
    private val repo = MessageRepository(api, store, clock, newClientId = { "client-${++ids}" }, diag = Diag.Silent, voice = voice)
    private val c = "1287390234923400001"
    private val local = "r-0f6c2a1e-6d2b-4c1e-9a43-5b8f3e2d7c10.m4a"

    private suspend fun row() = repo.observeNewest(ME, c, 50).first().single()

    @Test
    fun aRecordingGoesUpThenItsMessageIsSentNamingIt() = runTest {
        api.conversation(c)
        val localId = repo.enqueueVoice(ME, c, local, "audio/mp4", 7_420)!!
        val pending = ChatMapping.media(row())!!
        assertEquals(local, pending.local)
        assertNull("nothing uploaded yet", pending.id)

        val outcome = repo.deliver(ME, localId)
        assertTrue(outcome is SendOutcome.Sent)
        assertEquals(listOf(local), voice.uploads)
        val request = api.sent.single()
        assertEquals(MessageKind.Voice, request.kind)
        assertNull("a voice message carries no text", request.body)
        val mediaId = request.mediaId!!
        assertEquals("this phone's file is now the played copy of what was sent", mapOf(local to mediaId), voice.kept)

        val sent = row()
        assertEquals(SendState.SENT.code, sent.sendState)
        assertEquals("the same bubble", localId, sent.localId)
        val media = ChatMapping.media(sent)!!
        assertEquals(mediaId, media.id)
        assertEquals(7_420L, media.durationMs)
        assertNull("the outbox's file name is not kept once sent", media.local)
    }

    @Test
    fun aRetryAfterALostAnswerSendsTheSameRecordingWithoutUploadingItAgain() = runTest {
        api.conversation(c)
        val localId = repo.enqueueVoice(ME, c, local, "audio/mp4", 3_000)!!
        api.sendError = ApiError.Network(IOException("lost"))
        assertEquals(SendOutcome.RetryLater(null), repo.deliver(ME, localId))
        val uploaded = ChatMapping.media(row())!!.id
        assertTrue("the upload is remembered in the row", uploaded != null)

        api.sendError = null
        assertTrue(repo.deliver(ME, localId) is SendOutcome.Sent)
        assertEquals("uploaded once", 1, voice.uploads.size)
        assertEquals(listOf(uploaded, uploaded), api.sent.map { it.mediaId })
        assertEquals(listOf("client-1", "client-1"), api.sent.map { it.clientId })
    }

    @Test
    fun anUploadTheServerNoLongerHasIsUploadedAgain() = runTest {
        api.conversation(c)
        val localId = repo.enqueueVoice(ME, c, local, "audio/mp4", 3_000)!!
        api.sendError = ApiError.Http(422, Problem.of(422, ProblemCodes.UPLOAD_MISSING))
        assertEquals(SendOutcome.RetryLater(null), repo.deliver(ME, localId))
        val after = row()
        assertEquals("still on its way", SendState.PENDING.code, after.sendState)
        assertNull("the next attempt uploads again", ChatMapping.media(after)!!.id)

        api.sendError = null
        assertTrue(repo.deliver(ME, localId) is SendOutcome.Sent)
        assertEquals(2, voice.uploads.size)
        val (first, second) = api.sent.map { it.mediaId }
        assertTrue("a new upload, a new id", first != second)
    }

    @Test
    fun aTicketThatCouldNotBeAskedForIsTriedAgainAndARefusalFailsTheMessage() = runTest {
        api.conversation(c)
        val localId = repo.enqueueVoice(ME, c, local, "audio/mp4", 3_000)!!
        voice.uploadError = ApiError.Network(IOException("offline"))
        assertEquals(SendOutcome.RetryLater(null), repo.deliver(ME, localId))
        assertEquals(SendState.PENDING.code, row().sendState)
        assertTrue("nothing sent without its upload", api.sent.isEmpty())

        voice.uploadError = ApiError.Http(422, Problem.of(422, ProblemCodes.FIELD_INVALID))
        assertEquals(SendOutcome.Refused(ProblemCodes.FIELD_INVALID), repo.deliver(ME, localId))
        assertEquals(SendState.FAILED.code, row().sendState)
    }

    @Test
    fun aRecordingNoLongerOnThePhoneFailsForGoodAndDeletingItDeletesTheFile() = runTest {
        api.conversation(c)
        val localId = repo.enqueueVoice(ME, c, local, "audio/mp4", 3_000)!!
        assertEquals(setOf(local), repo.outboxRecordings(ME))
        voice.uploadError = IOException("gone")
        assertEquals(SendOutcome.Refused(ChatErrors.RECORDING_LOST), repo.deliver(ME, localId))
        val failed = row()
        assertEquals(SendState.FAILED.code, failed.sendState)
        assertEquals(ChatErrors.RECORDING_LOST, failed.errorCode)
        assertEquals("a failed one is still the outbox's", setOf(local), repo.outboxRecordings(ME))

        repo.discard(ME, localId)
        assertEquals(listOf(local), voice.discarded)
        assertTrue(repo.outboxRecordings(ME).isEmpty())
    }

    @Test
    fun aVoiceRowCannotBeSentWithoutTheRecordings() = runTest {
        api.conversation(c)
        val bare = MessageRepository(api, store, clock, newClientId = { "client-${++ids}" }, diag = Diag.Silent)
        val localId = bare.enqueueVoice(ME, c, local, "audio/mp4", 3_000)!!
        assertEquals(SendOutcome.Refused(ChatErrors.RECORDING_LOST), bare.deliver(ME, localId))
        assertTrue(api.sent.isEmpty())
    }
}
