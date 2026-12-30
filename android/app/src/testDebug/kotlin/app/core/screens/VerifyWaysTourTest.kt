package app.core.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performCustomAccessibilityActionWithLabel
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewModelScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.common.Clock
import app.core.common.Diag
import app.core.feature.card.DetailsSource
import app.core.feature.card.LocalOwnProfile
import app.core.feature.card.ProfileDetailsDialog
import app.core.feature.home.HomeActions
import app.core.feature.home.HomeScreen
import app.core.feature.likes.LikesStatus
import app.core.feature.likes.LikesUiState
import app.core.feature.profile.EditProfileModel
import app.core.feature.profile.EditorBar
import app.core.feature.profile.EditorBody
import app.core.feature.profile.OwnPhotos
import app.core.feature.profile.OwnProfileUi
import app.core.feature.profile.mainPhoto
import app.core.feature.verify.FaceCard
import app.core.feature.verify.FaceCheckUi
import app.core.feature.verify.FaceOffer
import app.core.feature.verify.MainPhoto
import app.core.feature.verify.MainPhotoSheet
import app.core.media.LocalPhotoCache
import app.core.media.PhotoUploader
import app.core.model.City
import app.core.model.Distance
import app.core.model.Gender
import app.core.model.Intention
import app.core.model.Me
import app.core.model.OwnProfile
import app.core.model.Photo
import app.core.model.ProfileCard
import app.core.model.Verification
import app.core.model.VerificationRefusal
import app.core.model.VerificationStatus
import app.core.net.Fetched
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.net.ServerApi
import app.core.ui.theme.AppTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/** The ways to the face check, to be looked at: Home, the profile editor, the question before another main photo, and what somebody's badge says. */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class VerifyWaysTourTest : PictureTour() {

    @get:Rule(order = 2) val folder = TemporaryFolder()

    override var part = ""
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var model: EditProfileModel? = null
    private val me = SampleData.ownProfile().copy(name = "نگار", age = 27, job = "طراح صنعتی", about = "روزها طراحی می‌کنم، عصرها دنبال کتاب‌فروشی‌های قدیمی‌ام.", completeness = 85, city = City(112931, "تهران", "IR"))

    @After
    fun close() {
        model?.viewModelScope?.cancel()
        scope.cancel()
    }

    @Test @Config(qualifiers = "+fa") fun homeLight() = home()
    @Test @Config(qualifiers = "+fa-night") fun homeDark() = home()
    @Test @Config(qualifiers = "+fa-night", fontScale = 1.5f) fun homeLarge() = home()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi") fun homeSmall() = home()

    private fun home() {
        part = "home-"
        var offer by mutableStateOf<FaceOffer?>(FaceOffer.Try)
        var own by mutableStateOf(me)
        val plan = runBlocking { SampleApi(clock = Clock.System).entitlements().value }
        show(PEOPLE) {
            Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg)) {
                HomeScreen(
                    own = OwnProfileUi(loading = false, me = Me("rsam", profile = own)),
                    entitlements = plan,
                    planNames = emptyMap(),
                    actions = HomeActions({}, {}, {}, {}, {}, {}, onFace = {}),
                    fields = emptyList(),
                    likes = LikesUiState(LikesStatus.Ready, total = 12),
                    views = LikesUiState(LikesStatus.Ready, total = 28),
                    face = offer,
                )
            }
        }
        write("offer")
        compose.runOnUiThread {
            offer = FaceOffer.Yes
            own = me.copy(verified = true)
        }
        compose.waitForIdle()
        write("yes")
    }

    @Test @Config(qualifiers = "+fa") fun cardsLight() = cards()
    @Test @Config(qualifiers = "+fa-night") fun cardsDark() = cards()
    @Test @Config(qualifiers = "+fa", fontScale = 1.5f) fun cardsLarge() = cards()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-night-xhdpi") fun cardsSmall() = cards()

    private fun cards() {
        part = "cards-"
        fun ui(answer: Verification, photo: MainPhoto = MainPhoto.Approved) = FaceCheckUi(said = answer, photo = me.mainPhoto, mainPhoto = photo)
        val all = listOf(
            ui(Verification(VerificationStatus.None)),
            ui(Verification(VerificationStatus.None, superLike = true)),
            ui(Verification(VerificationStatus.Started)),
            ui(Verification(VerificationStatus.None, expiredAt = NOW)),
            ui(Verification(VerificationStatus.Pending)),
            ui(Verification(VerificationStatus.Verified)),
            ui(Verification(VerificationStatus.Refused, reason = VerificationRefusal.Unclear, reasonText = "صورتت توی ویدیو واضح نبود.")),
            ui(Verification(VerificationStatus.Refused, reason = VerificationRefusal.Unclear, reasonText = "صورتت توی ویدیو واضح نبود.", nextStartAt = NOW.plusSeconds(20 * 3_600))),
            ui(Verification(VerificationStatus.Lapsed)),
            ui(Verification(VerificationStatus.None, nextStartAt = NOW.plusSeconds(3 * 3_600))),
            ui(Verification(VerificationStatus.None), MainPhoto.Missing),
            ui(Verification(VerificationStatus.None), MainPhoto.InReview),
        )
        var shown by mutableStateOf(all.take(HALF))
        show(PEOPLE) {
            Column(
                Modifier.fillMaxSize().background(AppTheme.template.colors.bg).verticalScroll(rememberScrollState()).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) { for (ui in shown) FaceCard(ui, NOW, {}) }
        }
        write("first")
        compose.runOnUiThread { shown = all.drop(HALF) }
        compose.waitForIdle()
        write("second")
    }

    @Test @Config(qualifiers = "+fa") fun editorLight() = editor()
    @Test @Config(qualifiers = "+fa-night") fun editorDark() = editor()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun editorSmallLarge() = editor()

    private fun editor() {
        part = "editor-"
        val config = SampleData.config("bazaar", "fa", 1)
        val sample = SampleApi(clock = Clock.System)
        val api = object : ServerApi by sample {
            override suspend fun me(): Fetched<Me> = Fetched(sample.me().value.copy(profile = me), changed = true)
        }
        val photos = OwnPhotos(api, PhotoUploader(api, sample, Clock.System, Diag.Silent), LocalPhotoCache(folder.newFolder()), scope, Diag.Silent)
        val made = EditProfileModel(api, photos, Clock.System) { config }.also { model = it }
        var asks by mutableStateOf(false)
        var waits by mutableStateOf(false)
        show(PEOPLE) {
            val state by made.state.collectAsState()
            Column(Modifier.fillMaxSize().background(AppTheme.template.colors.bg)) {
                EditorBar(onBack = {}, onPreview = {})
                state.profile?.let { EditorBody(made, it, config.catalog, playVideo = false, face = FaceCheckUi(said = Verification(VerificationStatus.None), photo = me.mainPhoto, mainPhoto = MainPhoto.Approved)) {} }
            }
            if (asks) MainPhotoSheet(waits, onChange = {}, onDismiss = { asks = false })
        }
        compose.waitUntil(5_000) { made.state.value.profile != null }
        compose.waitForIdle()
        compose.onNode(hasScrollAction()).performScrollToNode(hasText(app.getString(R.string.onboarding_goal_title)))
        compose.waitForIdle()
        write("card")
        compose.runOnUiThread { asks = true }
        compose.waitForIdle()
        write("asks-the-badge")
        compose.runOnUiThread { waits = true }
        compose.waitForIdle()
        write("asks-the-film")
    }

    @Test @Config(qualifiers = "+fa") fun badgeLight() = badge()
    @Test @Config(qualifiers = "+fa-night") fun badgeDark() = badge()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun badgeSmallLarge() = badge()

    @OptIn(ExperimentalTestApi::class)
    private fun badge() {
        part = "badge-"
        var open by mutableStateOf(true)
        show((1..6).associate { "910$it" to "people/page-$it.jpg" }) {
            CompositionLocalProvider(LocalOwnProfile provides { OwnProfile(id = "rreader2kq7xm", name = "آرش") }) { if (open) Page { open = false } }
        }
        compose.onNode(hasContentDescription(app.getString(R.string.ui_verified), substring = true)).performCustomAccessibilityActionWithLabel(app.getString(R.string.verify_about_open))
        compose.waitForIdle()
        write("says")
        compose.onNodeWithText(app.getString(R.string.verify_about_me)).assertExists()
    }

    @Composable
    private fun Page(onGone: () -> Unit) = ProfileDetailsDialog(
        card = SOMEONE,
        catalog = SampleData.config("bazaar", "fa", 1).catalog,
        source = DetailsSource.Likes,
        onDismiss = onGone,
        onPass = {},
        onLike = {},
        onSuperlike = null,
        onLikeItem = {},
    )

    private companion object {
        const val HALF = 6
        val PEOPLE = mapOf("8001" to "people/p-arash.jpg", "8002" to "people/arash-3.jpg", "8003" to "people/arash-4.jpg")
        val NOW: Instant = Instant.parse("2026-12-30T11:00:00Z")
        val SOMEONE = ProfileCard(
            id = "ssomeone5kq2a",
            v = 1,
            name = "نازنین",
            age = 27,
            gender = Gender.Woman,
            verified = true,
            intention = Intention.Serious,
            job = "معمار",
            about = "روزها خونه می‌کشم و شب‌ها کتاب می‌خونم.",
            city = City(112931, "تهران", "IR"),
            distance = Distance(4),
            activeRecently = true,
            photos = (1..6).map { Photo("910$it", 1080, 1404, "LEHV6nWB2yk8pyo0adR*.7kCMdnj", "https://media.example.com/p/910$it/1/1080.webp") },
        )
    }
}
