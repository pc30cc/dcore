package app.core.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.announce.PageBanner
import app.core.feature.chat.ConversationsActions
import app.core.feature.chat.ConversationsScreen
import app.core.feature.chat.ConversationsUiState
import app.core.feature.home.HomeActions
import app.core.feature.home.HomeScreen
import app.core.feature.likes.LikesActions
import app.core.feature.likes.LikesScreen
import app.core.feature.likes.LikesStatus
import app.core.feature.likes.LikesUiState
import app.core.feature.main.MainTab
import app.core.feature.profile.OwnProfileUi
import app.core.model.Announcement
import app.core.model.AnnouncementKind
import app.core.model.AnnouncementLink
import app.core.model.Conversation
import app.core.model.ConversationPeer
import app.core.model.ConversationSource
import app.core.model.ConversationState
import app.core.model.Entitlements
import app.core.model.LikeKind
import app.core.model.Message
import app.core.model.MessageKind
import app.core.model.Quota
import app.core.model.Quotas
import app.core.model.Wallet
import app.core.realtime.RealtimeHealth
import app.core.screens.PersianTourTest.Companion.arash
import app.core.screens.PersianTourTest.Companion.faces
import app.core.screens.PersianTourTest.Companion.people
import app.core.screens.PersianTourTest.Companion.person
import app.core.ui.components.AppTabBar
import app.core.ui.components.PagePhotoBox
import app.core.ui.components.TabItem
import app.core.ui.components.glassSource
import app.core.ui.components.rememberGlassBackdrop
import app.core.ui.theme.AppTheme
import java.lang.reflect.Proxy
import java.time.Duration
import java.time.Instant
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The panel's banner at the head of each page that has one, with people on it and with nobody yet. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class BannerTourTest : PictureTour() {

    override val part get() = "n"

    @Test @Config(qualifiers = "+fa") fun pagesPersianLight() = pages()
    @Test @Config(qualifiers = "+fa-night") fun pagesPersianDark() = pages()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun pagesPersianSmallPhoneLargeText() = pages()

    private enum class Page(val tab: MainTab) { Home(MainTab.HOME), Likes(MainTab.LIKES), NoLikes(MainTab.LIKES), Chats(MainTab.CHATS), NoChats(MainTab.CHATS) }

    private var page by mutableStateOf(Page.Home)

    private val yalda = PageBanner(
        item = Announcement(
            id = 7, kind = AnnouncementKind.Banner, title = "شب یلدا، سوپرلایک دو برابر", body = "تا فردا صبح با هر بسته، همون‌قدر هم هدیه می‌گیری.",
            action = "بسته‌ها رو ببین", link = AnnouncementLink("plans"),
        ),
        onOpen = {},
        onClose = {},
    )

    private fun pages() {
        show(faces) {
            val glass = rememberGlassBackdrop()
            Box(Modifier.fillMaxSize()) {
                PagePhotoBox(Modifier.fillMaxSize().glassSource(glass).background(AppTheme.template.colors.bg)) { Shown(page) }
                AppTabBar(MainTab.entries.map { TabItem(app.getString(it.label), it.icon, it.selectedIcon) }, page.tab.ordinal, {}, Modifier.align(Alignment.BottomCenter), backdrop = glass)
            }
        }
        for (next in Page.entries) {
            page = next
            compose.waitForIdle()
            compose.mainClock.advanceTimeBy(6_000)
            compose.waitForIdle()
            write("banner-${next.name.lowercase()}")
        }
    }

    @Composable
    private fun Shown(page: Page) = when (page) {
        Page.Home -> HomeScreen(
            own = OwnProfileUi(loading = false, me = arash),
            entitlements = Entitlements(quotas = Quotas(superlikes = Quota(limit = 1, used = 0), dm = Quota(limit = 3, used = 1)), wallet = Wallet(boost = 1)),
            planNames = mapOf("plus" to "پلاس"),
            actions = HomeActions(onEdit = {}, onPreview = {}, onPlan = {}, onMessages = {}, onBoost = {}, onSuperlikes = {}),
            likes = people("sara", "mahsa", "kiana").copy(total = 12),
            newLikes = 3,
            views = people("hasti", "tarane").copy(total = 8),
            banner = yalda,
        )
        Page.Likes -> Likes(people("sara", "mahsa", "kiana", "negar", "shida", "parya").let { it.copy(items = it.items.mapIndexed { i, item -> if (i == 1) item.copy(kind = LikeKind.Superlike) else item }) })
        Page.NoLikes -> Likes(LikesUiState(status = LikesStatus.Ready))
        Page.Chats -> Chats(ConversationsUiState(me = arash.id, conversations = listOf("negar", "elnaz", "sara", "hasti", "yasaman").mapIndexed(::talk), loading = false, connection = RealtimeHealth.CONNECTED))
        Page.NoChats -> Chats(ConversationsUiState(me = arash.id, loading = false, connection = RealtimeHealth.CONNECTED))
    }

    @Composable
    private fun Likes(state: LikesUiState) = LikesScreen(state, ProfilePageTourTest.catalog, 300, silent<LikesActions>(), Modifier.padding(top = STATUS), banner = yalda)

    @Composable
    private fun Chats(state: ConversationsUiState) = ConversationsScreen(state, silent<ConversationsActions>(), Modifier.padding(top = STATUS), catalog = ProfilePageTourTest.catalog, banner = yalda, room = STATUS)

    private fun talk(i: Int, key: String): Conversation {
        val who = person(key)
        val id = (1_287_390_234_923_500_000 + i).toString()
        val at = Instant.now().minus(Duration.ofMinutes(4L + i * i * 47))
        val said = listOf("راستی اون کافه‌ای که گفتی کجاست؟", "فردا عصر می‌بینمت", "باشه، پس ساعت ۷ جلوی سینما", "خوابم نمی‌بره 😅", "عکسای سفرت رو دیدم، عالی بودن")[i]
        return Conversation(
            id = id, peer = ConversationPeer(who.id, who.name, who.photos.first(), online = i == 0, activeRecently = true), state = ConversationState.Active, source = ConversationSource.Like,
            createdAt = at.minus(Duration.ofDays(2)), lastMessage = Message((100 + i).toString(), id, who.id, kind = MessageKind.Text, body = said, at = at), unread = if (i == 0) 2 else 0,
        )
    }

    private inline fun <reified T : Any> silent(): T = Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { self, method, args ->
        when (method.name) {
            "hashCode" -> 1
            "equals" -> self === args[0]
            "toString" -> "nothing"
            else -> if (method.returnType == Boolean::class.javaPrimitiveType) false else null
        }
    } as T

    private companion object {
        val STATUS = 32.dp
    }
}
