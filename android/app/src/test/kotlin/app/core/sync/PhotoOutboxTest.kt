package app.core.sync

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.cache.CacheDatabaseHolder
import app.core.cache.ChatMapping
import app.core.cache.ChatStore
import app.core.cache.SendState
import app.core.common.Diag
import app.core.common.FakeClock
import app.core.model.ChatMediaUploadRequest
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
 * Photo messages through the outbox, as recordings go: the picture goes up
 * first, its media id is kept in the row so no retry uploads it twice, and a
 * photo the phone no longer has fails for good.
 */
@RunWith(AndroidJUnit4::class)
class PhotoOutboxTest {

    private class FakePhotos : PhotoOutbox {
        val uploads = mutableListOf<String>()
        var uploadError: Exception? = null
        val kept = mutableMapOf<String, Id>()
        val discarded = mutableListOf<String>()
        lateinit var api: ChatApi

        override suspend fun upload(conversationId: Id, local: String, mime: String): Id {
            uploads += local
            uploadError?.let { throw it }
            return api.startChatMedia(conversationId, ChatMediaUploadRequest(kind = ChatMediaUploadRequest.IMAGE, mime = mime, bytes = 48_000)).mediaId
        }

        override suspend fun sent(local: String, mediaId: Id) {
            kept[local] = mediaId
        }

        override suspend fun discard(local: String) {
            discarded += local
        }
    }

    private val api = ChatApi()
    private val photos = FakePhotos().also { it.api = api }
    private val clock = FakeClock()
    private var ids = 0
    private val store = ChatStore(CacheDatabaseHolder(ApplicationProvider.getApplicationContext(), name = null, diag = Diag.Silent), Diag.Silent)
    private val repo = MessageRepository(api, store, clock, newClientId = { "client-${++ids}" }, diag = Diag.Silent, photos = photos)
    private val c = "1287390234923400001"
    private val local = "r-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d.jpg"

    private suspend fun row() = repo.observeNewest(ME, c, 50).first().single()

    @Test
    fun aPhotoGoesUpThenItsMessageIsSentNamingIt() = runTest {
        api.conversation(c)
        val localId = repo.enqueuePhoto(ME, c, local, "image/jpeg", 1200, 1600)!!
        val pending = ChatMapping.media(row())!!
        assertEquals(local, pending.local)
        assertEquals("the bubble has its shape before anything is uploaded", 1200, pending.w)
        assertEquals(1600, pending.h)
        assertNull(pending.id)
        assertEquals(MessageKind.Image, ChatMapping.kind(row()))

        assertTrue(repo.deliver(ME, localId) is SendOutcome.Sent)
        assertEquals(listOf(local), photos.uploads)
        assertEquals(ChatMediaUploadRequest.IMAGE, api.mediaRequests.single().kind)
        val request = api.sent.single()
        assertEquals(MessageKind.Image, request.kind)
        assertNull("a photo carries no text", request.body)
        val mediaId = request.mediaId!!
        assertEquals("this phone's file is now the shown copy of what was sent", mapOf(local to mediaId), photos.kept)

        val sent = row()
        assertEquals(SendState.SENT.code, sent.sendState)
        assertEquals(localId, sent.localId)
        val media = ChatMapping.media(sent)!!
        assertEquals(mediaId, media.id)
        assertEquals("the server's size and blurhash", 800, media.w)
        assertEquals(1600, media.h)
        assertEquals("LEHV6nWB2yk8pyo0adR*.7kCMdnj", media.blurhash)
        assertNull(media.local)
    }

    @Test
    fun aViewOncePhotoSaysSoAndIsNotKeptAfterItsSend() = runTest {
        api.conversation(c)
        val localId = repo.enqueuePhoto(ME, c, local, "image/jpeg", 1200, 1600, viewOnce = true)!!
        assertTrue("the bubble is a view-once card from the start", ChatMapping.media(row())!!.viewOnce)

        assertTrue(repo.deliver(ME, localId) is SendOutcome.Sent)
        val request = api.sent.single()
        assertEquals(true, request.viewOnce)
        assertEquals("the sender does not keep the picture", listOf(local), photos.discarded)
        assertTrue(photos.kept.isEmpty())
        val media = ChatMapping.media(row())!!
        assertTrue(media.viewOnce)
        assertNull("no size or blurhash would show it", media.blurhash)
        assertEquals(false, media.opened)

        // The recipient opened it: realtime says so, once; a repeat changes nothing.
        val messageId = api.threads.getValue(c).single().id
        repo.markOpened(ME, c, messageId)
        repo.markOpened(ME, c, messageId)
        assertTrue(ChatMapping.media(row())!!.opened)
        repo.markOpened(ME, c, messageId, expired = true)
        assertEquals("opened stays opened", false, ChatMapping.media(row())!!.expired)
    }

    @Test
    fun aPlainPhotoNamesNoViewOnce() = runTest {
        api.conversation(c)
        val localId = repo.enqueuePhoto(ME, c, local, "image/jpeg", 800, 600)!!
        assertTrue(repo.deliver(ME, localId) is SendOutcome.Sent)
        assertNull("not written for a plain photo", api.sent.single().viewOnce)
    }

    @Test
    fun aRetryAfterALostAnswerSendsTheSamePhotoWithoutUploadingItAgain() = runTest {
        api.conversation(c)
        val localId = repo.enqueuePhoto(ME, c, local, "image/jpeg", 800, 600)!!
        api.sendError = ApiError.Network(IOException("lost"))
        assertEquals(SendOutcome.RetryLater(null), repo.deliver(ME, localId))
        val uploaded = ChatMapping.media(row())!!.id
        assertTrue("the upload is remembered in the row", uploaded != null)

        api.sendError = null
        assertTrue(repo.deliver(ME, localId) is SendOutcome.Sent)
        assertEquals("uploaded once", 1, photos.uploads.size)
        assertEquals(listOf(uploaded, uploaded), api.sent.map { it.mediaId })
    }

    @Test
    fun anUploadTheServerNoLongerHasIsUploadedAgain() = runTest {
        api.conversation(c)
        val localId = repo.enqueuePhoto(ME, c, local, "image/jpeg", 800, 600)!!
        api.sendError = ApiError.Http(422, Problem.of(422, ProblemCodes.UPLOAD_MISSING))
        assertEquals(SendOutcome.RetryLater(null), repo.deliver(ME, localId))
        assertNull("the next attempt uploads again", ChatMapping.media(row())!!.id)

        api.sendError = null
        assertTrue(repo.deliver(ME, localId) is SendOutcome.Sent)
        assertEquals(2, photos.uploads.size)
    }

    @Test
    fun aPhotoTheServerRefusesFailsTheMessage() = runTest {
        api.conversation(c)
        val localId = repo.enqueuePhoto(ME, c, local, "image/jpeg", 800, 600)!!
        photos.uploadError = ApiError.Http(415, Problem.of(415, ProblemCodes.UNSUPPORTED_MEDIA_TYPE))
        assertEquals(SendOutcome.Refused(ProblemCodes.UNSUPPORTED_MEDIA_TYPE), repo.deliver(ME, localId))
        assertEquals(SendState.FAILED.code, row().sendState)
        assertTrue("nothing sent without its upload", api.sent.isEmpty())
    }

    @Test
    fun aPhotoThePlanRefusesLeavesTheOutboxWithItsFile() = runTest {
        api.conversation(c)
        val localId = repo.enqueuePhoto(ME, c, local, "image/jpeg", 800, 600)!!
        photos.uploadError = ApiError.Http(403, Problem.of(403, ProblemCodes.CHAT_MEDIA_NOT_ALLOWED, "kind" to "photo", "reason" to "plan"))
        assertEquals(SendOutcome.NotInPlan(c, app.core.model.ChatMediaKind.Photo), repo.deliver(ME, localId))
        assertTrue("no failed bubble is left", repo.observeNewest(ME, c, 50).first().isEmpty())
        assertEquals(listOf(local), photos.discarded)
        assertTrue(repo.outboxPhotos(ME).isEmpty())
        assertTrue(api.sent.isEmpty())
    }

    @Test
    fun aPhotoNoLongerOnThePhoneFailsForGoodAndDeletingItDeletesTheFile() = runTest {
        api.conversation(c)
        val localId = repo.enqueuePhoto(ME, c, local, "image/jpeg", 800, 600)!!
        assertEquals(setOf(local), repo.outboxPhotos(ME))
        assertTrue("a photo is not a recording", repo.outboxRecordings(ME).isEmpty())
        photos.uploadError = IOException("gone")
        assertEquals(SendOutcome.Refused(ChatErrors.PHOTO_LOST), repo.deliver(ME, localId))
        assertEquals(ChatErrors.PHOTO_LOST, row().errorCode)
        assertEquals("a failed one is still the outbox's", setOf(local), repo.outboxPhotos(ME))

        repo.discard(ME, localId)
        assertEquals(listOf(local), photos.discarded)
        assertTrue(repo.outboxPhotos(ME).isEmpty())
    }

    @Test
    fun aPhotoRowCannotBeSentWithoutThePhotos() = runTest {
        api.conversation(c)
        val bare = MessageRepository(api, store, clock, newClientId = { "client-${++ids}" }, diag = Diag.Silent)
        val localId = bare.enqueuePhoto(ME, c, local, "image/jpeg", 800, 600)!!
        assertEquals(SendOutcome.Refused(ChatErrors.PHOTO_LOST), bare.deliver(ME, localId))
        assertTrue(api.sent.isEmpty())
    }
}
