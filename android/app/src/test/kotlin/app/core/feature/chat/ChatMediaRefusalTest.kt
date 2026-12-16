package app.core.feature.chat

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.cache.CacheDatabaseHolder
import app.core.cache.ChatMapping
import app.core.cache.ChatStore
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.card.ScreenTestData
import app.core.media.PickedPhoto
import app.core.model.ChatMedia
import app.core.model.ChatMediaKind
import app.core.model.ChatMediaUploadRequest
import app.core.model.Entitlements
import app.core.model.GifItem
import app.core.model.Id
import app.core.model.MessageKind
import app.core.model.Problem
import app.core.model.ProblemCodes
import app.core.net.ApiError
import app.core.net.Fetched
import app.core.sync.ChatSync
import app.core.sync.ConversationRepository
import app.core.sync.EntitlementRepository
import app.core.sync.MessageRepository
import app.core.sync.MessageRequestsRepository
import app.core.sync.PhotoOutbox
import app.core.sync.VoiceOutbox
import app.core.testing.ChatApi
import app.core.testing.ChatApi.Companion.ME
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A photo, voice message or GIF the server refuses because the plan does not
 * give it (`chat_media_not_allowed`): nothing of it stays in the thread (its
 * file goes too), the person is told which kind once, with no paywall, the
 * entitlements are read again (one request) and the kind reads as off at
 * once, so the composer shows its lock. Another kind stays open, a refused
 * GIF search does the same, and a kind the known plan does not give is not
 * even tried.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(AndroidJUnit4::class)
class ChatMediaRefusalTest {

    private val dispatcher = StandardTestDispatcher()
    private val chat = ChatApi()
    private val c = "1287390234923400001"

    private class Files(private val api: ChatApi) : PhotoOutbox, VoiceOutbox {
        val discarded = mutableListOf<String>()

        override suspend fun upload(conversationId: Id, local: String, mime: String): Id =
            api.startChatMedia(conversationId, ChatMediaUploadRequest(kind = ChatMediaUploadRequest.IMAGE, mime = mime, bytes = 48_000)).mediaId

        override suspend fun upload(conversationId: Id, local: String, mime: String, durationMs: Long): Id =
            api.startChatMedia(conversationId, ChatMediaUploadRequest(kind = ChatMediaUploadRequest.VOICE, mime = mime, bytes = 24_000, durationMs = durationMs)).mediaId

        override suspend fun sent(local: String, mediaId: Id) {}

        override suspend fun discard(local: String) {
            discarded += local
        }
    }

    private val files = Files(chat)

    /** What `GET /v1/me/entitlements` answers, and how often it was asked. */
    private var served = Entitlements()
    private var reads = 0
    private val entitlements = EntitlementRepository(fetch = { reads++; Fetched(served, changed = true) })

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private fun refusal(kind: ChatMediaKind) =
        ApiError.Http(403, Problem.of(403, ProblemCodes.CHAT_MEDIA_NOT_ALLOWED, "kind" to kind.wire, "reason" to "plan"))

    private suspend fun TestScope.sync(): ChatSync {
        val clock = Clock { testScheduler.currentTime }
        val holder = CacheDatabaseHolder(ApplicationProvider.getApplicationContext(), name = null, diag = Diag.Silent) {
            it.setQueryCoroutineContext(dispatcher).allowMainThreadQueries()
        }
        val store = ChatStore(holder, Diag.Silent)
        val sync = ChatSync(
            api = chat,
            conversations = ConversationRepository(chat, store, clock, Diag.Silent),
            messages = MessageRepository(chat, store, clock, diag = Diag.Silent, voice = files, photos = files),
            requests = MessageRequestsRepository(chat, clock, diag = Diag.Silent),
            scope = backgroundScope,
            clearStore = store::clearAll,
            keepOnly = store::keepOnly,
            clock = clock,
            diag = Diag.Silent,
            entitlements = entitlements,
        )
        holder.get()
        sync.setAccount(ME, active = true)
        sync.setForeground(true)
        runCurrent()
        val thread = chat.threads.getOrPut(c) { mutableListOf() }
        thread += chat.message(c, 1_001)
        chat.conversation(c, last = thread.last())
        sync.reconcile("test")
        runCurrent()
        return sync
    }

    private fun TestScope.thread(sync: ChatSync) = ChatViewModel(
        conversationId = c,
        sync = sync,
        entitlements = entitlements,
        profiles = { ScreenTestData.negar.copy(id = it) },
        clock = Clock { testScheduler.currentTime },
        diag = Diag.Silent,
        photos = ChatPhotos { uri -> PickedPhoto("photo-${uri.substringAfterLast('/')}.jpg", "image/jpeg", 800, 600) },
    ).also { runCurrent() }

    /** The thread's rows in the cache: what the transcript is drawn from. */
    private suspend fun rows(sync: ChatSync) = sync.messages.observeNewest(ME, c, 50).first()

    @Test
    fun aRefusedPhotoLeavesNothingTellsOnceAndReadsThePlanAgain() = runTest(dispatcher) {
        val sync = sync()
        val vm = thread(sync)
        assertEquals("the screen read the entitlements once", 1, reads)
        assertTrue(vm.state.value.media.photos)

        chat.mediaError = refusal(ChatMediaKind.Photo)
        served = Entitlements(chatMedia = ChatMedia(photos = false))
        vm.sendPhoto("content://picked/1")
        runCurrent()

        assertEquals(ChatNotice.NotInPlan(vm.state.value.notice!!.id, ChatMediaKind.Photo), vm.state.value.notice)
        assertTrue("nothing half-sent in the thread", rows(sync).none { ChatMapping.kind(it) == MessageKind.Image })
        assertTrue(vm.state.value.items.filterIsInstance<ChatItem.Bubble>().none { it.message.kind == MessageKind.Image })
        assertEquals("its file goes with it", listOf("photo-1.jpg"), files.discarded)
        assertTrue("no send was made", chat.sent.isEmpty())
        assertEquals("one more read of the entitlements", 2, reads)
        assertFalse("the composer shows the lock", vm.state.value.media.photos)
        assertTrue(vm.state.value.media.voice && vm.state.value.media.gifs)
    }

    @Test
    fun aRefusedRecordingGoesWhilePhotosStayOpen() = runTest(dispatcher) {
        val sync = sync()
        val vm = thread(sync)
        chat.mediaError = refusal(ChatMediaKind.Voice)
        served = Entitlements(chatMedia = ChatMedia(voice = false))
        sync.sendVoice(c, "voice-1.m4a", "audio/mp4", 4_000)
        runCurrent()
        assertEquals(ChatMediaKind.Voice, (vm.state.value.notice as ChatNotice.NotInPlan).kind)
        assertTrue(rows(sync).none { ChatMapping.kind(it) == MessageKind.Voice })
        assertEquals(listOf("voice-1.m4a"), files.discarded)
        assertFalse(vm.state.value.media.voice)

        // Photos are still the plan's: one goes up and is sent.
        chat.mediaError = null
        vm.noticeShown(vm.state.value.notice!!.id)
        vm.sendPhoto("content://picked/2")
        runCurrent()
        assertEquals(MessageKind.Image, chat.sent.single().kind)
        assertTrue(rows(sync).any { ChatMapping.kind(it) == MessageKind.Image })
        assertNull("nothing to say about a photo that went", vm.state.value.notice)
    }

    @Test
    fun aRefusedGifAndARefusedSearchAreTheSameAndAKnownLockSendsNothing() = runTest(dispatcher) {
        val sync = sync()
        val vm = thread(sync)
        chat.sendError = refusal(ChatMediaKind.Gif)
        served = Entitlements(chatMedia = ChatMedia(gifs = false))
        vm.sendGif(GifItem("kl:1", 200, 150, "https://cdn.example.com/gif/kl:1/still", "https://cdn.example.com/gif/kl:1/anim"))
        runCurrent()
        assertEquals(ChatMediaKind.Gif, (vm.state.value.notice as ChatNotice.NotInPlan).kind)
        assertTrue(rows(sync).none { ChatMapping.kind(it) == MessageKind.Gif })
        assertEquals(2, reads)
        assertFalse(vm.state.value.media.gifs)

        // The search refused (the sheet closed): told again, read again.
        vm.notInPlan(ChatMediaKind.Gif)
        runCurrent()
        assertEquals(3, reads)
        val told = vm.state.value.notice!!.id

        // The plan as known gives no GIFs: nothing is tried, the person is told.
        chat.sendError = null
        val sends = chat.sent.size
        vm.sendGif(GifItem("kl:2", 200, 150, "https://cdn.example.com/gif/kl:2/still", "https://cdn.example.com/gif/kl:2/anim"))
        runCurrent()
        assertEquals(sends, chat.sent.size)
        assertTrue(vm.state.value.notice!!.id > told)
        assertEquals("no read for what is known", 3, reads)
    }

    @Test
    fun refusalsAtOnceCostOneReadAndAnotherThreadsAreNotTold() = runTest(dispatcher) {
        val sync = sync()
        val vm = thread(sync)
        sync.notInPlan("1287390234923400999", ChatMediaKind.Photo)
        sync.notInPlan("1287390234923400999", ChatMediaKind.Voice)
        runCurrent()
        assertNull("another conversation's refusal is not this thread's", vm.state.value.notice)
        assertEquals("one read for both", 2, reads)

        // A photo the known plan does not give is never prepared nor uploaded.
        served = Entitlements(chatMedia = ChatMedia(photos = false))
        entitlements.refresh()
        runCurrent()
        vm.sendPhoto("content://picked/3")
        runCurrent()
        assertTrue(chat.mediaRequests.isEmpty())
        assertTrue(rows(sync).none { ChatMapping.kind(it) == MessageKind.Image })
        assertEquals(ChatMediaKind.Photo, (vm.state.value.notice as ChatNotice.NotInPlan).kind)
    }
}
