package app.core.screens

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.LocaleManager
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.Uri
import android.os.Handler
import android.os.LocaleList
import android.os.Looper
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.Window
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.app.ActivityOptionsCompat
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.BuildConfig
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.R
import app.core.brand.AppBrand
import app.core.cache.SendState
import app.core.feature.call.CallHeaderButtons
import app.core.feature.call.CallHeaderState
import app.core.feature.chat.ChatActions
import app.core.feature.chat.ChatScreen
import app.core.feature.chat.ChatUiState
import app.core.feature.chat.ConversationsActions
import app.core.feature.chat.ConversationsScreen
import app.core.feature.chat.ConversationsUiState
import app.core.feature.chat.LocalChatHeaderActions
import app.core.feature.chat.MORE_TAG
import app.core.feature.chat.PHOTO_BUBBLE_TAG
import app.core.feature.chat.PHOTO_SEND_BUTTON_TAG
import app.core.feature.chat.PHOTO_TAG
import app.core.feature.chat.RECORDING_SEND_TAG
import app.core.feature.chat.RECORD_TAG
import app.core.feature.chat.RecordingState
import app.core.feature.chat.UnreadAtOpen
import app.core.feature.chat.VoiceWaves
import app.core.feature.chat.buildTranscript
import app.core.feature.chat.withUnread
import app.core.feature.likes.LikesTotal
import app.core.i18n.LocalAppName
import app.core.media.LocalRemoteImages
import app.core.media.VoicePlayback
import app.core.model.CallKind
import app.core.model.CallLine
import app.core.model.CallOutcome
import app.core.model.CallSwitches
import app.core.model.CallsAllowed
import app.core.model.Conversation
import app.core.model.ConversationPeer
import app.core.model.ConversationSource
import app.core.model.ConversationState
import app.core.model.GifConfig
import app.core.model.Message
import app.core.model.MessageKind
import app.core.model.MessageMedia
import app.core.model.PeerPresence
import app.core.model.ProfileCard
import app.core.net.Backend
import app.core.net.SampleData
import app.core.realtime.RealtimeHealth
import app.core.sync.ChatMessage
import app.core.ui.LocalIoDispatcher
import app.core.ui.components.PagePhotoBox
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.io.File
import java.lang.reflect.Proxy
import java.time.Duration
import java.time.Instant
import java.util.Locale
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowWindowManagerImpl

/**
 * The states of the chats the sample backend's tour cannot reach by itself,
 * drawn from state made here. A thread: a match nobody wrote to yet, a photo
 * about to be sent, a long talk with photos, emoji, a link and voice, a
 * message lifted with its reactions, a voice message being recorded (hands
 * free, and held) and one playing, a photo full screen, a talk that ended, a
 * report. The list: full, run under its glass bar, searched, a row lifted
 * with its menu, waiting, empty.
 *
 * With `SCREENS_DIR` set they are written there as PNGs
 * (`<store>-<language>-<theme>-t<nn>-<name>.png`, the list's with `l`), as
 * [ScreenTourTest] does.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class ChatTourTest {

    @get:Rule(order = 0) val fontScale = TourFontScale()
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()
    private val outDir: File? = System.getenv("SCREENS_DIR")?.takeIf { it.isNotBlank() }?.let(::File)
    private var flow = "t"
    private var shot = 0

    @Before
    fun askTheSampleServer() {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
    }

    @After
    fun leaveIt() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    // MARK: - A thread

    /** The server's number of each message of the thread, in the order they are first named. */
    private val ids = HashMap<String, Long>()

    private var state by mutableStateOf(ChatUiState())
    private var recording by mutableStateOf<RecordingState?>(null)
    private var playback by mutableStateOf<VoicePlayback?>(null)

    @Test @Config(qualifiers = "+fa") fun threadPersianLight() = thread()
    @Test @Config(qualifiers = "+fa-night") fun threadPersianDark() = thread()
    @Test @Config(qualifiers = "+fa", fontScale = 1.5f) fun threadPersianLargeText() = thread()
    @Test @Config(qualifiers = "+en") fun threadEnglishLight() = thread()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun threadPersianSmallPhone() = thread()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-night-xhdpi", fontScale = 1.5f) fun threadPersianSmallPhoneLargeText() = thread()

    private fun thread() {
        start()
        val said = talk()

        state = open(emptyList()).copy(peerCard = SampleData.person(NEGAR))
        settle()
        capture("start")
        state = open(emptyList())
        settle()
        capture("start-unknown")

        compose.onNodeWithTag(MORE_TAG).performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag(PHOTO_TAG)).fetchSemanticsNodes().isNotEmpty() }
        settle()
        capture("attach")
        compose.onNodeWithTag(PHOTO_TAG).performClick()
        settle()
        captureWithWindows("photo-send")
        compose.onNodeWithTag(PHOTO_SEND_BUTTON_TAG).performClick()
        settle()

        state = open(said)
        settle()
        capture("talk")
        state = open(said).copy(typing = true)
        settle()
        capture("typing")
        state = open(said)
        settle()
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(12)
        settle()
        capture("talk-older")
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(0)

        // Words in the composer: the microphone has turned into the send.
        compose.onNode(hasSetTextAction()).performTextInput("پس پنج‌شنبه ساعت ۷ می‌بینمت")
        settle()
        capture("typed")
        compose.onNode(hasSetTextAction()).performSemanticsAction(SemanticsActions.SetText) { it(AnnotatedString("")) }

        // Her message lifted, then the reader's own.
        lift("کافه‌ی خودمون")
        capture("reactions")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        settle()
        lift("پس پنج‌شنبه")
        capture("reactions-own")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        settle()

        playback = VoicePlayback("m-voice", playing = true, loading = false, positionMs = 7_000, durationMs = 18_000)
        settle()
        capture("voice-playing")
        playback = null

        speak(hold = false)
        capture("recording")
        recording = null
        settle()
        speak(hold = true)
        capture("recording-held")
        compose.onNodeWithTag(RECORDING_SEND_TAG).performTouchInput { up() }
        recording = null
        settle()

        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(12)
        settle()
        compose.onAllNodes(hasTestTag(PHOTO_BUBBLE_TAG), useUnmergedTree = true)[0].performClick()
        settle()
        captureWithWindows("photo-open")
        compose.onNode(hasContentDescription(str(R.string.chat_photo_close))).performClick()
        settle()

        state = open(said).let { it.copy(conversation = it.conversation!!.copy(state = ConversationState.Ended), ended = true) }
        settle()
        capture("ended")
        state = ChatUiState(loading = true, conversation = conversation())
        settle()
        capture("waiting")

        state = open(said)
        settle()
        lift("کافه‌ی خودمون")
        compose.onNodeWithText(str(R.string.chat_action_report)).performClick()
        settle()
        captureWithWindows("report")
    }

    // MARK: - What is said

    private fun talk(): List<ChatMessage> = listOf(
        say("1", true, 60 * 26, "سلام! عکس دماوندت خیلی قشنگ بود"),
        say("2", false, 60 * 26 - 4, "سلام، ممنون! پارسال تابستون با یه گروه کوهنوردی رفتم. شبش توی پناهگاه بارگاه سوم موندیم و صبح زود راه افتادیم، از قشنگ‌ترین طلوع‌هایی بود که دیدم."),
        say("3", true, 60 * 26 - 9, "وای چه خوب"),
        say("4", true, 60 * 26 - 10, "منم دلم می‌خواد امسال برم"),
        say("5", false, 60 * 25, null, MessageKind.Image, MessageMedia(id = "tall", mime = "image/webp", w = 1080, h = 1440)),
        say("6", false, 60 * 25 - 1, "اینم همون صبح"),
        say("7", true, 60 * 25 - 3, "😍😍"),
        say("8", true, 200, "معرکه‌ست! کجا همو ببینیم؟"),
        say("9", false, 180, "کافه‌ی خودمون توی خیابون ایرانشهر چطوره؟ منوش اینجاست: cafe.example.com/menu"),
        say("voice", false, 90, null, MessageKind.Voice, MessageMedia(id = "v1", mime = "audio/mp4", durationMs = 18_000)),
        say("call", false, 80, null, MessageKind.Call, call = CallLine("77", CallKind.Audio, CallOutcome.Completed, now.minusSeconds(80 * 60), durationSeconds = 754, caller = NEGAR)),
        say("10", true, 20, null, MessageKind.Voice, MessageMedia(id = "v2", mime = "audio/mp4", durationMs = 7_000)),
        say("11", true, 12, "پس پنج‌شنبه؟"),
        say("12", false, 3, "پنج‌شنبه عالیه"),
        say("13", false, 2, "می‌بینمت 🌿"),
    )

    /** Made after [talk], whose messages have the lower numbers. */
    private val marks by lazy {
        listOf(
            say("r1", false, 11, "❤️", MessageKind.Reaction, ref = "11"),
            say("r2", true, 60 * 25 - 2, "😍", MessageKind.Reaction, ref = "5"),
        )
    }

    private val now: Instant = Instant.now()

    private fun id(name: String): Long = ids.getOrPut(name) { 1_287_390_234_923_400_000 + ids.size + 1 }

    private fun say(name: String, mine: Boolean, minutesAgo: Long, body: String?, kind: MessageKind = MessageKind.Text, media: MessageMedia? = null, call: CallLine? = null, ref: String? = null) = ChatMessage(
        localId = "m-$name", serverId = id(name), clientId = "c-$name", conversationId = CONVERSATION,
        senderId = if (mine) SampleData.ME else NEGAR, mine = mine, kind = kind, body = body, refId = ref?.let(::id), media = media, call = call,
        at = now.minus(Duration.ofMinutes(minutesAgo)), state = SendState.SENT, errorCode = null,
    )

    private fun conversation(matched: Duration = Duration.ofHours(1)): Conversation {
        val card = SampleData.person(NEGAR)!!
        return Conversation(
            id = CONVERSATION,
            peer = ConversationPeer(card.id, card.name, card.photos.firstOrNull(), card.verified, online = true, activeRecently = true),
            state = ConversationState.Active,
            source = ConversationSource.Like,
            createdAt = now.minus(matched),
            callsAllowed = CallsAllowed(me = true, peer = true),
            peerDeliveredId = id("11").toString(),
            peerReadId = id("11").toString(),
        )
    }

    private fun open(said: List<ChatMessage>): ChatUiState {
        val conversation = if (said.isEmpty()) conversation() else conversation(matched = Duration.ofDays(3))
        return ChatUiState(
            me = SampleData.ME,
            conversation = conversation,
            items = withUnread(
                buildTranscript(said.reversed(), if (said.isEmpty()) emptyList() else marks, conversation, readReceipts = true, atTop = true, me = SampleData.ME),
                if (said.isEmpty()) null else UnreadAtOpen(2, after = id("11")),
            ),
            loading = false,
            moreOlder = false,
            connection = RealtimeHealth.CONNECTED,
            presence = PeerPresence(online = true),
            own = own,
        )
    }

    private val catalog by lazy { SampleData.config(BuildConfig.STORE, app.resources.configuration.locales[0].language, 1).catalog }

    private val own by lazy { runBlocking { app.graph.api.me().value.profile } }

    // MARK: - The list

    private var chats by mutableStateOf(ConversationsUiState())
    private val listActions = silent<ConversationsActions>()

    @Test @Config(qualifiers = "+fa") fun listPersianLight() = list()
    @Test @Config(qualifiers = "+fa-night") fun listPersianDark() = list()
    @Test @Config(qualifiers = "+fa", fontScale = 1.5f) fun listPersianLargeText() = list()
    @Test @Config(qualifiers = "+en") fun listEnglishLight() = list()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun listPersianSmallPhone() = list()

    private fun list() {
        flow = "l"
        TourPhotos.photoAliases = mapOf("9011" to "people/p-negar.jpg", "9021" to "people/p-elnaz.jpg", "9031" to "people/p-sara.jpg")
        val rows = SampleData.people.drop(3).take(12).mapIndexed(::chat)
        chats = ConversationsUiState(
            me = SampleData.ME,
            newMatches = SampleData.people.take(3).mapIndexed { i, card -> chat(rows.size + i, card).copy(lastMessage = null, unread = 0, createdAt = now.minus(Duration.ofHours(3L + i))) },
            conversations = rows,
            typing = setOf(rows[1].id),
            drafts = mapOf(rows[5].id to "شنبه که برگشتم بریم همون‌جا؟"),
            loading = false,
            connection = RealtimeHealth.CONNECTED,
            own = own,
            hiddenLikes = LikesTotal(27),
        )
        show {
            PagePhotoBox(Modifier.fillMaxSize()) { ConversationsScreen(chats, listActions, Modifier.padding(top = STATUS), catalog = catalog, room = STATUS) }
        }
        settle()
        capture("chats")
        // A finger's way up the list: the title shrinks into the glass bar and the rows run under it.
        compose.onNode(hasScrollToIndexAction() and hasAnyDescendant(hasContentDescription(rows[0].peer.name, substring = true))).performTouchInput { swipeUp(startY = height * 0.7f, endY = height * 0.44f, durationMillis = 600) }
        settle()
        capture("scrolled")
        compose.onNode(hasScrollToIndexAction() and hasAnyDescendant(hasContentDescription(rows[2].peer.name, substring = true))).performScrollToIndex(0)
        settle()
        compose.onNode(hasContentDescription(rows[0].peer.name, substring = true) and SemanticsMatcher.keyIsDefined(SemanticsActions.OnLongClick)).performSemanticsAction(SemanticsActions.OnLongClick)
        settle()
        capture("row-menu")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        settle()
        compose.onNode(hasContentDescription(str(R.string.chats_search)) and hasClickAction()).performClick()
        settle()
        compose.onNode(hasSetTextAction()).performTextInput(rows[0].peer.name.take(2))
        settle()
        capture("search")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        chats = ConversationsUiState()
        settle()
        capture("waiting")
        chats = ConversationsUiState(loading = false, connection = RealtimeHealth.CONNECTED)
        settle()
        capture("empty")
    }

    /** The [i]th conversation of the list, each with another kind of last line. */
    private fun chat(i: Int, card: ProfileCard): Conversation {
        val id = (1_287_390_234_923_500_000 + i).toString()
        val mine = i % 3 == 2
        val at = now.minus(Duration.ofMinutes(4L + i * i * 47))
        val from = if (mine) SampleData.ME else card.id
        val text = listOf("راستی اون کافه‌ای که گفتی کجاست؟", "فردا عصر می‌بینمت", "باشه، پس ساعت ۷ جلوی سینما", "خوابم نمی‌بره 😅", "عکسای سفرت رو دیدم، عالی بودن")[i % 5]
        val last = when (i) {
            3 -> Message("91", id, from, kind = MessageKind.Voice, media = MessageMedia(id = "1", mime = "audio/mp4", durationMs = 14_000), at = at)
            4 -> Message("92", id, from, kind = MessageKind.Image, media = MessageMedia(id = "2", mime = "image/webp", w = 3, h = 4), at = at)
            6 -> Message("93", id, from, kind = MessageKind.Call, call = CallLine("7", CallKind.Video, CallOutcome.Missed, at, caller = card.id), at = at)
            else -> Message((100 + i).toString(), id, from, kind = MessageKind.Text, body = text, at = at)
        }
        return Conversation(
            id = id,
            peer = ConversationPeer(card.id, card.name, card.photos.firstOrNull(), card.verified, online = i % 4 == 0, activeRecently = true),
            state = ConversationState.Active,
            source = ConversationSource.Like,
            createdAt = at.minus(Duration.ofDays(2)),
            lastMessage = last,
            unread = if (mine) 0 else listOf(2, 0, 0, 1, 0)[i % 5],
            peerDeliveredId = last.id,
            peerReadId = last.id.takeIf { i % 2 == 0 },
            muted = i == 7,
        )
    }

    // MARK: - Drawing it

    private val actions = silent<ChatActions>()

    /** Actions that do nothing, and say so where they are asked. */
    private inline fun <reified T> silent(): T = Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { self, method, args ->
        when (method.name) {
            "send", "startRecording" -> true
            "hashCode" -> 1
            "equals" -> self === args[0]
            "toString" -> "actions"
            else -> null
        }
    } as T

    /** A voice as it goes: words, and the pauses between them. */
    private fun loud(at: Int): Float = (0.22f + 0.78f * abs(sin(at * 0.9) * sin(at * PI / 11)).toFloat()) * if (at % 13 in 10..11) 0.25f else 1f

    /** The app's surroundings for [content], as [ScreenTourTest] makes them. */
    private fun show(content: @Composable () -> Unit) {
        shadowOf(app.getSystemService(ActivityManager::class.java)).setMemoryInfo(ActivityManager.MemoryInfo().apply { totalMem = 8L shl 30 })
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags(app.resources.configuration.locales[0].language)
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        TourPhotos.install(app)
        compose.setContent {
            val template = TourPhotos.template ?: Templates.of(if (isSystemInDarkTheme()) Templates.NEON else Templates.WHITE)
            AppTheme(template = template) {
                CompositionLocalProvider(
                    LocalAppGraph provides app.graph,
                    LocalAppName provides AppBrand.appName,
                    LocalRemoteImages provides TourPhotos.enabled,
                    LocalIoDispatcher provides Dispatchers.Main,
                ) { Surface(Modifier.fillMaxSize(), content = content) }
            }
        }
    }

    private fun start() {
        val picture = File.createTempFile("photo", ".webp").apply { writeBytes(app.resources.openRawResource(R.drawable.empty_explore).use { it.readBytes() }) }
        val waves = VoiceWaves(file = { picture }, read = { FloatArray(48, ::loud) }, background = Dispatchers.Main)
        val calls = CallHeaderState(peerName = SampleData.person(NEGAR)!!.name, both = true, switches = CallSwitches(audio = true, video = true), active = true)
        show {
            CompositionLocalProvider(
                LocalChatHeaderActions provides { CallHeaderButtons(calls, onCall = { }, onOpenSettings = { }) },
                LocalActivityResultRegistryOwner provides picks(picture),
            ) {
                ChatScreen(
                    state, actions, messageMax = 2_000, catalog = catalog,
                    canRecord = true, recording = recording, playback = playback, canSendPhotos = true,
                    photoFiles = { _, _ -> picture }, gifs = GifConfig(enabled = true), pace = 1f, waves = waves,
                )
            }
        }
    }

    /** The system's photo picker, giving [picture] at once. */
    private fun picks(picture: File) = object : ActivityResultRegistryOwner {
        override val activityResultRegistry = object : ActivityResultRegistry() {
            override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
                dispatchResult(requestCode, Activity.RESULT_OK, Intent().setData(Uri.fromFile(picture)))
            }
        }
    }

    /** Holds the finger on the bubble that says [text], as long as it takes for its menu to come. */
    private fun lift(text: String) {
        val bubble = hasContentDescription(text, substring = true)
        // On a small phone with large letters it is further up than the screen.
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(bubble)
        settle()
        compose.onAllNodes(bubble)[0].performSemanticsAction(SemanticsActions.OnLongClick)
        settle()
    }

    /** Seconds of a voice message being recorded, the finger still on the microphone when [hold]. */
    private fun speak(hold: Boolean) {
        if (hold) compose.onNodeWithTag(RECORD_TAG).performTouchInput { down(center) }
        for (tick in 0..64) {
            recording = RecordingState(tick * 100L, loud(tick))
            compose.waitForIdle()
        }
        if (hold) compose.onNodeWithTag(RECORDING_SEND_TAG).performTouchInput { moveBy(Offset(24f, 0f)) }
        settle()
    }

    private fun settle() {
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(1_500)
        compose.waitForIdle()
    }

    private fun str(id: Int): String = app.resources.getString(id)

    private fun capture(name: String) {
        if (outDir == null) return
        write(name, compose.onAllNodes(isRoot())[0].captureToImage().asAndroidBitmap())
    }

    /** The activity with the windows over it, as they lie. */
    private fun captureWithWindows(name: String) {
        if (outDir == null) return
        val views = Shadow.extract<ShadowWindowManagerImpl>(compose.activity.windowManager).views
        val screen = copy(compose.activity.window)
        val canvas = Canvas(screen)
        views.mapNotNull { windowProvider(it)?.window }.distinct().forEach { canvas.drawBitmap(copy(it), 0f, 0f, null) }
        write(name, screen)
    }

    private fun windowProvider(view: View): DialogWindowProvider? = when (view) {
        is DialogWindowProvider -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { windowProvider(view.getChildAt(it)) }
        else -> null
    }

    private fun copy(window: Window): Bitmap {
        val decor = window.decorView
        val bitmap = Bitmap.createBitmap(decor.width, decor.height, Bitmap.Config.ARGB_8888)
        PixelCopy.request(window, bitmap, { }, Handler(Looper.getMainLooper()))
        shadowOf(Looper.getMainLooper()).idle()
        return bitmap
    }

    private fun write(name: String, bitmap: Bitmap) {
        val dir = outDir ?: return
        dir.mkdirs()
        val configuration = app.resources.configuration
        val dark = configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        val theme = (if (dark) "dark" else "light") + (if (configuration.screenWidthDp < 360) "-small" else "") +
            (if (configuration.fontScale > 1f) String.format(Locale.ROOT, "-text%.1f", configuration.fontScale) else "")
        File(dir, String.format(Locale.ROOT, "%s-%s-%s-%s%02d-%s.png", BuildConfig.STORE, configuration.locales[0].language, theme, flow, ++shot, name))
            .outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private companion object {
        /** The status bar's room, which the tabs keep free over the list. */
        val STATUS = 40.dp
        const val NEGAR = "bnegar2kq7xm4"
        const val CONVERSATION = "1287390234923400001"
    }
}
