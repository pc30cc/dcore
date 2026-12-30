package app.core.feature.announce

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.feature.card.ScreenTestData
import app.core.feature.chat.ChatTestData
import app.core.feature.chat.ConversationsActions
import app.core.feature.chat.ConversationsScreen
import app.core.feature.chat.ConversationsUiState
import app.core.feature.home.HomeActions
import app.core.feature.home.HomeScreen
import app.core.feature.likes.LikesActions
import app.core.feature.likes.LikesScreen
import app.core.feature.likes.LikesStatus
import app.core.feature.likes.LikesUiState
import app.core.feature.profile.OwnProfileUi
import app.core.media.LocalRemoteImages
import app.core.model.Announcement
import app.core.model.AnnouncementKind
import app.core.model.LikeItem
import app.core.model.LikeKind
import app.core.model.Me
import app.core.model.OwnProfile
import app.core.realtime.RealtimeHealth
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.lang.reflect.Proxy
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * A banner at the head of Home, of the likes and of the chats, with people
 * on the page or with nobody yet: it stands over the page's own content, it
 * is counted as seen once it is there, closed it leaves no gap, and one that
 * comes while the page is read makes its room.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "w411dp-h891dp")
class PageBannerTest {

    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()
    private var banner by mutableStateOf<PageBanner?>(null)

    private val news = PageBanner(
        item = Announcement(id = 7, kind = AnnouncementKind.Banner, title = "Yalda is here", body = "Tonight every message is free."),
        onOpen = { calls += "open" },
        onClose = {
            calls += "close"
            banner = null
        },
        onShown = { calls += "seen" },
    )

    private fun show(content: @androidx.compose.runtime.Composable () -> Unit) {
        compose.setContent {
            AppTheme(template = Templates.White) { CompositionLocalProvider(LocalRemoteImages provides false, content = content) }
        }
        compose.waitForIdle()
    }

    private fun top(matcher: SemanticsMatcher) = compose.onNode(matcher).fetchSemanticsNode().boundsInRoot.top

    private fun bottom(matcher: SemanticsMatcher) = compose.onNode(matcher).fetchSemanticsNode().boundsInRoot.bottom

    /** The banner comes over [under], is counted, and closed it gives its room back. */
    private fun comesAndGoes(under: SemanticsMatcher) {
        compose.onAllNodes(hasTestTag(BANNER_TAG)).assertCountEquals(0)
        val before = top(under)
        banner = news
        compose.waitForIdle()
        compose.onNodeWithTag(BANNER_TAG).assertIsDisplayed()
        assertTrue("over what the page shows", bottom(hasTestTag(BANNER_TAG)) <= top(under))
        assertEquals(listOf("seen"), calls)
        compose.onNodeWithTag(BANNER_TAG).performSemanticsAction(SemanticsActions.OnClick)
        compose.onNodeWithTag(CLOSE_TAG).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
        compose.onAllNodes(hasTestTag(BANNER_TAG)).assertCountEquals(0)
        assertEquals(listOf("seen", "open", "close"), calls)
        assertEquals("no gap is left", before, top(under), 0.5f)
    }

    @Test
    fun onHomeItStandsUnderHello() {
        val me = Me(id = "aaaaaaaaaaaaa", profile = OwnProfile(id = "aaaaaaaaaaaaa", name = "Arash", age = 25, completeness = 70))
        show {
            HomeScreen(
                own = OwnProfileUi(loading = false, me = me), entitlements = null, planNames = emptyMap(),
                actions = HomeActions(onEdit = {}, onPreview = {}, onPlan = {}, onMessages = {}, onBoost = {}, onSuperlikes = {}),
                banner = banner,
            )
        }
        // Its first part under it, and hello over both.
        comesAndGoes(hasContentDescription("70% complete"))
        banner = news
        compose.waitForIdle()
        assertTrue(bottom(hasText("Hello", substring = true)) <= top(hasTestTag(BANNER_TAG)))
    }

    private fun likes(vararg items: LikeItem) = LikesUiState(status = LikesStatus.Ready, items = items.toList(), total = items.size, seeLikes = true)

    @Test
    fun overTheLikesItScrollsWithThemAndStandsAsideWhileTheyAreNarrowed() {
        val state = likes(LikeItem(liker = ScreenTestData.negar, kind = LikeKind.Like), LikeItem(liker = ScreenTestData.elif, kind = LikeKind.Superlike))
        show { LikesScreen(state, ScreenTestData.catalog, 300, silent<LikesActions>(), banner = banner) }
        comesAndGoes(hasText("Like any of them", substring = true))
        banner = news
        compose.waitForIdle()
        compose.onNode(hasText("Super likes", substring = true) and hasClickAction()).performClick()
        compose.waitForIdle()
        compose.onAllNodes(hasTestTag(BANNER_TAG)).assertCountEquals(0)
    }

    @Test
    fun withNobodyInTheLikesItIsThereToo() {
        banner = news
        show { LikesScreen(likes(), ScreenTestData.catalog, 300, silent<LikesActions>(), banner = banner) }
        compose.onNodeWithTag(BANNER_TAG).assertIsDisplayed()
        assertEquals(listOf("seen"), calls)
    }

    @Test
    fun overTheChatsItStandsUnderTheSearch() {
        val talk = ChatTestData.conversation(id = "2002", peer = ChatTestData.peer(), lastMessage = ChatTestData.wire(5001, ChatTestData.NEGAR, "Are you free on Friday?", at = ChatTestData.minutesAgo(3)))
        val state = ConversationsUiState(me = ChatTestData.ME, conversations = listOf(talk), loading = false, connection = RealtimeHealth.CONNECTED)
        show { ConversationsScreen(state, silent<ConversationsActions>(), today = LocalDate.now(ChatTestData.zone), banner = banner) }
        comesAndGoes(hasContentDescription("Are you free on Friday?", substring = true) or hasText("Are you free on Friday?", substring = true))
    }

    @Test
    fun withoutAnyChatItIsOverThePage() {
        banner = news
        show { ConversationsScreen(ConversationsUiState(loading = false, me = ChatTestData.ME), silent<ConversationsActions>(), today = LocalDate.now(ChatTestData.zone), banner = banner) }
        compose.onNodeWithTag(BANNER_TAG).assertIsDisplayed()
        assertTrue(bottom(hasTestTag(BANNER_TAG)) <= top(hasText("No conversations yet")))
    }

    private inline fun <reified T : Any> silent(): T = Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { self, method, args ->
        when (method.name) {
            "hashCode" -> 1
            "equals" -> self === args[0]
            "toString" -> "nothing"
            else -> if (method.returnType == Boolean::class.javaPrimitiveType) false else null
        }
    } as T
}
