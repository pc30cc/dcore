package app.core.screens

import android.app.ActivityManager
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.BuildConfig
import app.core.CoreApp
import app.core.R
import app.core.brand.AppBrand
import app.core.feature.auth.AppealState
import app.core.feature.auth.RestrictedPage
import app.core.feature.auth.ReviewPage
import app.core.feature.onboarding.StepError
import app.core.feature.referral.InviteScreen
import app.core.feature.referral.InviteState
import app.core.feature.safety.BlockedScreen
import app.core.feature.safety.BlockedState
import app.core.feature.safety.MyReportsScreen
import app.core.feature.safety.MyReportsState
import app.core.feature.safety.StandingScreen
import app.core.feature.safety.StandingState
import app.core.feature.settings.PersonCard
import app.core.feature.social.LoadStatus
import app.core.feature.social.PeopleState
import app.core.feature.social.PlansUiState
import app.core.feature.social.SocialList
import app.core.feature.social.SocialModel
import app.core.feature.social.SocialPlansModel
import app.core.feature.social.SocialScreen
import app.core.feature.social.SocialStart
import app.core.feature.social.SocialUiState
import app.core.feature.support.HelpScreen
import app.core.feature.support.HelpState
import app.core.feature.support.SupportListActions
import app.core.feature.support.SupportListState
import app.core.feature.support.SupportScreen
import app.core.feature.support.SupportThreadActions
import app.core.feature.support.SupportThreadScreen
import app.core.feature.support.SupportThreadState
import app.core.i18n.LocalAppName
import app.core.i18n.brandString
import app.core.media.LocalRemoteImages
import app.core.model.Catalog
import app.core.model.Id
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.PhotoStatus
import app.core.model.ReferralInfo
import app.core.model.SocialProfile
import app.core.net.SampleSocial
import app.core.ui.components.AppBarTitle
import app.core.ui.components.EmptyState
import app.core.ui.components.PagePhotoBox
import app.core.ui.components.PushedAppBar
import app.core.ui.components.SegmentedControl
import app.core.ui.components.TabTitle
import app.core.ui.components.listBottomPadding
import app.core.ui.components.overPagePhoto
import app.core.ui.components.tabTopInsets
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Space
import app.core.ui.theme.Templates
import java.io.File
import java.util.Locale
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The pages with nothing to show, each over its photograph and with its own
 * words, and the two that could not be read; the same pages before their
 * first answer; and the person at the top of settings in each of their
 * states. In both templates, with large text and on a small phone. On every
 * empty page the words leave the face free and the button is on the page;
 * on one that waits for its list the way back is all there is to press.
 *
 * With `SCREENS_DIR` set they are written there as PNGs
 * (`<store>-<language>-<theme>-x<nn>-<name>.png`); without it nothing is.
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

    /** What a page stands on: a photograph under its words, a drawing or nothing, or the shapes of what is on its way. */
    private enum class Kind { Photograph, Plain, Waiting }

    /** One page: its [title] and [action] as they are read, and how it is drawn. */
    private class Page(val name: String, val title: String, val action: String?, val kind: Kind = Kind.Photograph, val draw: @Composable () -> Unit)

    private fun pages() {
        // A phone that blurs glass: Robolectric reports no RAM, which the theme reads as a phone too small for it.
        shadowOf(app.getSystemService(ActivityManager::class.java)).setMemoryInfo(ActivityManager.MemoryInfo().apply { totalMem = 8L shl 30 })
        TourPhotos.photoAliases = mapOf(OWN_PHOTO to "people/p-arash.jpg")
        TourPhotos.install(app)
        var shown by mutableStateOf<Page?>(null)
        compose.setContent {
            AppTheme(template = TourPhotos.template ?: Templates.of(if (isSystemInDarkTheme()) Templates.NEON else Templates.WHITE)) {
                CompositionLocalProvider(LocalAppName provides AppBrand.appName, LocalRemoteImages provides TourPhotos.enabled) {
                    shown?.let { page -> key(page.name) { page.draw() } }
                }
            }
        }
        for (page in emptyPages() + waitingPages() + people()) {
            shown = page
            compose.waitForIdle()
            val height = compose.onAllNodes(isRoot())[0].fetchSemanticsNode().size.height
            val words = compose.onNode(hasText(page.title)).fetchSemanticsNode().boundsInRoot
            when (page.kind) {
                Kind.Photograph -> assertTrue("${page.name}: the words cover the photograph", words.top >= height * FACE_ENDS)
                Kind.Waiting -> compose.onNode(hasClickAction()).assert(hasContentDescription(str(R.string.action_back)))
                Kind.Plain -> Unit
            }
            if (page.action != null) {
                val button = compose.onNode(hasText(page.action) and hasClickAction()).fetchSemanticsNode().boundsInRoot
                assertTrue("${page.name}: its button is off the page", button.bottom <= height)
            }
            capture(page.name)
        }
    }

    private val nothing = {}

    private val support = object : SupportListActions {
        override fun back() = Unit
        override fun open(ticketId: Id) = Unit
        override fun newRequest() = Unit
        override fun retry() = Unit
        override fun loadMore() = Unit
    }

    private fun emptyPages(): List<Page> {
        val again = str(R.string.action_try_again)
        return listOf(
            Page("empty-support", str(R.string.support_empty_title), str(R.string.support_new)) { SupportScreen(SupportListState(loaded = true), emptyList(), support) },
            Page("empty-reports", str(R.string.my_reports_empty_title), null) { MyReportsScreen(MyReportsState(loaded = true), emptyList(), nothing, nothing) },
            Page("empty-blocked", str(R.string.blocked_empty_title), null) { BlockedScreen(BlockedState(loaded = true), nothing, nothing, {}) },
            Page("empty-standing", str(R.string.standing_good_title), null) { StandingScreen(StandingState(loaded = true), nothing, nothing, { _, _ -> }) },
            Page("empty-invite", str(R.string.invite_closed), null, Kind.Plain) {
                InviteScreen(InviteState(loading = false, info = ReferralInfo(enabled = false)), nothing, nothing, { _, _ -> }, {}, nothing)
            },
        ) + listOfNotNull(
            tab("likes", R.drawable.empty_likes, tab = "tab_likes", title = "likes_empty_title", action = "likes_empty_action"),
            tab("chats", R.drawable.empty_chats, tab = "tab_chats", title = "chats_empty_title", action = "chat_list_browse"),
            tab("deck", R.drawable.empty_deck, tab = null, title = "deck_exhausted_title", action = "action_try_again"),
            tab("explore", R.drawable.empty_explore, tab = null, title = "explore_empty", action = "action_try_again", over = { Collections() }),
            pushed("views", R.drawable.empty_views, bar = "likes_views", title = "likes_views_empty", action = "likes_empty_action"),
        ) + listOf(
            social("plans", R.string.social_plans_empty, SocialStart.Plans),
            social("social", R.string.social_empty, SocialStart.People),
            social("waves", R.string.social_waves_empty, SocialStart.Waves),
            Page("empty-offline", str(R.string.state_offline_title), again, Kind.Plain) { SupportScreen(SupportListState(failed = true, offline = true), emptyList(), support) },
            Page("empty-failed", str(R.string.state_failed_title), again, Kind.Plain) { SupportScreen(SupportListState(failed = true), emptyList(), support) },
        )
    }

    /** Before the first answer: the page's own words over the shapes of what is coming. */
    private fun waitingPages(): List<Page> {
        val thread = object : SupportThreadActions {
            override fun back() = Unit
            override fun send(text: String) = false
            override fun retry(clientId: String) = Unit
            override fun loadOlder() = Unit
            override fun reload() = Unit
            override fun close() = Unit
            override fun newRequest(body: String) = Unit
            override fun noticeShown(id: Long) = Unit
        }
        return listOf(
            Page("wait-help", str(R.string.help_title), null, Kind.Waiting) { HelpScreen(HelpState(), nothing, nothing, nothing) },
            Page("wait-support", str(R.string.support_title), null, Kind.Waiting) { SupportScreen(SupportListState(loading = true), emptyList(), support) },
            Page("wait-thread", str(R.string.support_title), null, Kind.Waiting) { SupportThreadScreen(SupportThreadState(), emptyList(), thread) },
            Page("wait-reports", str(R.string.my_reports_title), null, Kind.Waiting) { MyReportsScreen(MyReportsState(), emptyList(), nothing, nothing) },
            Page("wait-blocked", str(R.string.blocked_title), null, Kind.Waiting) { BlockedScreen(BlockedState(), nothing, nothing, {}) },
            Page("wait-standing", str(R.string.standing_title), null, Kind.Waiting) { StandingScreen(StandingState(), nothing, nothing, { _, _ -> }) },
            Page("wait-invite", str(R.string.invite_title), null, Kind.Waiting) { InviteScreen(InviteState(), nothing, nothing, { _, _ -> }, {}, nothing) },
            Page("wait-review", str(R.string.review_title), null, Kind.Plain) {
                ReviewPage(review = null, loading = true, busy = false, error = null, onCheck = nothing, onEdit = nothing, onResubmit = nothing, onSignOut = nothing, onDelete = nothing)
            },
            Page("wait-restricted", str(R.string.restricted_suspended_title), null, Kind.Plain) {
                RestrictedPage(
                    banned = false,
                    lifted = false,
                    reason = null,
                    until = null,
                    loading = true,
                    appeal = AppealState.None,
                    appealText = "",
                    onAppealText = {},
                    onSend = nothing,
                    busy = false,
                    error = null,
                    onRetry = nothing,
                    renewing = false,
                    onManage = nothing,
                    onSignOut = nothing,
                    onDelete = nothing,
                )
            },
        )
    }

    /** The person at the top of settings: not read yet, one that could not be, half a profile on the free plan, a whole one on a paid plan, and a long name. */
    private fun people(): List<Page> {
        val photo = OwnPhoto(OWN_PHOTO, 0, PhotoStatus.Approved, url = "https://media.example.com/p/$OWN_PHOTO/1/640.webp")
        val half = OwnProfile(id = "aaaaaaaaaaaaa", name = "آرش", age = 29, photos = listOf(photo), completeness = 60)
        val number = "\u2066+98 912 345 6789\u2069"
        return listOf(
            Page("people", str(R.string.settings_title), null, Kind.Plain) {
                Column(
                    Modifier.fillMaxSize().background(AppTheme.template.colors.bg).tabTopInsets().padding(horizontal = Space.gutter),
                    verticalArrangement = Arrangement.spacedBy(Space.lg),
                ) {
                    TabTitle(brandString(R.string.settings_title))
                    PersonCard(null, null, null, paid = false, onOpen = nothing)
                    PersonCard(null, null, null, paid = false, onOpen = nothing, unread = StepError.Offline)
                    PersonCard(half, number, "رایگان", paid = false, onOpen = nothing)
                    PersonCard(half.copy(completeness = 100, verified = true), number, "پلاس", paid = true, onOpen = nothing)
                    PersonCard(half.copy(name = "امیرمحمدحسین نیک‌اندیش", completeness = 90, verified = true), number, "ویژه", paid = true, onOpen = nothing)
                }
            },
        )
    }

    /** The social page with nobody on it yet, its tabs, its purposes and the plans' buttons over the photograph. */
    private fun social(name: String, @StringRes title: Int, start: SocialStart) = Page("empty-$name", str(title), null) {
        val api = app.graph.api
        SocialScreen(
            state = SocialUiState(
                profile = SocialProfile(on = true),
                people = PeopleState(status = LoadStatus.Ready),
                waves = PeopleState(SocialList.Waves, status = LoadStatus.Ready),
            ),
            social = SampleSocial.config("fa"),
            catalog = Catalog(),
            model = remember { SocialModel(api) },
            onBack = nothing,
            onReport = { _, _ -> },
            onBlock = {},
            plans = PlansUiState(status = LoadStatus.Ready),
            plansModel = remember { SocialPlansModel(api, app.graph.clock) },
            start = start,
        )
    }

    /** What Explore keeps over its page: the switch to the deck, and a row of cards as high as its collections. */
    @Composable
    private fun Collections() {
        val t = AppTheme.template
        Column(Modifier.overPagePhoto(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(Space.md)) {
            SegmentedControl(listOf("پیشنهادی", "کاوش"), selected = 1, onSelect = {}, modifier = Modifier.width(180.dp))
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = Space.gutter), horizontalArrangement = Arrangement.spacedBy(Space.sm)) {
                for ((name, tint) in listOf("برترین‌ها" to t.tints.sand, "آنلاین حالا" to t.tints.mint, "نزدیک" to t.tints.sky)) {
                    Box(Modifier.size(136.dp, 104.dp).background(t.colors.bg, RoundedCornerShape(t.radii.card)).background(tint.fill, RoundedCornerShape(t.radii.card)).padding(Space.md)) {
                        Text(name, style = t.type.label, color = tint.ink)
                    }
                }
            }
        }
    }

    /** A page of a tab, its photograph under the tab's own title and what else it keeps [over] it; null when the app has none of these words any more. */
    private fun tab(name: String, @DrawableRes photo: Int, tab: String?, title: String, action: String, over: (@Composable () -> Unit)? = null): Page? {
        val words = word(title) ?: return null
        val way = word(action) ?: return null
        return Page("empty-$name", words, way) {
            PagePhotoBox(Modifier.fillMaxSize()) {
                Column(Modifier.fillMaxSize().tabTopInsets()) {
                    tab?.let(::word)?.let { TabTitle(it, Modifier.padding(horizontal = Space.gutter)) }
                    over?.invoke()
                    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = listBottomPadding), contentAlignment = Alignment.Center) {
                        EmptyState(words, action = way, onAction = {}, photo = photo)
                    }
                }
            }
        }
    }

    /** A page opened over the tabs, with its bar on the photograph; null when the app has none of these words any more. */
    private fun pushed(name: String, @DrawableRes photo: Int, bar: String, title: String, action: String): Page? {
        val words = word(title) ?: return null
        val way = word(action) ?: return null
        return Page("empty-$name", words, way) {
            PagePhotoBox(Modifier.fillMaxSize()) {
                Column(Modifier.fillMaxSize()) {
                    PushedAppBar(onBack = {}, clear = true) { AppBarTitle(word(bar).orEmpty()) }
                    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
                        EmptyState(words, action = way, onAction = {}, photo = photo)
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
        val file = File(dir, String.format(Locale.ROOT, "%s-%s-%s-x%02d-%s.png", BuildConfig.STORE, screen.locales[0].language, theme, ++shot, name))
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private companion object {
        /** No higher than this share of the page may its words begin: the face is over it. */
        const val FACE_ENDS = 0.3f

        const val OWN_PHOTO = "8101"
    }
}
