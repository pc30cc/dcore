package app.core.feature.referral

import android.app.ActivityManager
import android.app.LocaleManager
import android.content.ClipboardManager
import android.content.Intent
import android.graphics.BitmapFactory
import android.os.LocaleList
import androidx.activity.ComponentActivity
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextReplacement
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.AppGraph
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.R
import app.core.appGraph
import app.core.brand.AppBrand
import app.core.feature.onboarding.OnboardingRoute
import app.core.feature.onboarding.OnboardingStep
import app.core.feature.onboarding.SignUpGuest
import app.core.feature.settings.SettingsLinks
import app.core.feature.settings.SettingsRoute
import app.core.i18n.LocalAppName
import app.core.media.startPictureProvider
import app.core.model.AccountStatus
import app.core.model.Config as AppConfig
import app.core.model.ConsentVersions
import app.core.model.DeviceInfo
import app.core.model.Gender
import app.core.model.Intention
import app.core.model.LocationSource
import app.core.model.LocationUpdate
import app.core.model.OnboardingCodes
import app.core.model.OtpStartRequest
import app.core.model.PhotoMime
import app.core.model.PreferencesPatch
import app.core.model.ProfilePatch
import app.core.net.Backend
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.push.OpenTarget
import app.core.screens.TourPhotos
import app.core.ui.nav.AppNavHost
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import java.io.File
import java.time.LocalDate
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The invitation as somebody walks through it, on the app's own graph and
 * the sample server: from the card on Home to the picture in another app; a
 * friend's code from Settings and at the end of sign-up; and while invites
 * are closed nothing of it is there, nothing is asked, and a code that came
 * with a link waits.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp-xhdpi")
class InviteRouteTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()
    private val sample: SampleApi get() = app.appGraph.api as SampleApi

    @After
    fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    /** [before]: what has happened on the phone already. */
    private fun open(before: suspend AppGraph.() -> Unit = {}, content: @Composable (AppConfig) -> Unit) {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        shadowOf(app.getSystemService(ActivityManager::class.java)).setMemoryInfo(ActivityManager.MemoryInfo().apply { totalMem = 8L shl 30 })
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("fa")
        app.startPictureProvider()
        val graph = app.appGraph
        runBlocking {
            // The phone's store outlives a test: what the one before left there is not this one's.
            graph.referrals.clear()
            graph.before()
        }
        graph.config.start()
        TourPhotos.install(app)
        compose.setContent {
            val config by graph.config.config.collectAsStateWithLifecycle()
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(LocalAppGraph provides graph, LocalAppName provides AppBrand.appName) {
                    Surface(Modifier.fillMaxSize()) { config?.let { content(it) } }
                }
            }
        }
    }

    private fun str(@StringRes id: Int) = app.resources.getString(id)

    private fun there(@StringRes id: Int) = compose.onAllNodes(hasText(str(id)) or hasContentDescription(str(id))).fetchSemanticsNodes().isNotEmpty()

    private fun waitFor(@StringRes id: Int) = compose.waitUntil(20_000) { there(id) }

    /** For what no node on the page tells: only looking for one lets the main thread go on by itself. */
    private fun waitUntil(condition: () -> Boolean) = compose.waitUntil(20_000) {
        compose.waitForIdle()
        condition()
    }

    private fun press(@StringRes id: Int) {
        compose.onNode(hasText(str(id)) and hasClickAction()).performSemanticsAction(SemanticsActions.OnClick)
        compose.waitForIdle()
    }

    private fun back() {
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
    }

    private fun asked() = sample.requestLog.filter { it.startsWith("me.referral") }

    private fun set(open: Boolean) = runBlocking {
        sample.setInvites(open)
        app.appGraph.config.refresh()
    }

    /** Somebody new who has answered everything but the last page of sign-up. */
    private suspend fun newcomer() {
        val challenge = sample.startOtp(OtpStartRequest("+989127654321", "fa"))
        sample.verifyOtp(challenge.challengeId, SampleData.CODE, DeviceInfo("Test", "16", "1.0", "fa"))
        sample.setBasics(LocalDate.of(1998, 4, 3), Gender.Man, ConsentVersions(terms = 1, privacy = 1))
        sample.updatePreferences(PreferencesPatch(interestedIn = listOf(Gender.Woman)))
        repeat(2) { position ->
            val ticket = sample.startPhotoUpload(position, PhotoMime.Webp, 1_024)
            sample.put(ticket.upload, ByteArray(1_024), "image/webp") {}
            sample.completePhotoUpload(ticket.photoId)
        }
        sample.updateLocation(LocationUpdate(source = LocationSource.City, cityId = 112931))
        sample.updateProfile(ProfilePatch(displayName = "آرش", intention = Intention.Serious, onboardingStep = OnboardingCodes.GUIDELINES))
    }

    /** Sign-up itself, with the question just ahead of the rules, which call themselves the last step, while invites are open. */
    @Composable
    private fun SignUp(config: AppConfig) = OnboardingRoute(
        guests = if (config.referral.enabled) listOf(SignUpGuest("invite", before = OnboardingStep.Guidelines) { done -> InviteCodeStep(done) }) else emptyList(),
    )

    private fun status() = runBlocking { sample.me().value.status }

    @Test
    fun fromHomeTheTicketGoesOutWithItsWords() {
        open { AppNavHost(it) }
        compose.waitUntil(30_000) { there(R.string.tab_home) }
        compose.runOnUiThread { app.appGraph.push.links.open(OpenTarget.Profile) }
        compose.waitUntil(20_000) { compose.onAllNodes(hasTestTag(CARD_TAG)).fetchSemanticsNodes().isNotEmpty() }
        // Reading the invitation makes a code on the server: Home alone must not.
        assertEquals(emptyList<String>(), asked())
        compose.onNodeWithTag(CARD_TAG).performScrollTo().performSemanticsAction(SemanticsActions.OnClick)
        waitFor(R.string.invite_share)

        val before = shadowOf(app).run { while (nextStartedActivity != null) Unit; app.cacheDir.resolve("shared-pictures/ticket.jpg").delete() }
        assertFalse("a picture was made before it was asked for", before)
        press(R.string.invite_share)
        var chooser: Intent? = null
        waitUntil { chooser = chooser ?: shadowOf(app).nextStartedActivity; chooser != null }
        assertEquals(Intent.ACTION_CHOOSER, chooser!!.action)
        @Suppress("DEPRECATION") val sent = chooser!!.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)!!
        assertEquals("image/jpeg", sent.type)
        val lines = sent.getStringExtra(Intent.EXTRA_TEXT)!!.lines()
        assertTrue(lines.first(), lines.first() in listOf(R.string.invite_words_1, R.string.invite_words_2, R.string.invite_words_3).map(::str))
        assertEquals("K7M2Q9TX", CodeText.find(lines[1]))
        assertEquals("K7M2Q9TX", CodeText.find(sent.getStringExtra(Intent.EXTRA_TEXT)!!))
        val picture = BitmapFactory.Options().apply { inJustDecodeBounds = true }.also { BitmapFactory.decodeFile(File(app.cacheDir, "shared-pictures/ticket.jpg").path, it) }
        assertEquals(1080 to 1350, picture.outWidth to picture.outHeight)

        press(R.string.invite_copy)
        assertEquals(lines[1], app.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.text?.toString())
        waitFor(R.string.invite_copied)
        back()
        compose.waitUntil(20_000) { there(R.string.tab_home) && !there(R.string.invite_share) }
    }

    @Test
    fun aFriendsCodeIsGivenInSettingsOnce() {
        open { SettingsRoute(SettingsLinks(onDelete = {})) }
        waitFor(R.string.invite_code_label)
        compose.onNode(hasText(str(R.string.invite_code_label)) and hasClickAction()).performScrollTo().performClick()
        compose.waitUntil(20_000) { compose.onAllNodes(hasTestTag(CLAIM_TAG)).fetchSemanticsNodes().isNotEmpty() }

        // Their own code first, then the friend's: the whole message, as it came.
        compose.onNodeWithTag(CLAIM_TAG).performTextReplacement("K7M2Q9TX")
        press(R.string.invite_code_apply)
        waitFor(R.string.invite_code_self)
        compose.onNodeWithTag(CLAIM_TAG).performTextReplacement("K7M2Q9TX${str(R.string.invite_words_1)}\nhttps://link.example.com/i/H4WJ8NRB\nH4WJ8NRB")
        press(R.string.invite_code_apply)
        waitFor(R.string.invite_claimed)
        assertEquals("H4WJ8NRB", sample.referralClaimed)
        press(R.string.action_ok)
        compose.waitUntil(20_000) { !there(R.string.invite_claimed) && !there(R.string.invite_code_label) }
        assertEquals(listOf("me.referral", "me.referral.claim", "me.referral.claim"), asked())
    }

    @Test
    fun whileInvitesAreClosedNothingOfThemIsThere() {
        open(before = { sample.setInvites(false); referrals.keep("H4WJ8NRB") }) { AppNavHost(it) }
        val links = app.appGraph.push.links
        compose.waitUntil(30_000) { there(R.string.tab_home) }
        compose.runOnUiThread { links.open(OpenTarget.Profile) }
        waitFor(R.string.home_likes)
        assertFalse(there(R.string.invite_row))
        compose.onNode(hasContentDescription(str(R.string.settings_title)) or hasText(str(R.string.settings_title)) and hasClickAction()).performSemanticsAction(SemanticsActions.OnClick)
        waitFor(R.string.settings_restore_purchases)
        assertFalse(there(R.string.invite_code_label))
        assertEquals(emptyList<String>(), asked())
        assertEquals("H4WJ8NRB", runBlocking { app.appGraph.referrals.pending() })

        // The Super Admin opens them: the row is there, and the code that waited is given.
        set(open = true)
        waitUntil { sample.referralClaimed == "H4WJ8NRB" }
        assertNull(runBlocking { app.appGraph.referrals.pending() })
    }

    @Test
    fun closedWhileThePageIsOpenItSaysSo() {
        open { InviteRoute(onBack = {}) }
        waitFor(R.string.invite_share)
        set(open = false)
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        waitFor(R.string.invite_closed)
        assertFalse(there(R.string.invite_share))
    }

    @Test
    fun theCodeOfALinkIsSavedAtTheEndOfSignUp() {
        var left = 0
        open(before = { referrals.keep("P3VZ6CEA") }) { InviteCodeStep(onDone = { left++ }) }
        waitFor(R.string.invite_claimed)
        assertEquals("P3VZ6CEA", sample.referralClaimed)
        assertEquals("their answer is not taken away before they have read it", 0, left)
        press(R.string.onboarding_continue)
        assertEquals(1, left)
    }

    @Test
    fun withoutACodeSignUpGoesOn() {
        var left = 0
        open { InviteCodeStep(onDone = { left++ }) }
        waitFor(R.string.invite_code_label)
        press(R.string.invite_code_skip)
        press(R.string.invite_code_skip)
        assertEquals("a second touch counts for nothing", 1, left)
        assertNull(sample.referralClaimed)
    }

    @Test
    fun inSignUpItselfTheQuestionComesLastAndHoldsNobodyUp() {
        open(before = { newcomer() }) { SignUp(it) }
        waitFor(R.string.invite_code_label)
        assertFalse(there(R.string.onboarding_rules_agree))
        press(R.string.invite_code_skip)
        waitFor(R.string.onboarding_rules_agree)
        // Asked once: back from the rules leads past it.
        back()
        compose.waitUntil(20_000) { !there(R.string.onboarding_rules_agree) }
        assertFalse(there(R.string.invite_code_label))
        assertEquals(AccountStatus.Onboarding, status())
        assertNull(sample.referralClaimed)
    }

    @Test
    fun inSignUpItselfTheCodeOfALinkIsSaved() {
        open(before = {
            referrals.keep("P3VZ6CEA")
            newcomer()
        }) { SignUp(it) }
        waitFor(R.string.invite_claimed)
        assertEquals("P3VZ6CEA", sample.referralClaimed)
        compose.onNodeWithText(app.resources.getString(R.string.invite_claimed_photo, "یه بوست")).assertExists("what the code brings is not said")
        press(R.string.onboarding_continue)
        waitFor(R.string.onboarding_rules_agree)
        press(R.string.onboarding_rules_agree)
        waitFor(R.string.onboarding_done_go)
        assertEquals(AccountStatus.Active, status())
        assertNull(runBlocking { app.appGraph.referrals.pending() })
    }

    @Test
    fun closedWhileTheQuestionIsInFrontSignUpGoesOn() {
        open(before = { newcomer() }) { SignUp(it) }
        waitFor(R.string.invite_code_label)
        set(open = false)
        waitFor(R.string.onboarding_rules_agree)
        assertFalse(there(R.string.invite_code_label))
        press(R.string.onboarding_rules_agree)
        waitFor(R.string.onboarding_done_go)
        assertEquals(AccountStatus.Active, status())
    }

    @Test
    fun whileInvitesAreClosedSignUpAsksForNoCode() {
        var left = 0
        open(before = { sample.setInvites(false) }) { InviteCodeStep(onDone = { left++ }) }
        waitUntil { left == 1 }
        assertEquals(emptyList<String>(), asked())
    }

    @Test
    fun closedUnderTheirHandsThePageSaysSo() {
        open { InviteRoute(onBack = {}) }
        waitFor(R.string.invite_share)
        set(open = false)
        waitFor(R.string.invite_closed)
        assertFalse(there(R.string.invite_share))
        set(open = true)
        waitFor(R.string.invite_share)
    }

    @Test
    fun theTicketLeavesThePhoneWithItsAccount() {
        val picture = File(app.cacheDir, "shared-pictures/ticket.jpg")
        open { InviteRoute(onBack = {}) }
        waitFor(R.string.invite_share)
        press(R.string.invite_share)
        waitUntil { picture.exists() && shadowOf(app).nextStartedActivity != null }
        runBlocking { app.appGraph.auth.signOut() }
        waitUntil { !picture.exists() }
    }
}
