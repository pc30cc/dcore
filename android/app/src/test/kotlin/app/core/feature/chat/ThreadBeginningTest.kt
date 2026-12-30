package app.core.feature.chat

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.cache.CacheDatabaseHolder
import app.core.cache.ChatStore
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.hints.Beginnings
import app.core.feature.hints.FirstWords
import app.core.feature.hints.OpeningQuestions
import app.core.feature.hints.QuietMatches
import app.core.model.Config
import app.core.model.Entitlements
import app.core.model.MessageRequestsPage
import app.core.model.OpenerConfig
import app.core.model.Problem
import app.core.model.ProfileCard
import app.core.model.RequestBox
import app.core.net.ApiError
import app.core.net.Fetched
import app.core.net.ServerApi
import app.core.storage.MemorySecretStore
import app.core.sync.ChatSync
import app.core.sync.ConversationRepository
import app.core.sync.EntitlementRepository
import app.core.sync.MessageRepository
import app.core.sync.MessageRequestsRepository
import app.core.testing.ChatApi
import app.core.testing.ChatApi.Companion.ME
import app.core.testing.ChatApi.Companion.PEER
import app.core.testing.unsupportedApi
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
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
import java.io.IOException
import java.time.Duration

/**
 * What a thread begins with: the other's own question is asked for only
 * where nobody has written yet, nothing waits for it and nothing is said
 * when it does not come; the first words are all there for a new match, the
 * best once more after a day without a word, and forgotten once there is one.
 */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(AndroidJUnit4::class)
class ThreadBeginningTest {

    private val dispatcher = StandardTestDispatcher()
    private val api = ChatApi()
    private val store = MemorySecretStore()
    private val config = MutableStateFlow<Config?>(on(true))
    private val asked = mutableListOf<String>()
    private var answer: suspend () -> String? = { TEA }
    private val questions = OpeningQuestions(ask = { asked += it; answer() }, config, turnedOff = { config.value = on(false) })

    @Before fun setUp() = Dispatchers.setMain(dispatcher)

    @After fun tearDown() = Dispatchers.resetMain()

    private fun on(enabled: Boolean) = Config(opener = OpenerConfig(enabled = enabled))

    private fun TestScope.now() = Clock { api.now().toEpochMilli() + testScheduler.currentTime }

    /** The thread [C] opened, two who met on the first of the month: with [said] messages of theirs, or none. */
    private suspend fun TestScope.thread(said: Int = 0): ChatViewModel = visit(chat(said))

    /** The phone's chat with [C] in its list. */
    private suspend fun TestScope.chat(said: Int = 0): ChatSync {
        val holder = CacheDatabaseHolder(ApplicationProvider.getApplicationContext(), name = null, diag = Diag.Silent) {
            it.setQueryCoroutineContext(dispatcher).allowMainThreadQueries()
        }
        val messages = ChatStore(holder, Diag.Silent)
        val sync = ChatSync(
            api = api,
            conversations = ConversationRepository(api, messages, now(), Diag.Silent, onGone = QuietMatches(store)::forget),
            messages = MessageRepository(api, messages, now(), diag = Diag.Silent),
            requests = MessageRequestsRepository(NoRequests, now(), diag = Diag.Silent),
            scope = backgroundScope,
            clearStore = messages::clearAll,
            keepOnly = messages::keepOnly,
            clock = now(),
            diag = Diag.Silent,
        )
        holder.get()
        sync.setAccount(ME, active = true)
        sync.setForeground(true)
        runCurrent()
        api.conversation(C)
        if (said > 0) api.fill(C, 1_000, said)
        sync.reconcile("test")
        runCurrent()
        return sync
    }

    private fun TestScope.visit(sync: ChatSync, known: KnownCards = KnownCards()): ChatViewModel {
        val vm = ChatViewModel(
            conversationId = C,
            sync = sync,
            entitlements = EntitlementRepository(fetch = { Fetched(Entitlements(), changed = true) }),
            profiles = { error("the first words are made of what this phone knows") },
            clock = now(),
            diag = Diag.Silent,
            knownCards = known,
            beginnings = Beginnings(questions, QuietMatches(store), clock = now()),
        )
        runCurrent()
        return vm
    }

    private object NoRequests : ServerApi by unsupportedApi() {
        override suspend fun messageRequests(box: RequestBox, cursor: String?) = MessageRequestsPage()
    }

    private val ChatViewModel.begins get() = state.value.begins

    @Test
    fun theChatIsThereBeforeTheQuestionAndCanBeWrittenIn() = runTest(dispatcher) {
        val slow = CompletableDeferred<String?>()
        answer = { slow.await() }
        val vm = thread()
        assertTrue(vm.state.value.starts)
        assertNull(vm.begins.question)
        assertEquals(listOf(PEER), asked)
        assertTrue(vm.send("Hi Negar"))
        runCurrent()
        assertFalse("somebody wrote", vm.state.value.starts)
        assertEquals(listOf("Hi Negar"), api.sent.map { it.body })
        slow.complete(TEA)
        runCurrent()
        assertEquals("one answer to one question", 1, asked.size)
    }

    @Test
    fun theQuestionStaysOverItsAnswer() = runTest(dispatcher) {
        val vm = thread()
        assertEquals(TEA, vm.begins.question)
        vm.send("In Lahijan, with my grandfather")
        runCurrent()
        assertFalse(vm.state.value.starts)
        assertEquals(TEA, vm.begins.question)
        assertEquals(1, asked.size)
    }

    @Test
    fun aThreadWithMessagesAsksForNothing() = runTest(dispatcher) {
        val vm = thread(said = 2)
        assertFalse(vm.state.value.starts)
        assertNull(vm.begins.question)
        assertEquals(emptyList<String>(), asked)
        assertEquals(FirstWords.None, vm.begins.words)
    }

    /** The words quote the other's profile: they leave the phone with the conversation, whoever ended it. */
    @Test
    fun whatWasOfferedGoesWithTheConversation() = runTest(dispatcher) {
        val words = listOf("Your answer was “A night train…”. Where to?")
        thread().offered(words)
        runCurrent()
        assertEquals(words, QuietMatches(store).words(C))
        // I take the match back: the thread is still in front when the server says yes.
        thread().unmatch()
        runCurrent()
        assertTrue("nothing about it stays behind", store.storedSecrets.isEmpty())

        // The other does, while this phone is elsewhere: the list no longer names it.
        QuietMatches(store).keep(C, words)
        val sync = chat()
        api.conversations.clear()
        api.listChanged = true
        sync.reconcile("test")
        runCurrent()
        assertTrue("nothing about it stays behind", store.storedSecrets.isEmpty())
    }

    /** The words are made of the profile while the app has it in mind; only for one it forgot does it unseal what was offered then. */
    @Test
    fun whatWasOfferedIsUnsealedOnlyForAForgottenProfile() = runTest(dispatcher) {
        QuietMatches(store).keep(C, listOf("Mountains or sea?"))
        val sync = chat()
        assertEquals(listOf("Mountains or sea?"), visit(sync).begins.before)
        val known = KnownCards().apply { keep(ME, ProfileCard(id = PEER, name = "Negar")) }
        assertEquals(emptyList<String>(), visit(sync, known).begins.before)
    }

    @Test
    fun noAnswerSaysNothingAndTheChatGoesOn() = runTest(dispatcher) {
        for (trouble in listOf(ApiError.Http(404, Problem.of(404, "not_found")), ApiError.Http(429, Problem.of(429, "rate_limited")), ApiError.Network(IOException("no network")))) {
            answer = { throw trouble }
            questions.clear()
            val vm = thread()
            assertNull(vm.begins.question)
            assertFalse("the chat stays open", vm.state.value.gone || vm.state.value.left || vm.state.value.loadFailed)
            assertNull(vm.state.value.notice)
        }
    }

    @Test
    fun turnedOffInTheMiddleTheQuestionGoes() = runTest(dispatcher) {
        val vm = thread()
        assertEquals(TEA, vm.begins.question)
        config.value = on(false)
        runCurrent()
        assertNull(vm.begins.question)
        assertTrue(vm.state.value.starts)
    }

    @Test
    fun aMatchSilentForDaysIsOfferedTheBestOnce() = runTest(dispatcher) {
        // Two who met on the first of the month, five days ago.
        val first = thread()
        assertEquals(FirstWords.Best, first.begins.words)
        first.offered(listOf("Mountains or sea?", "Tea or coffee?"))
        runCurrent()
        val later = thread()
        assertEquals("this once", FirstWords.None, later.begins.words)
        assertEquals("what was offered waits on the phone", listOf("Mountains or sea?", "Tea or coffee?"), later.begins.before)
        later.send("Mountains or sea?")
        runCurrent()
        assertEquals("and goes when somebody writes", emptyList<String>(), QuietMatches(store).words(C))
    }

    @Test
    fun aNewMatchIsOfferedEverythingEachTime() = runTest(dispatcher) {
        val met = api.conversation(C).createdAt
        api.now = { met.plus(Duration.ofHours(3)) }
        assertEquals(FirstWords.All, thread().begins.words)
        assertEquals(FirstWords.All, thread().begins.words)
    }

    private companion object {
        const val C = "1287390234923400001"
        const val TEA = "Where did you have the best tea of your life?"
    }
}
