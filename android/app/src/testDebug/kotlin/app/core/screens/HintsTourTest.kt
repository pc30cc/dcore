package app.core.screens

import android.app.LocaleManager
import android.os.LocaleList
import android.view.View
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.BuildConfig
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.R
import app.core.brand.AppBrand
import app.core.cache.SendState
import app.core.feature.card.LocalOwnProfile
import app.core.feature.chat.ChatActions
import app.core.feature.chat.ChatScreen
import app.core.feature.chat.ChatUiState
import app.core.feature.chat.buildTranscript
import app.core.feature.hints.FirstWords
import app.core.feature.hints.OwnQuestionPart
import app.core.feature.hints.OwnQuestionUi
import app.core.feature.hints.ThreadBeginning
import app.core.feature.hints.rememberHints
import app.core.feature.match.LocalMatchMessages
import app.core.feature.match.MatchMessages
import app.core.feature.match.MatchMoment
import app.core.feature.match.MatchPhoto
import app.core.feature.profile.EditProfileRoute
import app.core.feature.requests.LetterFacts
import app.core.feature.requests.MessageLetter
import app.core.i18n.LocalAppName
import app.core.media.PhotoImage
import app.core.model.Catalog
import app.core.model.Conversation
import app.core.model.ConversationPeer
import app.core.model.ConversationSource
import app.core.model.ConversationState
import app.core.model.GifConfig
import app.core.model.MessageKind
import app.core.model.OwnOpener
import app.core.model.PeerPresence
import app.core.model.Photo
import app.core.model.ProfileCard
import app.core.model.TextState
import app.core.net.Backend
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.realtime.RealtimeHealth
import app.core.sync.ChatMessage
import app.core.sync.RequestSendResult
import app.core.ui.components.PhotoScrimBottom
import app.core.ui.components.glassSource
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.season.LocalSeason
import app.core.ui.season.Season
import app.core.ui.theme.AppTheme
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowWindowManagerImpl
import java.lang.reflect.Proxy
import java.time.Duration
import java.time.Instant

/**
 * The first words in each of their three places, and the question somebody
 * put to whoever writes to them: the match, the letter over a photo and a
 * thread nobody has written in, with and without a question, with the
 * longest name and question there can be, over the keyboard, after a day
 * without a word; and one's own question in the editor with its sheet.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp-xhdpi")
class HintsTourTest : PictureTour() {

    private val core: CoreApp get() = ApplicationProvider.getApplicationContext()
    private var view: View? = null
    override var part = ""

    @Before
    fun askTheSampleServer() {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        core.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags(language)
    }

    @After
    fun leaveIt() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    // MARK: - The match

    @Test fun matchLight() = matches()
    @Test @Config(qualifiers = "+night") fun matchDark() = matches()
    @Test @Config(fontScale = 1.5f) fun matchLargeText() = matches()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun matchSmallPhone() = matches()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f) fun matchSmallPhoneLargeText() = matches()
    @Test @Config(qualifiers = "en-w411dp-h891dp-xhdpi") fun matchEnglish() = matches()

    private fun matches() {
        part = "$language-match-"
        page { MatchPage() }
        shoot("hints")
        press(shown.first())
        shoot("chosen")
        clear()
        question = QUESTION
        shoot("asked")
        keyboard()
        shoot("asked-keyboard")
        keyboard(0)
        name = LONG_NAME
        question = LONG_QUESTION
        shoot("asked-long")
        name = null
        question = null
        her = stranger
        shoot("nothing-known")
    }

    @Composable
    private fun MatchPage() {
        val card = named()
        val hints = rememberHints(card, catalog)
        shown = hints
        CompositionLocalProvider(LocalMatchMessages provides MatchMessages { _, _ -> }) {
            MatchMoment(card, mine, {}, {}, conversationId = "777", openers = hints, question = question)
        }
    }

    // MARK: - The letter

    @Test fun letterLight() = letters()
    @Test @Config(qualifiers = "+night") fun letterDark() = letters()
    @Test @Config(fontScale = 1.5f) fun letterLargeText() = letters()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun letterSmallPhone() = letters()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f) fun letterSmallPhoneLargeText() = letters()

    private fun letters() {
        part = "$language-letter-"
        page { LetterPage() }
        shoot("hints")
        press(shown.first())
        shoot("chosen")
        question = QUESTION
        shoot("asked-chosen")
        clear()
        question = LONG_QUESTION
        name = LONG_NAME
        shoot("asked-long")
        keyboard()
        shoot("asked-long-keyboard")
        compose.onNode(hasSetTextAction()).performTextInput("یه بلیت به شیراز، و اول از همه یه فالوده کنار حافظیه. تو چی، کجا می‌رفتی؟")
        shoot("answered")
    }

    @Composable
    private fun LetterPage() {
        val card = named()
        val hints = rememberHints(card, catalog)
        shown = hints
        val page = rememberGlassBackdrop()
        Box(Modifier.fillMaxSize().glassSource(page)) {
            PhotoImage(card.photos.first(), null, Modifier.fillMaxSize(), alignment = Alignment.TopCenter)
            PhotoScrimBottom(Modifier.align(Alignment.BottomCenter).fillMaxWidth().fillMaxHeight(0.56f))
        }
        MessageLetter(card, page, onClosed = {}, maxLength = 500, facts = LetterFacts(hints, question, core.getString(R.string.match_shared_city, "تهران"), left = 3), send = { _, _ -> RequestSendResult.AlreadySent })
    }

    // MARK: - A thread nobody has written in

    @Test fun chatLight() = chats()
    @Test @Config(qualifiers = "+night") fun chatDark() = chats()
    @Test @Config(fontScale = 1.5f) fun chatLargeText() = chats()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun chatSmallPhone() = chats()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-night-xhdpi", fontScale = 1.5f) fun chatSmallPhoneLargeText() = chats()
    @Test @Config(qualifiers = "en-w411dp-h891dp-xhdpi") fun chatEnglish() = chats()

    private fun chats() {
        part = "$language-chat-"
        thread = opened(ThreadBeginning())
        page { ChatScreen(thread, actions, messageMax = 2_000, catalog = catalog, canRecord = true, canSendPhotos = true, gifs = GifConfig(enabled = true)) }
        shoot("hints")
        thread = opened(ThreadBeginning(question = QUESTION))
        shoot("asked")
        keyboard()
        shoot("asked-keyboard")
        keyboard(0)
        name = LONG_NAME
        thread = opened(ThreadBeginning(question = LONG_QUESTION))
        shoot("asked-long")
        keyboard()
        shoot("asked-long-keyboard")
        keyboard(0)
        name = null
        thread = opened(ThreadBeginning(question = QUESTION), listOf(say("1", true, 3, "سلام! یه بارون شمال، چای آتیشی کنار دریا."), say("2", false, 1, "وای چه تصویری!")))
        shoot("answered")
        thread = opened(ThreadBeginning(words = FirstWords.Best), matched = Duration.ofHours(30))
        shoot("silent")
        thread = opened(ThreadBeginning(words = FirstWords.None), matched = Duration.ofHours(60))
        shoot("silent-later")
    }

    private var thread by mutableStateOf(ChatUiState())

    private fun opened(begins: ThreadBeginning, said: List<ChatMessage> = emptyList(), matched: Duration = Duration.ofHours(1)): ChatUiState {
        val card = named()
        val conversation = Conversation(
            id = CONVERSATION,
            peer = ConversationPeer(card.id, card.name, card.photos.firstOrNull(), card.verified, online = true, activeRecently = true),
            state = ConversationState.Active,
            source = ConversationSource.Like,
            createdAt = now.minus(matched),
        )
        return ChatUiState(
            me = SampleData.ME,
            conversation = conversation,
            items = buildTranscript(said.reversed(), emptyList(), conversation, readReceipts = true, atTop = true, me = SampleData.ME),
            loading = false,
            moreOlder = false,
            connection = RealtimeHealth.CONNECTED,
            presence = PeerPresence(online = true),
            own = own,
            peerCard = card,
            couplet = runBlocking { core.graph.poems.shared(CONVERSATION) },
            begins = begins,
        )
    }

    private fun say(id: String, mine: Boolean, minutesAgo: Long, body: String) = ChatMessage(
        localId = "m-$id", serverId = 1_287_390_234_923_400_000 + id.toLong(), clientId = "c-$id", conversationId = CONVERSATION,
        senderId = if (mine) SampleData.ME else her.id, mine = mine, kind = MessageKind.Text, body = body, refId = null, media = null, call = null,
        at = now.minus(Duration.ofMinutes(minutesAgo)), state = SendState.SENT, errorCode = null,
    )

    private val actions = Proxy.newProxyInstance(ChatActions::class.java.classLoader, arrayOf(ChatActions::class.java)) { self, method, args ->
        when (method.name) {
            "hashCode" -> 1
            "equals" -> self === args[0]
            "toString" -> "actions"
            "send", "startRecording" -> true
            else -> null
        }
    } as ChatActions

    // MARK: - One's own question, in the editor

    @Test fun editorLight() = editor()
    @Test @Config(qualifiers = "+night") fun editorDark() = editor()
    @Test @Config(fontScale = 1.5f) fun editorLargeText() = editor()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun editorSmallPhone() = editor()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-night-xhdpi", fontScale = 1.5f) fun editorSmallPhoneLargeText() = editor()
    @Test @Config(qualifiers = "en-w411dp-h891dp-xhdpi") fun editorEnglish() = editor()

    private fun editor() {
        part = "$language-editor-"
        val server = core.graph.api as SampleApi
        runBlocking { core.graph.config.refresh() }
        page { CompositionLocalProvider(LocalSeason provides season) { EditProfileRoute(onBack = {}) } }
        val ideas = core.graph.config.config.value!!.opener.ideas
        toTheCard(R.string.opener_add)
        shoot("none")

        compose.onNodeWithText(core.getString(R.string.opener_add)).performClick()
        season = Season("yalda", questions = listOf("شب یلدا رو با کی و چطوری می‌گذرونی؟"))
        shoot("sheet-season")
        season = null
        shoot("sheet")
        tap(ideas.first())
        shoot("sheet-idea")
        type(LONG_QUESTION + " بعدش چی؟")
        shoot("sheet-too-long")
        // Over the keyboard it is written, not only seen.
        type(LONG_QUESTION)
        keyboard()
        type(LONG_QUESTION + " بعدش چی؟")
        shoot("sheet-too-long-keyboard")
        keyboard(0)
        type("آیدیم @negar_67 رو داری؟")
        tap(core.getString(R.string.edit_save))
        shoot("sheet-refused")
        type(LONG_QUESTION)
        shoot("sheet-long")

        server.openers.next = TextState.Checking
        tap(core.getString(R.string.edit_save))
        shoot("checking-said")
        core.mainLooper.let { shadowOf(it).idleFor(Duration.ofSeconds(8)) }
        toTheCard(R.string.opener_checking)
        shoot("checking")

        server.openers.next = TextState.Rejected
        compose.onNodeWithText(LONG_QUESTION).performClick()
        settle()
        type("ارزون‌ترین فروشگاه شهر رو بلدی؟")
        tap(core.getString(R.string.edit_save))
        shoot("sheet-declined")
        compose.onNode(hasContentDescription(core.getString(R.string.action_close)) and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        toTheCard(R.string.opener_mine)
        shoot("declined")

        server.openers.next = TextState.Approved
        compose.onNodeWithText("ارزون‌ترین فروشگاه شهر رو بلدی؟").performClick()
        settle()
        type(QUESTION)
        tap(core.getString(R.string.edit_save))
        shoot("saved-said")
        core.mainLooper.let { shadowOf(it).idleFor(Duration.ofSeconds(8)) }
        shoot("saved")
        compose.onNodeWithText(QUESTION).performClick()
        shoot("sheet-again")
    }

    /** The editor read down to the question's card, with what stands under it in sight. */
    private fun toTheCard(words: Int) {
        val said = hasText(core.getString(words))
        compose.waitUntil(10_000) { compose.onAllNodes(said).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(said).performScrollTo()
        val page = compose.onAllNodes(hasScrollAction()).onFirst()
        page.performTouchInput { swipeUp(startY = height * 0.7f, endY = height * 0.45f, durationMillis = 700) }
        settle()
    }

    /** Writes [words] in the sheet's field, in place of what stands there. */
    private fun type(words: String) {
        compose.onNode(hasSetTextAction()).performTextReplacement(words)
        settle()
    }

    private fun tap(words: String) {
        compose.onNode(hasText(words) and hasClickAction() and hasAnyAncestor(isDialog()) and !hasSetTextAction()).performClick()
        settle()
    }

    private var season by mutableStateOf<Season?>(null)

    /** The card in every state others never see at once: read, not read, none, on the page, with the team, declined. */
    @Test fun cardsLight() = cards()
    @Test @Config(qualifiers = "+night") fun cardsDark() = cards()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f) fun cardsSmallPhoneLargeText() = cards()

    private fun cards() {
        part = "$language-cards-"
        var shown by mutableStateOf(listOf(OwnQuestionUi(on = true), OwnQuestionUi(on = true, failed = true), OwnQuestionUi(on = true, read = true)))
        page {
            Column(Modifier.fillMaxSize().background(AppTheme.template.colors.bg).padding(horizontal = 20.dp)) {
                for (ui in shown) OwnQuestionPart(ui, name ?: "آرش", onOpen = {}, onRetry = {})
            }
        }
        shoot("before")
        fun with(text: String, status: TextState, reason: String? = null) = OwnQuestionUi(on = true, read = true, question = OwnOpener(text, status, reason))
        shown = listOf(with(QUESTION, TextState.Approved), with(QUESTION, TextState.Checking))
        shoot("read")
        name = LONG_NAME
        shown = listOf(with(LONG_QUESTION, TextState.Rejected, "تبلیغ و فروش مجاز نیست."), with(QUESTION, TextState.Rejected))
        shoot("declined")
    }

    // MARK: - What they are drawn from

    private val now: Instant = Instant.now()
    private var her by mutableStateOf(SampleData.person(NEGAR)!!.withFace())
    private var name by mutableStateOf<String?>(null)
    private var question by mutableStateOf<String?>(null)
    private var shown = emptyList<String>()

    /** Somebody who has said nothing about themselves. */
    private val stranger = SampleData.person(NEGAR)!!.withFace().let { it.copy(about = "", prompts = emptyList(), fields = emptyList(), job = null, city = null) }
    private val mine = MatchPhoto.Remote(hashed(SampleData.people.first().photos.first().copy(id = MINE, url = "https://media.example.com/p/$MINE/1/640.webp")))
    private val own by lazy { runBlocking { core.graph.api.me().value.profile } }
    private val catalog: Catalog by lazy { SampleData.config(BuildConfig.STORE, language, 1).catalog }
    private val language: String get() = app.resources.configuration.locales[0].language

    private fun named(): ProfileCard = name?.let { her.copy(name = it) } ?: her
    private fun ProfileCard.withFace(): ProfileCard = copy(photos = photos.map(::hashed))
    private fun hashed(photo: Photo): Photo = TourPhotos.blurhashFor(photo.id)?.let { photo.copy(blurhash = it) } ?: photo

    // MARK: - Showing them

    private fun page(content: @Composable () -> Unit) {
        compose.runOnUiThread { WindowCompat.setDecorFitsSystemWindows(compose.activity.window, false) }
        show(PEOPLE) {
            view = LocalView.current
            CompositionLocalProvider(LocalAppGraph provides core.graph, LocalAppName provides AppBrand.appName, LocalOwnProfile provides { own }) {
                Surface(Modifier.fillMaxSize(), content = content)
            }
        }
        keyboard(0)
        settle()
    }

    /** What the page shows once everything on it has come to rest. */
    private fun shoot(name: String) {
        settle()
        write(name)
    }

    private fun clear() {
        compose.onNode(hasSetTextAction()).performTextClearance()
        settle()
    }

    private fun press(words: String) {
        compose.onNode(hasText(words) and hasClickAction() and !hasSetTextAction()).performClick()
        settle()
    }

    private fun settle() {
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(1_500)
        compose.waitForIdle()
    }

    /** The bars of a phone with a navigation pill, and a keyboard [height] dp tall (0: down). */
    private fun keyboard(height: Int = if (app.resources.configuration.screenHeightDp < 700) 230 else 300) {
        val density = compose.density.density
        compose.runOnUiThread {
            val sheets = Shadow.extract<ShadowWindowManagerImpl>(compose.activity.windowManager).views
            val insets = WindowInsetsCompat.Builder()
                .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, (STATUS * density).toInt(), 0, 0))
                .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, (NAVIGATION * density).toInt()))
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, (height * density).toInt()))
                .setVisible(WindowInsetsCompat.Type.ime(), height > 0)
                .build()
            (listOf(view!!) + sheets).distinct().forEach { ViewCompat.dispatchApplyWindowInsets(it, insets) }
        }
        compose.waitForIdle()
    }

    private companion object {
        const val CONVERSATION = "1287390234923499999"
        const val NEGAR = "bnegar2kq7xm4"
        const val MINE = "8001"
        const val STATUS = 32
        const val NAVIGATION = 24
        const val QUESTION = "بهترین چای زندگیت کجا بود؟"
        const val LONG_NAME = "سیده فاطمه‌زهرا نازنین"

        /** As long as one may be: 120 characters. */
        const val LONG_QUESTION = "اگه همین الان یه بلیت یه‌طرفه به هر جای دنیا که دلت بخواد تو دستت بود، کجا می‌رفتی و اولین کاری که اونجا می‌کردی چی بود؟"
        val PEOPLE = mapOf("9001" to "people/p-negar.jpg", MINE to "people/man-arash.jpg")
    }
}
