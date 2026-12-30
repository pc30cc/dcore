package app.core.screens

import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityOptionsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import app.core.brand.LocalMarket
import app.core.brand.Market
import app.core.feature.auth.NoOtpSteps
import app.core.feature.auth.NumberPage
import app.core.feature.auth.OtpFlow
import app.core.feature.auth.PhoneNumbers
import app.core.feature.auth.SendError
import app.core.feature.card.FactChips
import app.core.feature.card.PageFact
import app.core.feature.card.ProfileIcons
import app.core.feature.onboarding.LocationPhase
import app.core.feature.onboarding.LocationStep
import app.core.feature.onboarding.OnboardingStep
import app.core.feature.onboarding.OnboardingUiState
import app.core.feature.onboarding.SignUpStage
import app.core.feature.onboarding.StepChrome
import app.core.feature.places.PlaceSheet
import app.core.feature.settings.LocationSheet
import app.core.feature.settings.PlaceCitySheet
import app.core.feature.settings.PlaceUi
import app.core.i18n.AppLanguage
import app.core.i18n.brandString
import app.core.model.AccountLocation
import app.core.model.City
import app.core.model.LocationSource
import app.core.model.Travel
import app.core.ui.LocalIoDispatcher
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTheme
import kotlinx.coroutines.Dispatchers
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/**
 * Where somebody lives, travels to and is from, in an app for Iran: its
 * provinces and cities and never a country. The one picker by hand and by
 * name, and every page that asks for a place or shows one.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class PlaceTourTest : PictureTour() {

    @get:Rule(order = 2) val folder = TemporaryFolder()

    override var part = ""

    private fun inIran(content: @Composable () -> Unit) = show(PHOTOS) {
        CompositionLocalProvider(LocalMarket provides Market(listOf("IR")), LocalIoDispatcher provides Dispatchers.Main) {
            Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg)) { content() }
        }
    }

    private val sheet = hasAnyAncestor(isDialog())
    private fun search() = compose.onNode(hasSetTextAction() and sheet)

    private fun type(text: String) {
        search().performTextClearance()
        search().performTextInput(text)
        compose.waitForIdle()
    }

    @Test @Config(qualifiers = "+fa") fun whereFromLight() = whereFrom()
    @Test @Config(qualifiers = "+fa-night") fun whereFromDark() = whereFrom()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp-night") fun whereFromSmallPhone() = whereFrom()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun whereFromLargeText() = whereFrom()

    /** «اصالتاً اهل»: a province, a city of it, or the province itself. */
    private fun whereFrom() {
        part = "from-"
        var chosen by mutableStateOf<String?>(null)
        var saving by mutableStateOf<String?>(null)
        var error by mutableStateOf<String?>(null)
        inIran {
            PlaceSheet("اصالتاً اهل", {}, { saving = it.code }, null, chosen, saving, saved = false, error, { saving = it.code }, if (chosen != null) ({ chosen = null }) else null)
        }
        write("country")
        compose.onNode(hasScrollAction() and sheet and !hasSetTextAction()).performScrollToNode(hasText("فارس") and hasClickAction())
        compose.waitForIdle()
        write("country-down")
        compose.onNode(hasText("فارس") and hasClickAction() and sheet).performClick()
        compose.waitForIdle()
        write("province")
        compose.onNode(hasScrollAction() and sheet and !hasSetTextAction()).performTouchInput { swipeUp(startY = height * 0.9f, endY = height * 0.1f, durationMillis = 900) }
        compose.waitForIdle()
        write("province-down")
        type("مرو")
        write("by-name-in-it")
        compose.onNode(hasContentDescription(app.getString(R.string.places_back)) and sheet).performClick()
        compose.waitForIdle()
        type("خمینی")
        write("by-name")
        type("پاریس")
        write("nothing")
        type("شیراز")
        compose.onNode(hasText("شیراز") and isSelectable() and sheet).performClick()
        compose.waitForIdle()
        write("on-its-way")
        compose.runOnUiThread { saving = null; error = "ذخیره نشد. دوباره امتحان کن." }
        compose.waitForIdle()
        write("not-kept")
        compose.runOnUiThread { chosen = "c:115019"; error = null }
        type("")
        compose.waitForIdle()
        write("what-stands")
    }

    /** Nobody is asked for anything by the phone here: a no to every permission. */
    private object NoPhone : ActivityResultRegistryOwner {
        override val activityResultRegistry = object : ActivityResultRegistry() {
            override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
                dispatchResult(requestCode, false)
            }
        }
    }

    @Test @Config(qualifiers = "+fa") fun signingUpLight() = signingUp()
    @Test @Config(qualifiers = "+fa-night") fun signingUpDark() = signingUp()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun signingUpLargeText() = signingUp()

    /** Sign-up's page of the place: before, somebody abroad, and with a city kept. */
    private fun signingUp() {
        part = "sign-up-"
        val stage = SignUpStage(folder.newFolder())
        val at = stage.at(OnboardingStep.Location, position = 11)
        var state by mutableStateOf<OnboardingUiState>(at)
        inIran {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides NoPhone) {
                LocationStep(state, stage.model, StepChrome(position = 11, count = SignUpStage.COUNT, onBack = {}))
            }
        }
        write("asks")
        compose.onNode(hasText(app.getString(R.string.onboarding_location_by_city)) and hasClickAction()).performClick()
        compose.waitForIdle()
        write("cities")
        compose.runOnUiThread { state = at.copy(location = LocationPhase.Outside) }
        compose.waitForIdle()
        write("abroad")
        compose.runOnUiThread { state = at.copy(location = LocationPhase.Set(City(128747, "کرج", "IR"), "IR")) }
        compose.waitForIdle()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
        write("kept")
    }

    @Test @Config(qualifiers = "+fa") fun theNumberLight() = number()
    @Test @Config(qualifiers = "+fa-night") fun theNumberDark() = number()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun theNumberLargeText() = number()

    /** A phone number is written as at home: no country, no code. */
    private fun number() {
        part = "number-"
        val iran = PhoneNumbers.country("IR")!!
        var otp by mutableStateOf(OtpFlow.start(iran, 0))
        inIran {
            NumberPage(otp, NoOtpSteps, AppLanguage.FA, title = brandString(R.string.auth_phone_title), onBack = {}, lead = brandString(R.string.auth_phone_body))
        }
        write("empty")
        compose.runOnUiThread { otp = otp.copy(phoneInput = "09123456789") }
        compose.waitForIdle()
        write("written")
        compose.runOnUiThread { otp = otp.copy(sendError = SendError.NotAllowed) }
        compose.waitForIdle()
        write("only-iran")
    }

    @Test @Config(qualifiers = "+fa") fun theSettingsLight() = settings()
    @Test @Config(qualifiers = "+fa-night") fun theSettingsDark() = settings()
    @Test @Config(qualifiers = "+fa-w320dp-h640dp", fontScale = 1.5f) fun theSettingsLargeText() = settings()

    /** «موقعیت» in the settings: the sheet, the home and a trip. */
    private fun settings() {
        part = "settings-"
        val home = AccountLocation(City(112931, "تهران", "IR"), "IR", LocationSource.City)
        val away = home.copy(travel = Travel(City(126914, "کیش", "IR"), Instant.parse("2027-01-06T09:30:00Z")))
        var which by mutableStateOf(0)
        inIran {
            when (which) {
                0 -> LocationSheet(PlaceUi(away), byHand = false, until = { "چهارشنبه" }, onDismiss = {}, onUseLocation = {}, onPickCity = {}, onTravel = {}, onEndTravel = {})
                1 -> PlaceCitySheet(PlaceUi(home), travel = false, saved = false, onDismiss = {}, onSearch = {}) { _, _ -> }
                2 -> PlaceCitySheet(PlaceUi(away), travel = true, saved = false, onDismiss = {}, onSearch = {}) { _, _ -> }
                else -> Unit
            }
        }
        for ((index, name) in listOf("place", "home", "trip").withIndex()) {
            compose.runOnUiThread { which = 9 }
            compose.waitForIdle()
            compose.runOnUiThread { which = index }
            compose.waitForIdle()
            write(name)
        }
    }

    /** «اهل شیراز» among the facts of a profile, alone and in common. */
    @Test @Config(qualifiers = "+fa") fun onAProfileLight() = facts()
    @Test @Config(qualifiers = "+fa-night") fun onAProfileDark() = facts()

    private fun facts() {
        part = "profile-"
        inIran {
            Column(Modifier.padding(20.dp)) {
                for (both in listOf(false, true)) {
                    FactChips(
                        listOf(
                            PageFact(AppIcons.Pin, "شهر", "تهران"),
                            PageFact(ProfileIcons.Map, "اصالتاً اهل", "شیراز", shared = both, said = "اهل شیراز"),
                            PageFact(ProfileIcons.Job, "قد", "۱۷۰ سانتی‌متر"),
                        ),
                    )
                    Box(Modifier.padding(16.dp))
                }
            }
        }
        write("facts")
    }

    private companion object {
        val PHOTOS = mapOf("8101" to "people/page-1.jpg")
    }
}
