package app.core.ui.gallery

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.LayoutDirection
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.BuildConfig
import app.core.billing.CatalogueJoin
import app.core.billing.FakeStoreApi
import app.core.billing.PurchaseStep
import app.core.feature.card.ScreenTestData
import app.core.feature.chat.ChatActions
import app.core.feature.chat.ChatScreen
import app.core.feature.chat.ChatTestData
import app.core.feature.chat.ChatTestData.ELIF
import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.NEGAR
import app.core.feature.chat.ChatTestData.conversation
import app.core.feature.chat.ChatTestData.minutesAgo
import app.core.feature.chat.ChatTestData.peer
import app.core.feature.chat.ChatTestData.row
import app.core.feature.chat.ChatTestData.wire
import app.core.feature.chat.ChatUiState
import app.core.feature.chat.ConversationsActions
import app.core.feature.chat.ConversationsScreen
import app.core.feature.chat.ConversationsUiState
import app.core.feature.chat.buildTranscript
import app.core.feature.deck.DeckActions
import app.core.feature.deck.DeckScreen
import app.core.feature.deck.DeckUiState
import app.core.feature.likes.LikesActions
import app.core.feature.likes.LikesScreen
import app.core.feature.likes.LikesStatus
import app.core.feature.likes.LikesUiState
import app.core.feature.match.LocalMatchMessages
import app.core.feature.match.MatchMessages
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallLinks
import app.core.feature.paywall.PaywallScreen
import app.core.feature.paywall.StoreActions
import app.core.feature.paywall.StoreLoad
import app.core.feature.paywall.StoreUiState
import app.core.feature.home.HomeActions
import app.core.feature.home.HomeScreen
import app.core.feature.profile.OwnProfileUi
import app.core.i18n.AppLanguage
import app.core.media.LocalRemoteImages
import app.core.model.City
import app.core.model.Entitlements
import app.core.model.ItemKind
import app.core.model.LikeItem
import app.core.model.LikeKind
import app.core.model.LikedItem
import app.core.model.Me
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.PhotoStatus
import app.core.model.Wallet
import app.core.realtime.RealtimeHealth
import app.core.store.ProductType
import app.core.store.Store
import app.core.sync.DeckState
import app.core.sync.DeckStatus
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.lang.reflect.Proxy
import java.time.LocalDate
import java.util.Locale
import kotlin.math.abs

/**
 * The main screens as pictures: Discover, Likes, Chats, a thread, the
 * profile tab and the paywall, in Persian (right to left), English and
 * Turkish, in the dark (`neon`) and the light (`white`) template, from fixed
 * sample states (photos off, times relative to a fixed noon).
 *
 * With `SCREENS_DIR` set, each picture is written there as
 * `<store>-<language>-<template>-<screen>.png`; without it nothing is drawn
 * to a file and nothing compared. With `GOLDENS_DIR` set too, each picture
 * is compared with the one of the same name there: the test fails when more
 * than [MAX_CHANGED_SHARE] of the pixels moved by more than
 * [CHANNEL_TOLERANCE] on a channel, or the size changed, or a golden is
 * missing, and writes `<name>-diff.png` (changed pixels red) beside the new
 * picture. `GOLDENS_RECORD=1` writes the pictures as the goldens instead.
 * The pictures are machine-specific (fonts, rendering) and never committed.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class ScreenGoldensTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val shotsDir: File? = System.getenv("SCREENS_DIR")?.takeIf { it.isNotBlank() }?.let(::File)
    private val goldensDir: File? = System.getenv("GOLDENS_DIR")?.takeIf { it.isNotBlank() }?.let(::File)
    private val record = System.getenv("GOLDENS_RECORD") == "1"

    @Test @Config(qualifiers = "+fa-ldrtl") fun persian() = screens(AppLanguage.FA)
    @Test @Config(qualifiers = "+en") fun english() = screens(AppLanguage.EN)
    @Test @Config(qualifiers = "+tr") fun turkish() = screens(AppLanguage.TR)

    /** What is drawn now; one composition per test, so the screens take turns in it. */
    private var shown by mutableStateOf<(@Composable () -> Unit)?>(null)
    private var template by mutableStateOf<AppTemplate>(Templates.White)

    private fun screens(language: AppLanguage) {
        val rtl = language == AppLanguage.FA
        compose.setContent {
            CompositionLocalProvider(LocalLayoutDirection provides if (rtl) LayoutDirection.Rtl else LayoutDirection.Ltr) {
                AppTheme(template = template) {
                    CompositionLocalProvider(
                        LocalRemoteImages provides false,
                        LocalMatchMessages provides MatchMessages { _, _ -> },
                    ) {
                        // The activity's own host: the screens draw over the template's surface.
                        Surface(Modifier.fillMaxSize()) { shown?.invoke() }
                    }
                }
            }
        }
        val problems = mutableListOf<String>()
        for (t in listOf(Templates.Neon, Templates.White)) {
            for ((name, screen) in SCREENS) {
                // Off the screen first, so nothing (a scroll, a sheet) carries over from the last one.
                shown = null
                compose.waitForIdle()
                template = t
                shown = screen
                compose.waitForIdle()
                capture(String.format(Locale.ROOT, "%s-%s-%s-%s", BuildConfig.STORE, language.tag, t.id, name), problems)
            }
        }
        assertTrue(problems.joinToString("\n"), problems.isEmpty())
    }

    private fun capture(name: String, problems: MutableList<String>) {
        val shots = shotsDir ?: return
        shots.mkdirs()
        val picture = compose.onAllNodes(isRoot())[0].captureToImage().asAndroidBitmap()
        File(shots, "$name.png").outputStream().use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }
        val goldens = goldensDir ?: return
        val golden = File(goldens, "$name.png")
        if (record) {
            goldens.mkdirs()
            golden.outputStream().use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }
            return
        }
        if (!golden.isFile) {
            problems += "$name: no golden (record them with GOLDENS_RECORD=1)"
            return
        }
        val expected = BitmapFactory.decodeFile(golden.path)
        if (expected == null || expected.width != picture.width || expected.height != picture.height) {
            problems += "$name: the size changed (${expected?.width}x${expected?.height} -> ${picture.width}x${picture.height})"
            return
        }
        val w = picture.width
        val h = picture.height
        val before = IntArray(w * h).also { expected.getPixels(it, 0, w, 0, 0, w, h) }
        val after = IntArray(w * h).also { picture.getPixels(it, 0, w, 0, 0, w, h) }
        val marks = IntArray(w * h)
        var changed = 0
        for (i in before.indices) {
            if (moved(before[i], after[i])) {
                changed++
                marks[i] = DIFF_RED
            } else {
                marks[i] = (after[i] and 0x00FFFFFF) or 0x30000000
            }
        }
        if (changed > before.size * MAX_CHANGED_SHARE) {
            val share = String.format(Locale.ROOT, "%.2f", changed * 100.0 / before.size)
            problems += "$name: $changed pixels changed ($share%)"
            val diff = Bitmap.createBitmap(marks, w, h, Bitmap.Config.ARGB_8888)
            File(shots, "$name-diff.png").outputStream().use { diff.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }

    private fun moved(a: Int, b: Int): Boolean {
        if (a == b) return false
        for (shift in intArrayOf(0, 8, 16, 24)) {
            if (abs((a ushr shift and 0xFF) - (b ushr shift and 0xFF)) > CHANNEL_TOLERANCE) return true
        }
        return false
    }

    private companion object {
        /** Antialiasing noise between two runs on one machine stays under this, per channel. */
        const val CHANNEL_TOLERANCE = 8

        /**
         * 0.01 % of the picture (about 150 pixels on this size): two runs on
         * one machine draw the same pixels, and one changed short word is
         * several hundred.
         */
        const val MAX_CHANGED_SHARE = 0.0001

        const val DIFF_RED = 0xFFFF0000.toInt()

        /** Actions that do nothing: the pictures are not tapped. */
        inline fun <reified T : Any> idle(): T = Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { proxy, method, args ->
            when {
                method.name == "hashCode" && method.parameterCount == 0 -> System.identityHashCode(proxy)
                method.name == "equals" && method.parameterCount == 1 -> proxy === args?.get(0)
                method.name == "toString" && method.parameterCount == 0 -> "idle ${T::class.java.simpleName}"
                method.returnType == Boolean::class.javaPrimitiveType -> false
                method.returnType == Int::class.javaPrimitiveType -> 0
                method.returnType == Long::class.javaPrimitiveType -> 0L
                else -> null
            }
        } as T

        // Made once each: a new object on every recomposition would restart what is keyed on it.
        val deckActions = idle<DeckActions>()
        val likesActions = idle<LikesActions>()
        val chatsActions = idle<ConversationsActions>()
        val threadActions = idle<ChatActions>()
        val storeActions = idle<StoreActions>()
        val profileActions = HomeActions(onEdit = {}, onPreview = {}, onPlan = {}, onMessages = {}, onBoost = {}, onSuperlikes = {})

        val deck = DeckUiState(deck = DeckState(cards = listOf(ScreenTestData.negar, ScreenTestData.elif), status = DeckStatus.Ready))

        val likes = LikesUiState(
            status = LikesStatus.Ready,
            items = listOf(
                LikeItem(liker = ScreenTestData.elif, kind = LikeKind.Superlike, item = LikedItem(ItemKind.Photo, "9011"), comment = "Your map collection is great!"),
                LikeItem(blurhash = "LGF5]+Yk^6#M@-5c,1J5@[or[Q6.", kind = LikeKind.Like),
                LikeItem(blurhash = "L6PZfSi_.AyE_3t7t7R**0o#DgR4", kind = LikeKind.Like),
            ),
            total = 3,
            seeLikes = false,
        )

        val chats = ConversationsUiState(
            me = ME,
            newMatches = listOf(conversation(id = "2001", peer = peer(id = ELIF, name = "Elif", online = true))),
            conversations = listOf(
                conversation(id = "2002", peer = peer(), lastMessage = wire(5001, NEGAR, "Are you free on Friday?", at = minutesAgo(3)), unread = 3),
                conversation(
                    id = "2003",
                    peer = peer(id = "dsara77mq2kx9", name = "Sara", verified = false),
                    lastMessage = wire(5002, ME, "See you there", at = minutesAgo(60 * 24)),
                    muted = true,
                ),
            ),
            loading = false,
            connection = RealtimeHealth.CONNECTED,
        )

        val thread: ChatUiState = conversation(peerReadId = "3", peerDeliveredId = "3").let { c ->
            val rows = listOf(
                row(4, mine = false, body = "Sunday then? The trail by the river.", at = minutesAgo(2)),
                row(3, mine = true, body = "I'd love that", at = minutesAgo(4)),
                row(2, mine = false, body = "Good morning", at = minutesAgo(6)),
                row(1, mine = true, body = "Hi Negar", at = minutesAgo(60 * 24)),
            )
            ChatUiState(
                me = ME,
                conversation = c,
                items = buildTranscript(rows, emptyList(), c, true, true, ME, ChatTestData.zone),
                loading = false,
                moreOlder = false,
                connection = RealtimeHealth.CONNECTED,
            )
        }

        val me = Me(
            id = "aaaaaaaaaaaaa",
            profile = OwnProfile(
                id = "aaaaaaaaaaaaa",
                name = "Arash",
                age = 25,
                job = "Industrial designer",
                city = City(112931, "Tehran"),
                photos = listOf(OwnPhoto("8101", 0, PhotoStatus.Approved, w = 640, h = 800, blurhash = "LKN]Rv%2Tw=w]~RBVZRi};RPxuwH", url = "https://media.example.com/p/8101/1/640.webp")),
                completeness = 70,
            ),
        )

        val store: Store = Store.fromId(BuildConfig.STORE)

        val paywall: StoreUiState by lazy {
            val all = FakeStoreApi.storeProducts(store)
            val catalogue = CatalogueJoin.join(
                store,
                FakeStoreApi.catalogueOf(store),
                all.filter { it.type == ProductType.SUBSCRIPTION },
                all.filter { it.type == ProductType.ONE_TIME },
            )
            StoreUiState(load = StoreLoad.Ready(catalogue), plan = "plus", selected = catalogue.defaultOption("plus")?.key, step = PurchaseStep.Idle, entitlements = Entitlements())
        }

        val SCREENS: List<Pair<String, @Composable () -> Unit>> = listOf(
            "discover" to { DeckScreen(deck, ScreenTestData.catalog, 300, deckActions) },
            "likes" to { LikesScreen(likes, ScreenTestData.catalog, 300, likesActions) },
            "chats" to {
                ConversationsScreen(chats, chatsActions, now = ChatTestData.noonToday, today = LocalDate.now(ChatTestData.zone))
            },
            "thread" to { ChatScreen(thread, threadActions, messageMax = 2_000, catalog = ScreenTestData.catalog) },
            "profile" to {
                HomeScreen(
                    own = OwnProfileUi(loading = false, me = me),
                    entitlements = Entitlements(wallet = Wallet(superlike = 1)),
                    planNames = mapOf("plus" to "Plus", "premium" to "Premium"),
                    actions = profileActions,
                    likes = likes,
                    views = likes.copy(items = likes.items.take(2), total = 8),
                )
            },
            "paywall" to {
                PaywallScreen(
                    paywall,
                    PaywallEntry.GENERAL,
                    store,
                    mapOf("plus" to "Plus", "premium" to "Premium"),
                    PaywallLinks("https://example.com/terms", "https://example.com/privacy"),
                    storeActions,
                )
            },
        )
    }
}
