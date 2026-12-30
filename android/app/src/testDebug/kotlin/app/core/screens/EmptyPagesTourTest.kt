package app.core.screens

import android.app.ActivityManager
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.BuildConfig
import app.core.CoreApp
import app.core.R
import app.core.brand.AppBrand
import app.core.feature.referral.InviteScreen
import app.core.feature.referral.InviteState
import app.core.feature.safety.BlockedScreen
import app.core.feature.safety.BlockedState
import app.core.feature.safety.MyReportsScreen
import app.core.feature.safety.MyReportsState
import app.core.feature.safety.StandingScreen
import app.core.feature.safety.StandingState
import app.core.feature.support.SupportListActions
import app.core.feature.support.SupportListState
import app.core.feature.support.SupportScreen
import app.core.i18n.LocalAppName
import app.core.model.Id
import app.core.model.ReferralInfo
import app.core.ui.components.AppBarTitle
import app.core.ui.components.EmptyState
import app.core.ui.components.PagePhotoBox
import app.core.ui.components.PushedAppBar
import app.core.ui.components.TabTitle
import app.core.ui.components.listBottomPadding
import app.core.ui.components.tabTopInsets
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Templates
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.util.Locale

/**
 * The pages with nothing to show, each over its photograph and with its own
 * words, and the two that could not be read: in both templates, with large
 * text and on a small phone. On every one the words leave the face free, and
 * the button is on the page.
 *
 * With `SCREENS_DIR` set they are written there as PNGs
 * (`<store>-<language>-<theme>-x<nn>-empty-<name>.png`); without it nothing is.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class EmptyPagesTourTest {

    @get:Rule(order = 0) val fontScale = TourFontScale()
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()
    private val outDir: File? = System.getenv("SCREENS_DIR")?.takeIf { it.isNotBlank() }?.let(::File)
    private var shot = 0

    @Test @Config(qualifiers = "+fa") fun emptyPagesPersian() = pages()
    @Test @Config(qualifiers = "+fa-night") fun emptyPagesPersianDark() = pages()
    @Test @Config(qualifiers = "+fa", fontScale = 1.5f) fun emptyPagesPersianLargeText() = pages()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun emptyPagesPersianSmallPhone() = pages()

    /** One page: its [title] and [action] as they are read, and how it is drawn. */
    private class Page(val name: String, val title: String, val action: String?, val photographed: Boolean = true, val draw: @Composable () -> Unit)

    private fun pages() {
        // A phone that blurs glass: Robolectric reports no RAM, which the theme reads as a phone too small for it.
        shadowOf(app.getSystemService(ActivityManager::class.java)).setMemoryInfo(ActivityManager.MemoryInfo().apply { totalMem = 8L shl 30 })
        var shown by mutableStateOf<Page?>(null)
        compose.setContent {
            AppTheme(template = TourPhotos.template ?: Templates.of(if (isSystemInDarkTheme()) Templates.NEON else Templates.WHITE)) {
                CompositionLocalProvider(LocalAppName provides AppBrand.appName) {
                    shown?.let { page -> key(page.name) { page.draw() } }
                }
            }
        }
        for (page in everyPage()) {
            shown = page
            compose.waitForIdle()
            val height = compose.onAllNodes(isRoot())[0].fetchSemanticsNode().size.height
            if (page.photographed) {
                val words = compose.onNode(hasText(page.title)).fetchSemanticsNode().boundsInRoot
                assertTrue("${page.name}: the words cover the photograph", words.top >= height * FACE_ENDS)
            }
            if (page.action != null) {
                val button = compose.onNode(hasText(page.action) and hasClickAction()).fetchSemanticsNode().boundsInRoot
                assertTrue("${page.name}: its button is off the page", button.bottom <= height)
            }
            capture(page.name)
        }
    }

    private fun everyPage(): List<Page> {
        val nothing = {}
        val support = object : SupportListActions {
            override fun back() = Unit
            override fun open(ticketId: Id) = Unit
            override fun newRequest() = Unit
            override fun retry() = Unit
            override fun loadMore() = Unit
        }
        val again = str(R.string.action_try_again)
        return listOf(
            Page("support", str(R.string.support_empty_title), str(R.string.support_new)) { SupportScreen(SupportListState(loaded = true), emptyList(), support) },
            Page("reports", str(R.string.my_reports_empty_title), null) { MyReportsScreen(MyReportsState(loaded = true), emptyList(), nothing, nothing) },
            Page("blocked", str(R.string.blocked_empty_title), null) { BlockedScreen(BlockedState(loaded = true), nothing, nothing, {}) },
            Page("standing", str(R.string.standing_good_title), null) { StandingScreen(StandingState(loaded = true), nothing, nothing, { _, _ -> }) },
            Page("invite", str(R.string.invite_closed), null) {
                InviteScreen(InviteState(loading = false, info = ReferralInfo(enabled = false)), nothing, nothing, nothing, {}, {})
            },
        ) + listOfNotNull(
            tab("likes", R.drawable.empty_likes, tab = "tab_likes", title = "likes_empty_title", action = "likes_empty_action"),
            tab("chats", R.drawable.empty_chats, tab = "tab_chats", title = "chats_empty_title", action = "chat_list_browse"),
            tab("deck", R.drawable.empty_deck, tab = null, title = "deck_exhausted_title", action = "action_try_again"),
            tab("explore", R.drawable.empty_explore, tab = null, title = "explore_empty", action = "action_try_again"),
            pushed("views", R.drawable.empty_views, bar = "likes_views", title = "likes_views_empty", action = "likes_empty_action"),
            pushed("plans", R.drawable.empty_plans, bar = "social_title", title = "social_plans_empty", body = "social_plans_empty_body"),
            pushed("social", R.drawable.empty_social, bar = "social_title", title = "social_empty", body = "social_empty_body"),
        ) + listOf(
            Page("offline", str(R.string.state_offline_title), again, photographed = false) { SupportScreen(SupportListState(failed = true, offline = true), emptyList(), support) },
            Page("failed", str(R.string.state_failed_title), again, photographed = false) { SupportScreen(SupportListState(failed = true), emptyList(), support) },
        )
    }

    /** A page of a tab, its photograph under the tab's own title; null when the app has none of these words any more. */
    private fun tab(name: String, @DrawableRes photo: Int, tab: String?, title: String, action: String): Page? {
        val words = word(title) ?: return null
        val way = word(action) ?: return null
        return Page(name, words, way) {
            PagePhotoBox(Modifier.fillMaxSize()) {
                Column(Modifier.fillMaxSize().tabTopInsets()) {
                    tab?.let(::word)?.let { TabTitle(it, Modifier.padding(horizontal = Space.gutter)) }
                    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = listBottomPadding), contentAlignment = Alignment.Center) {
                        EmptyState(words, action = way, onAction = {}, photo = photo)
                    }
                }
            }
        }
    }

    /** A page opened over the tabs, with its bar on the photograph; null when the app has none of these words any more. */
    private fun pushed(name: String, @DrawableRes photo: Int, bar: String, title: String, body: String? = null, action: String? = null): Page? {
        val words = word(title) ?: return null
        val way = action?.let(::word)
        return Page(name, words, way) {
            PagePhotoBox(Modifier.fillMaxSize()) {
                Column(Modifier.fillMaxSize()) {
                    PushedAppBar(onBack = {}, clear = true) { AppBarTitle(word(bar).orEmpty()) }
                    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
                        EmptyState(words, body = body?.let(::word), action = way, onAction = way?.let { {} }, photo = photo)
                    }
                }
            }
        }
    }

    private fun str(@StringRes id: Int): String = app.resources.getString(id).replace("{appName}", AppBrand.appName)

    /** A text of another part of the app, by its name: that part may rename or drop it. */
    private fun word(name: String): String? = app.resources.getIdentifier(name, "string", app.packageName).takeIf { it != 0 }?.let(::str)

    private fun capture(name: String) {
        val dir = outDir ?: return
        val bitmap = compose.onAllNodes(isRoot())[0].captureToImage().asAndroidBitmap()
        dir.mkdirs()
        val screen = app.resources.configuration
        val theme = (TourPhotos.template?.id ?: if (screen.isNightModeActive) "dark" else "light") +
            (if (screen.fontScale > 1f) String.format(Locale.ROOT, "-text%.1f", screen.fontScale) else "") +
            (if (screen.screenWidthDp < 360) "-small" else "")
        val file = File(dir, String.format(Locale.ROOT, "%s-%s-%s-x%02d-empty-%s.png", BuildConfig.STORE, screen.locales[0].language, theme, ++shot, name))
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private companion object {
        /** No higher than this share of the page may its words begin: the face is over it. */
        const val FACE_ENDS = 0.3f
    }
}
