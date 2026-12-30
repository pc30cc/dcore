package app.core.feature.chat

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.cache.CacheDatabaseHolder
import app.core.cache.ChatStore
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.poem.Couplet
import app.core.feature.poem.PoetCouplet
import app.core.model.Entitlements
import app.core.model.MessageKind
import app.core.model.MessageRequestsPage
import app.core.model.OwnProfile
import app.core.model.OwnPrompt
import app.core.model.RequestBox
import app.core.net.Fetched
import app.core.net.ServerApi
import app.core.push.PushAvailability
import app.core.sync.ChatSync
import app.core.sync.ConversationRepository
import app.core.sync.EntitlementRepository
import app.core.sync.MessageRepository
import app.core.sync.MessageRequestsRepository
import app.core.testing.ChatApi
import app.core.testing.ChatApi.Companion.ME
import app.core.testing.unsupportedApi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The own-profile read behind the peer's like-note quote, in the thread and
 * in the chat list: one read when the thread opens and one more on each return
 * to it (an answer edited meanwhile is the one quoted), none while it is away;
 * the list reads it each time it is shown; a read that finds nothing or fails
 * keeps the profile already shown.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(AndroidJUnit4::class)
class ChatOwnProfileTest {

    private val dispatcher = StandardTestDispatcher()
    private val api = ChatApi()
    private val c = "1287390234923400001"

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private fun own(answer: String) = OwnProfile(id = ME, prompts = listOf(OwnPrompt(promptId = 12, position = 0, answer = answer)))

    private suspend fun TestScope.sync(): ChatSync {
        val clock = Clock { testScheduler.currentTime }
        val holder = CacheDatabaseHolder(ApplicationProvider.getApplicationContext(), name = null, diag = Diag.Silent) {
            it.setQueryCoroutineContext(dispatcher).allowMainThreadQueries()
        }
        val store = ChatStore(holder, Diag.Silent)
        val sync = ChatSync(
            api = api,
            conversations = ConversationRepository(api, store, clock, Diag.Silent),
            messages = MessageRepository(api, store, clock, diag = Diag.Silent),
            requests = MessageRequestsRepository(NoRequests, clock, diag = Diag.Silent),
            scope = backgroundScope,
            clearStore = store::clearAll,
            keepOnly = store::keepOnly,
            clock = clock,
            diag = Diag.Silent,
        )
        holder.get()
        sync.setAccount(ME, active = true)
        sync.setForeground(true)
        runCurrent()
        // The peer liked answer 12 with a note.
        api.conversation(c)
        val note = api.message(c, 1_000, kind = MessageKind.LikeNote, body = "Love this", refId = "12")
        api.threads.getOrPut(c) { mutableListOf() } += note
        api.conversation(c, last = note)
        sync.reconcile("test")
        runCurrent()
        return sync
    }

    /** The chat list reads the inbox of requests when shown: an empty one. */
    private object NoRequests : ServerApi by unsupportedApi() {
        override suspend fun messageRequests(box: RequestBox, cursor: String?) = MessageRequestsPage()
    }

    private fun ChatUiState.quote(): LikedQuote? =
        items.filterIsInstance<ChatItem.Bubble>().single { it.message.kind == MessageKind.LikeNote }.liked

    @Test
    fun theOwnProfileIsReadOnOpenAndAgainOnEachReturn() = runTest(dispatcher) {
        val sync = sync()
        var stored: OwnProfile? = own("Sunday hikes")
        var fails = false
        var reads = 0
        val vm = ChatViewModel(
            conversationId = c,
            sync = sync,
            entitlements = EntitlementRepository(fetch = { Fetched(Entitlements(), changed = true) }),
            profiles = { error("the peer's card is not read for a quote") },
            clock = Clock { testScheduler.currentTime },
            diag = Diag.Silent,
            ownProfile = {
                reads++
                if (fails) error("stored copy unreadable")
                stored
            },
        )
        runCurrent()
        assertEquals(1, reads)
        assertEquals(LikedQuote.Answer(12, "Sunday hikes"), vm.state.value.quote())

        // Edited on another screen while this one was away: nothing is read while away,
        // the new words on the return.
        stored = own("Long breakfasts")
        vm.visible(false)
        runCurrent()
        assertEquals(1, reads)
        vm.visible(true)
        runCurrent()
        assertEquals(2, reads)
        assertEquals(LikedQuote.Answer(12, "Long breakfasts"), vm.state.value.quote())

        // Nothing stored any more (signed out elsewhere, cache cleared), or the read fails:
        // the quote already shown stays.
        stored = null
        vm.visible(true)
        runCurrent()
        fails = true
        vm.visible(true)
        runCurrent()
        assertEquals(4, reads)
        assertEquals(LikedQuote.Answer(12, "Long breakfasts"), vm.state.value.quote())
        vm.visible(false)
    }

    @Test
    fun theCoupletComesAndGoesWithThePanelsSwitch() = runTest(dispatcher) {
        val theirs = PoetCouplet("Hafez", Couplet("One", "Two"))
        val couplet = MutableStateFlow<PoetCouplet?>(null)
        val vm = ChatViewModel(
            conversationId = c,
            sync = sync(),
            entitlements = EntitlementRepository(fetch = { Fetched(Entitlements(), changed = true) }),
            profiles = { error("the peer's card is not read for a couplet") },
            clock = Clock { testScheduler.currentTime },
            diag = Diag.Silent,
            couplet = couplet,
        )
        runCurrent()
        assertNull(vm.state.value.couplet)
        couplet.value = theirs
        runCurrent()
        assertEquals(theirs, vm.state.value.couplet)
        couplet.value = null
        runCurrent()
        assertNull(vm.state.value.couplet)
    }

    @Test
    fun withoutAStoredProfileTheNoteIsNotQuoted() = runTest(dispatcher) {
        val sync = sync()
        val vm = ChatViewModel(
            conversationId = c,
            sync = sync,
            entitlements = EntitlementRepository(fetch = { Fetched(Entitlements(), changed = true) }),
            profiles = { error("the peer's card is not read for a quote") },
            clock = Clock { testScheduler.currentTime },
            diag = Diag.Silent,
        )
        runCurrent()
        assertNull(vm.state.value.own)
        assertNull(vm.state.value.quote())
    }

    @Test
    fun theChatListReadsTheOwnProfileEachTimeItIsShown() = runTest(dispatcher) {
        val sync = sync()
        var stored: OwnProfile? = own("Sunday hikes")
        var fails = false
        var reads = 0
        val vm = ConversationsViewModel(sync, flowOf(PushAvailability.AVAILABLE)) {
            reads++
            if (fails) error("stored copy unreadable")
            stored
        }
        backgroundScope.launch { vm.state.collect {} }
        runCurrent()
        assertEquals("not before the list is shown", 0, reads)
        assertNull(vm.state.value.own)

        vm.shown()
        runCurrent()
        assertEquals(1, reads)
        assertEquals(stored, vm.state.value.own)

        stored = own("Long breakfasts")
        vm.shown()
        runCurrent()
        assertEquals(2, reads)
        assertEquals("Long breakfasts", vm.state.value.own?.prompts?.single()?.answer)

        stored = null
        vm.shown()
        runCurrent()
        fails = true
        vm.shown()
        runCurrent()
        assertEquals(4, reads)
        assertEquals("Long breakfasts", vm.state.value.own?.prompts?.single()?.answer)
    }
}
