package app.core.feature.hide

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.app.LocaleManager
import android.content.ActivityNotFoundException
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.LocaleList
import android.os.Looper
import android.provider.ContactsContract
import android.provider.ContactsContract.CommonDataKinds.Phone
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.core.app.ActivityOptionsCompat
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.AppGraph
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.R
import app.core.appGraph
import app.core.brand.AppBrand
import app.core.brand.LocalMarket
import app.core.brand.Market
import app.core.controls.ControlsHere
import app.core.controls.LocalControls
import app.core.feature.onboarding.OnboardingRoute
import app.core.feature.onboarding.OnboardingStep
import app.core.feature.onboarding.SignUpGuest
import app.core.feature.settings.PrivacySheet
import app.core.i18n.LocalAppName
import app.core.model.Controls
import app.core.model.DeviceInfo
import app.core.model.Gender
import app.core.model.Intention
import app.core.model.LegalVersions
import app.core.model.OnboardingCodes
import app.core.model.OtpStartRequest
import app.core.model.PreferencesPatch
import app.core.model.ProfilePatch
import app.core.model.Settings
import app.core.net.Backend
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.ui.LocalIoDispatcher
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration
import java.time.LocalDate

/**
 * The list on the app's own graph and the sample server: the row among the
 * privacy settings and the page behind it, one contact after another through
 * the phone's own picker, and nothing at all, not even a question to the
 * server, while the panel has it switched off.
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "fa-w411dp-h891dp")
class HiddenRouteTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()
    private val api: SampleApi get() = app.appGraph.api as SampleApi

    /** The phone's contacts: they give one row for each press, or are not there at all. */
    private inner class Contacts : ActivityResultRegistry(), ActivityResultRegistryOwner {
        override val activityResultRegistry: ActivityResultRegistry get() = this
        val asked = mutableListOf<Intent>()
        val rows = ArrayDeque<Uri?>()
        var missing = false

        /** They stand open over the app until [answer]. */
        var open = false
        private var waiting = ArrayDeque<Int>()

        override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
            asked += contract.createIntent(app, input)
            if (missing) throw ActivityNotFoundException()
            waiting += requestCode
            if (!open) answer()
        }

        /** The next row is chosen; [NOTHING] is chosen, and yet nothing comes of it; null, the person came back without choosing. */
        fun answer() {
            val row = rows.removeFirst()
            dispatchResult(waiting.removeFirst(), if (row == null) Activity.RESULT_CANCELED else Activity.RESULT_OK, row?.let { Intent().setData(it.takeIf { it != NOTHING }) })
        }
    }

    private val contacts = Contacts()

    /** The one row behind a chosen contact; any other question is refused, as a phone does without the permission. */
    class Book : ContentProvider() {
        override fun onCreate(): Boolean = true

        override fun query(uri: Uri, projection: Array<String>?, selection: String?, args: Array<String>?, order: String?): Cursor {
            val row = uri.lastPathSegment?.toIntOrNull() ?: throw SecurityException("no permission for the whole book")
            return MatrixCursor(projection!!).apply { PEOPLE.getOrNull(row)?.let { (number, name) -> addRow(arrayOf(number, name)) } }
        }

        override fun getType(uri: Uri): String? = null
        override fun insert(uri: Uri, values: ContentValues?): Uri? = null
        override fun delete(uri: Uri, selection: String?, args: Array<String>?): Int = 0
        override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<String>?): Int = 0
    }

    private fun row(index: Int): Uri = Uri.withAppendedPath(Phone.CONTENT_URI, "$index")

    @After
    fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    private fun open(on: Boolean = true, controls: Controls = Controls(), before: AppGraph.() -> Unit = {}, content: @Composable () -> Unit) {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        shadowOf(app.getSystemService(ActivityManager::class.java)).setMemoryInfo(ActivityManager.MemoryInfo().apply { totalMem = 8L shl 30 })
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("fa")
        Robolectric.setupContentProvider(Book::class.java, ContactsContract.AUTHORITY)
        val graph = app.appGraph
        if (!on) runBlocking { api.setHiding(false) }
        graph.before()
        graph.config.start()
        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(
                    LocalAppGraph provides graph,
                    LocalAppName provides AppBrand.appName,
                    LocalMarket provides Market(listOf("IR")),
                    LocalControls provides ControlsHere(controls),
                    LocalActivityResultRegistryOwner provides contacts,
                    LocalIoDispatcher provides Dispatchers.Main,
                ) {
                    Surface(Modifier.fillMaxSize(), content = content)
                }
            }
        }
        waitUntil { graph.config.config.value != null }
        compose.waitForIdle()
    }

    private fun str(@StringRes id: Int, vararg args: Any): String = app.resources.getString(id, *args)

    /** The phone's clock stands still here while nothing is drawn: it is moved on, or the moment a number takes at least would never be over. */
    private fun waitUntil(condition: () -> Boolean) = compose.waitUntil(5_000) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(50))
        condition()
    }

    private fun waitFor(text: String) = waitUntil { compose.onAllNodes(hasText(text, substring = true)).fetchSemanticsNodes().isNotEmpty() }

    private fun press(@StringRes id: Int) {
        compose.onNode(hasText(str(id)) and hasClickAction()).performScrollTo().performClick()
        compose.waitForIdle()
    }

    /** What is written down of them is [HiddenPeopleTest]'s: there is no keystore here to seal it with. */
    @Test
    fun oneContactAfterAnotherByTheNamesTheyHaveOnThisPhone() {
        contacts.rows += listOf(row(0), null, row(1))
        open { HiddenRoute(onBack = {}) }
        press(R.string.hide_contacts)
        waitFor("داداش")
        waitFor(str(R.string.hide_done))
        // Straight on to the next one; this time the person comes back without choosing.
        compose.onNode(hasText(str(R.string.hide_another)) and hasClickAction()).performClick()
        waitUntil { contacts.asked.size == 2 }
        press(R.string.hide_contacts)
        waitFor("خاله")
        assertEquals(3, contacts.asked.size)
        assertTrue("the phone's own picker, for one number", contacts.asked.all { it.action == Intent.ACTION_PICK && it.data == Phone.CONTENT_URI })
        waitUntil { app.appGraph.hiddenPeople.list.value.people?.size == 2 }
        assertEquals(listOf("خاله", "داداش"), app.appGraph.hiddenPeople.list.value.people?.map { it.name })
        assertEquals(2, api.requestLog.count { it == "me.hidden.add" })
    }

    @Test
    fun aPhoneWithoutContactsLeadsToWritingTheNumber() {
        contacts.missing = true
        open { HiddenRoute(onBack = {}) }
        press(R.string.hide_contacts)
        waitFor(str(R.string.hide_error_contact))
        compose.onAllNodes(hasText(str(R.string.hide_sheet_title))).assertCountEquals(1)
    }

    @Test
    fun aContactThatWasChosenAndDidNotArriveLeadsToWritingTheNumberToo() {
        contacts.rows += NOTHING
        open { HiddenRoute(onBack = {}) }
        press(R.string.hide_contacts)
        waitFor(str(R.string.hide_error_contact))
    }

    @Test
    fun twoQuickPressesOpenTheContactsOnce() {
        contacts.open = true
        contacts.rows += listOf(row(0), null, row(1))
        open { HiddenRoute(onBack = {}) }
        val way = compose.onNode(hasText(str(R.string.hide_contacts)) and hasClickAction()).performScrollTo()
        way.performClick()
        way.performClick()
        assertEquals("the second ones would still stand there once a contact was chosen in the first", 1, contacts.asked.size)
        // Back from them, chosen or not, they open again.
        compose.runOnUiThread { contacts.answer() }
        waitFor("داداش")
        press(R.string.hide_contacts)
        compose.runOnUiThread { contacts.answer() }
        press(R.string.hide_contacts)
        compose.runOnUiThread { contacts.answer() }
        waitFor("خاله")
        assertEquals(3, contacts.asked.size)
    }

    @Test
    fun switchedOffThePageAsksForNothingEitherAndSaysSo() {
        open(on = false) { HiddenRoute(onBack = {}) }
        waitFor(str(R.string.hide_off_title))
        assertEquals(emptyList<String>(), api.requestLog.filter { it.startsWith("me.hidden") })
    }

    @Test
    fun theAppAsksForNoPermissionToReadContacts() {
        val asked = app.packageManager.getPackageInfo(app.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions.orEmpty()
        assertFalse(Manifest.permission.READ_CONTACTS in asked)
    }

    @Test
    fun theRowIsAmongThePrivacySettingsWithHowManyAreOnTheList() {
        var opened = 0
        open(before = { runBlocking { api.hideContact("+989123456767") } }) {
            PrivacySheet(Settings(), loaded = true, incognitoIncluded = false, onDismiss = {}, onHidden = { opened++ }, onBlocked = {}, onChange = {})
        }
        waitFor("۱ شماره")
        press(R.string.hide_title)
        waitUntil { opened == 1 }
    }

    @Test
    fun switchedOffThereIsNoRowAndNothingIsAskedFor() {
        open(on = false) {
            PrivacySheet(Settings(), loaded = true, incognitoIncluded = false, onDismiss = {}, onHidden = {}, onBlocked = {}, onChange = {})
        }
        waitFor(str(R.string.blocked_title))
        compose.onAllNodes(hasText(str(R.string.hide_title))).assertCountEquals(0)
        assertEquals(0, api.requestLog.count { it.startsWith("me.hidden") })
    }

    @Test
    fun theOfferStandsBeforeTheFirstPhotoUntilThePanelTakesItAway() {
        var offer: SignUpGuest? = null
        open { offer = rememberHideOffer() }
        waitUntil { offer != null }
        assertEquals(OnboardingStep.Photos, offer?.stop?.before)
    }

    @Test
    fun thePanelTakesTheOfferAwayAndLeavesTheListInTheSettings() {
        var offer: SignUpGuest? = SignUpGuest("other", OnboardingStep.Photos) {}
        open(controls = Controls(JsonObject(mapOf("hide.signup" to JsonPrimitive(false))))) {
            offer = rememberHideOffer()
            HideEntry {}
        }
        assertNull(offer)
        waitFor(str(R.string.hide_title))
    }

    @Test
    fun switchedOffWhileANumberIsOnItsWayTheOfferStaysUntilThatWasRead() {
        var offer: SignUpGuest? = null
        open { offer = rememberHideOffer() }
        waitUntil { offer != null }
        val people = app.appGraph.hiddenPeople
        runBlocking { api.setHiding(false) }
        compose.runOnUiThread { people.hide("+989123456767", "داداش") }
        waitUntil { app.appGraph.config.config.value?.hiddenContacts?.enabled == false && people.list.value.words.isNotEmpty() }
        compose.waitForIdle()
        assertNotNull("whoever was just added is not on the list, and that is still to be read", offer)
        compose.runOnUiThread { people.list.value.words.forEach(people::told) }
        waitUntil { offer == null }
    }

    @Test
    fun withoutTheListThereIsNoOffer() {
        var offer: SignUpGuest? = SignUpGuest("other", OnboardingStep.Photos) {}
        open(on = false) { offer = rememberHideOffer() }
        assertNull(offer)
        assertNotNull(app.appGraph.config.config.value)
    }

    // MARK: - In sign-up itself

    /** Somebody new who has answered everything before the photos, in sign-up with the offer in it. */
    private fun signUp() = open(before = {
        runBlocking {
            legal.accept(LegalVersions())
            val code = api.startOtp(OtpStartRequest("+989127654321", "fa"))
            api.verifyOtp(code.challengeId, SampleData.CODE, DeviceInfo("Test", "16", "1.0", "fa"))
            api.updateProfile(ProfilePatch(displayName = "آرش"))
            api.setBasics(LocalDate.of(1998, 4, 3), Gender.Man, legal.accepted()!!)
            api.updatePreferences(PreferencesPatch(interestedIn = listOf(Gender.Woman)))
            api.updateProfile(ProfilePatch(intention = Intention.Serious, onboardingStep = OnboardingCodes.PHOTOS))
        }
    }) { OnboardingRoute(guests = listOfNotNull(rememberHideOffer())) }

    /** Sign-up's buttons are docked: there is nothing to scroll to. */
    private fun tap(@StringRes id: Int) {
        compose.onNode(hasText(str(id)) and hasClickAction()).performClick()
        compose.waitForIdle()
    }

    private fun atThePhotos() {
        waitFor(str(R.string.onboarding_photos_title))
        compose.onAllNodes(hasText(str(R.string.hide_offer_title))).assertCountEquals(0)
    }

    @Test
    fun inSignUpOneIsAddedAndTheWayGoesOnToThePhotos() {
        contacts.rows += row(0)
        signUp()
        waitFor(str(R.string.hide_offer_title))
        tap(R.string.hide_offer_add)
        tap(R.string.hide_contacts)
        waitFor("داداش")
        waitFor(str(R.string.hide_done))
        tap(R.string.onboarding_continue)
        atThePhotos()
        assertEquals(1, api.requestLog.count { it == "me.hidden.add" })
    }

    @Test
    fun inSignUpLaterGoesOnToThePhotosToo() {
        signUp()
        waitFor(str(R.string.hide_offer_title))
        tap(R.string.hide_offer_later)
        atThePhotos()
        assertEquals(0, api.requestLog.count { it == "me.hidden.add" })
    }

    @Test
    fun inSignUpSwitchedOffInFrontOfThePersonTheWayGoesOn() {
        signUp()
        waitFor(str(R.string.hide_offer_title))
        runBlocking {
            api.setHiding(false)
            app.appGraph.config.refresh()
        }
        atThePhotos()
    }

    private companion object {
        val PEOPLE = listOf("0912 345 6767" to "داداش", "+98 935 111 2212" to "خاله")
        val NOTHING: Uri = Uri.EMPTY
    }
}
