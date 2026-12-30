package app.core.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.feature.call.CallHeaderButtons
import app.core.feature.call.CallHeaderState
import app.core.feature.chat.ChatActions
import app.core.feature.chat.ChatScreen
import app.core.feature.chat.ChatUiState
import app.core.feature.chat.LocalChatHeaderActions
import app.core.feature.chat.buildTranscript
import app.core.feature.home.HomeActions
import app.core.feature.home.HomeScreen
import app.core.feature.likes.LikesStatus
import app.core.feature.likes.LikesUiState
import app.core.feature.main.MainTab
import app.core.feature.poem.DailyPoem
import app.core.feature.poem.PoemBook
import app.core.feature.profile.OwnProfileUi
import app.core.model.CallSwitches
import app.core.model.City
import app.core.model.Conversation
import app.core.model.ConversationPeer
import app.core.model.ConversationSource
import app.core.model.ConversationState
import app.core.model.Entitlements
import app.core.model.LikeItem
import app.core.model.LikeKind
import app.core.model.Me
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.PeerPresence
import app.core.model.Photo
import app.core.model.PhotoStatus
import app.core.model.ProfileCard
import app.core.model.Quota
import app.core.model.Quotas
import app.core.model.Wallet
import app.core.realtime.RealtimeHealth
import app.core.ui.components.AppTabBar
import app.core.ui.components.TabItem
import app.core.ui.components.glassSource
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.season.LocalSeason
import app.core.ui.season.Season
import app.core.ui.season.SeasonLights
import app.core.ui.season.SeasonMotif
import app.core.ui.theme.AppTheme
import java.lang.reflect.Proxy
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.runBlocking
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * What is this app's own, in its places: Home on an ordinary day with the
 * day's ghazal waiting and opened, and on two nights of the year; and the
 * couplet two people share at the head of their chat.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class PersianTourTest : PictureTour() {

    private var season by mutableStateOf<Season?>(null)
    private var poem by mutableStateOf<DailyPoem.Today?>(null)

    override val part get() = "h"

    @Test @Config(qualifiers = "fa-w411dp-h1960dp-xhdpi") fun homePersianLight() = home()
    @Test @Config(qualifiers = "fa-w411dp-h1960dp-night-xhdpi") fun homePersianDark() = home()
    @Test @Config(qualifiers = "fa-w411dp-h2500dp-xhdpi", fontScale = 1.5f) fun homePersianLargeText() = home()
    @Test @Config(qualifiers = "+fa") fun chatPersianLight() = chat()
    @Test @Config(qualifiers = "+fa-night") fun chatPersianDark() = chat()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun chatPersianSmallPhoneLargeText() = chat()

    private fun home() {
        poem = today(184, opened = false)
        show(faces) {
            val glass = rememberGlassBackdrop()
            CompositionLocalProvider(LocalSeason provides season) {
                Box(Modifier.fillMaxSize()) {
                    Box(Modifier.fillMaxSize().glassSource(glass).background(AppTheme.template.colors.bg)) {
                        HomeScreen(
                            own = OwnProfileUi(loading = false, me = arash),
                            entitlements = Entitlements(quotas = Quotas(superlikes = Quota(limit = 1, used = 0), dm = Quota(limit = 3, used = 1)), wallet = Wallet(boost = 1)),
                            planNames = mapOf("plus" to "پلاس", "premium" to "پریمیوم"),
                            actions = HomeActions(onEdit = {}, onPreview = {}, onPlan = {}, onMessages = {}, onBoost = {}, onSuperlikes = {}, onPoem = {}, onInvite = {}),
                            likes = people("sara", "mahsa", "kiana").copy(total = 12),
                            newLikes = 3,
                            views = people("hasti", "tarane").copy(total = 8),
                            people = people("negar", "shida", "parya", "elnaz", "yasaman"),
                            peopleTitle = "نزدیک تو",
                            poem = poem,
                        )
                    }
                    AppTabBar(
                        MainTab.entries.map { TabItem(app.getString(it.label), it.icon, it.selectedIcon) },
                        MainTab.HOME.ordinal, {}, Modifier.align(Alignment.BottomCenter), backdrop = glass,
                    )
                }
            }
        }
        look("ordinary")
        poem = today(184, opened = true)
        look("poem-opened")
        season = festival(SeasonMotif.Stars, 0xFFB3123F, 0xFF4B1D7A, "یلدات مبارک", "بلندترین شب سال، برای یه گفتگوی بلند.")
        poem = today(255, opened = false)
        look("yalda")
        season = festival(SeasonMotif.Petals, 0xFF2FA36B, 0xFF1C8FA8, "نوروزت مبارک", "سال نو، آدمای نو. شاید یکیشون همون باشه.")
        look("nowruz")
    }

    private fun chat() {
        val couplet = runBlocking { PoemBook(app).shared("cccccccccccc1") }
        val negar = person("negar")
        val now = Instant.now()
        val calls = CallHeaderState(peerName = negar.name, both = true, switches = CallSwitches(audio = true, video = true), active = true)
        val conversation = Conversation(
            id = "cccccccccccc1",
            peer = ConversationPeer(negar.id, negar.name, negar.photos.first(), verified = true, online = true, activeRecently = true),
            state = ConversationState.Active,
            source = ConversationSource.Like,
            createdAt = now.minus(Duration.ofMinutes(4)),
        )
        show(faces) {
            CompositionLocalProvider(LocalAppGraph provides (app as CoreApp).graph, LocalChatHeaderActions provides { CallHeaderButtons(calls, onCall = {}, onOpenSettings = {}) }) {
                ChatScreen(
                    ChatUiState(
                        me = arash.id, conversation = conversation, loading = false, moreOlder = false, connection = RealtimeHealth.CONNECTED,
                        items = buildTranscript(emptyList(), emptyList(), conversation, readReceipts = true, atTop = true, me = arash.id),
                        presence = PeerPresence(online = true), own = arash.profile, peerCard = negar, couplet = couplet,
                    ),
                    nothing, messageMax = 2_000, catalog = ProfilePageTourTest.catalog, canSendPhotos = true, canRecord = true,
                )
            }
        }
        look("chat-start")
    }

    /** What moves has come to rest. */
    private fun look(name: String) {
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(6_000)
        compose.waitForIdle()
        screen()
        write(name)
    }

    private fun today(number: Int, opened: Boolean) = runBlocking { DailyPoem.Today(1, PoemBook(app).ghazal(number)!!, opened) }

    private fun festival(motif: SeasonMotif, first: Long, second: Long, greeting: String, line: String) =
        Season(motif.wire, motif = motif, lights = SeasonLights(Color(first), Color(second)), greeting = greeting, line = line)

    private val nothing: ChatActions = Proxy.newProxyInstance(ChatActions::class.java.classLoader, arrayOf(ChatActions::class.java)) { self, method, args ->
        when (method.name) {
            "hashCode" -> 1
            "equals" -> self === args[0]
            "toString" -> "nothing"
            else -> if (method.returnType == Boolean::class.javaPrimitiveType) false else null
        }
    } as ChatActions

    internal companion object {
        /** The people under `GALLERY_PHOTOS`, each with one portrait. */
        val names = mapOf(
            "sara" to "سارا", "mahsa" to "مهسا", "kiana" to "کیانا", "hasti" to "هستی", "tarane" to "ترانه",
            "negar" to "نگار", "shida" to "شیدا", "parya" to "پریا", "elnaz" to "الناز", "yasaman" to "یاسمن",
        )
        val photoIds = names.keys.withIndex().associate { (i, key) -> key to "92${10 + i}" }
        val faces = photoIds.entries.associate { (key, id) -> id to "people/p-$key.jpg" } + ("9100" to "people/man-arash.jpg")

        fun person(key: String) = ProfileCard(
            id = key.padEnd(13, 'a'), name = names.getValue(key), age = 22 + names.keys.indexOf(key), activeRecently = names.keys.indexOf(key) % 3 == 0,
            photos = listOf(Photo(id = photoIds.getValue(key), w = 960, h = 1280, url = "https://media.example.com/p/${photoIds.getValue(key)}/1/640.webp")),
        )

        fun people(vararg keys: String) = LikesUiState(status = LikesStatus.Ready, items = keys.map { LikeItem(liker = person(it), kind = LikeKind.Like) }, total = keys.size, seeLikes = true)

        val arash = Me(
            id = "aaaaaaaaaaaaa",
            profile = OwnProfile(
                id = "aaaaaaaaaaaaa", name = "آرش", age = 29, job = "طراح صنعتی", city = City(112931, "تهران"),
                photos = listOf(OwnPhoto("9100", 0, PhotoStatus.Approved, w = 960, h = 1280, url = "https://media.example.com/p/9100/1/640.webp")),
                completeness = 70,
            ),
        )
    }
}
