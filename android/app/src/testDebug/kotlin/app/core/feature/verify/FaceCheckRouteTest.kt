package app.core.feature.verify

import android.Manifest
import android.app.ActivityManager
import android.app.LocaleManager
import android.app.NotificationManager
import android.os.LocaleList
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.core.app.ActivityOptionsCompat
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
import app.core.controls.ControlsHere
import app.core.controls.LocalControls
import app.core.feature.auth.Root
import app.core.i18n.LocalAppName
import app.core.model.Config as AppConfig
import app.core.model.Controls
import app.core.model.FieldEdit
import app.core.model.ProfileEvent
import app.core.model.ProfilePatch
import app.core.model.PushData
import app.core.model.RealtimeTypes
import app.core.model.Verification
import app.core.model.VerificationRefusal
import app.core.model.VerificationStatus
import app.core.net.Backend
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.push.OpenTarget
import app.core.push.PushChannels
import app.core.realtime.RealtimeHealth
import app.core.screens.TourPhotos
import app.core.ui.components.LocalVerifiedBadges
import app.core.ui.nav.AppNavHost
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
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
import java.io.File
import java.time.Duration

/**
 * The face check on the app's own graph and the sample server: the push of
 * an answer opens its page, and the camera is asked for only behind
 * «شروع», where the page has said what for; refused twice, the way is the
 * phone's settings. Nothing of it costs a start.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "fa-w411dp-h891dp-xhdpi")
class FaceCheckRouteTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()
    private val api: SampleApi get() = app.appGraph.api as SampleApi

    /** The system's question about a permission, which stands there until the test answers it. */
    private class Question : ActivityResultRegistry(), ActivityResultRegistryOwner {
        override val activityResultRegistry: ActivityResultRegistry get() = this
        val asked = mutableListOf<Any?>()
        private var code = 0

        override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
            asked += input
            code = requestCode
        }

        fun answer(given: Boolean) = dispatchResult(code, given)
    }

    private val question = Question()

    @After
    fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    /** [before]: what is on the phone already. */
    private fun open(before: AppGraph.() -> Unit = {}, content: @Composable (AppConfig) -> Unit) {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        shadowOf(app.getSystemService(ActivityManager::class.java)).setMemoryInfo(ActivityManager.MemoryInfo().apply { totalMem = 8L shl 30 })
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("fa")
        val graph = app.appGraph
        // The phone's store outlives a test: what the one before left there is not this one's.
        runBlocking { FaceMarks(graph.secureStore).clear() }
        graph.before()
        graph.config.start()
        TourPhotos.install(app)
        compose.setContent {
            val config by graph.config.config.collectAsStateWithLifecycle()
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(
                    LocalAppGraph provides graph,
                    LocalAppName provides AppBrand.appName,
                    LocalVerifiedBadges provides (config?.verification?.enabled == true),
                    LocalActivityResultRegistryOwner provides question,
                ) {
                    Surface(Modifier.fillMaxSize()) { config?.let { content(it) } }
                }
            }
        }
    }

    private fun str(@StringRes id: Int) = app.resources.getString(id)

    private fun there(@StringRes id: Int) = compose.onAllNodes(hasText(str(id)) or hasContentDescription(str(id))).fetchSemanticsNodes().isNotEmpty()

    private fun waitFor(@StringRes id: Int) = compose.waitUntil(20_000) { there(id) }

    /** Waits for something that is not on the screen; the main thread goes on meanwhile. */
    private fun until(done: () -> Boolean) = compose.waitUntil(20_000) {
        compose.waitForIdle()
        done()
    }

    private fun press(@StringRes id: Int) {
        compose.onNode(hasText(str(id)) and hasClickAction()).performClick()
        compose.waitForIdle()
    }

    /** Somebody reads the system's question about the camera and says no; [again]: it would put it once more. */
    private fun refuse(again: Boolean) {
        shadowOf(compose.activity.packageManager).setShouldShowRequestPermissionRationale(Manifest.permission.CAMERA, again)
        SystemClock.sleep(FaceCheckModel.NOT_SHOWN_MS + 50)
        compose.runOnUiThread { question.answer(given = false) }
        compose.waitForIdle()
    }

    @Test
    fun theCameraIsAskedForBehindTheStartAndRefusedTwiceTheWayIsTheSettings() {
        val left = mutableListOf<String>()
        open { FaceCheckRoute(onBack = { left += "back" }, onPhotos = { left += "photos" }) }
        waitFor(R.string.verify_start)
        assertEquals("not before they know what for", emptyList<Any?>(), question.asked)

        press(R.string.verify_start)
        press(R.string.verify_start)
        SystemClock.sleep(1_000)
        press(R.string.verify_start)
        assertEquals("a phone that takes its time to show it, and a finger that does not wait", 1, question.asked.size)
        refuse(again = true)
        waitFor(R.string.verify_camera_asks)
        press(R.string.verify_camera_allow)
        refuse(again = false)
        waitFor(R.string.verify_camera_refused)
        assertEquals("the camera and nothing else", List<Any?>(2) { Manifest.permission.CAMERA }, question.asked)
        press(R.string.action_open_settings)
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, shadowOf(app).nextStartedActivity.action)

        // Allowed there: coming back goes on by itself, and not to the page that asks.
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitUntil(20_000) { !there(R.string.verify_camera_refused) }
        assertFalse(there(R.string.verify_start))

        assertTrue(left.isEmpty())
        assertFalse("none of it costs one of the day's three", "me.verification.start" in api.requestLog)
    }

    /** Waits for the words of [id], while the time of the page's own waits goes by: the count, the movements. */
    private fun watch(@StringRes id: Int) = compose.waitUntil(20_000) {
        there(id).also { if (!it) shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(500)) }
    }

    @Test
    fun aPermissionThatWasGivenForOneTimeIsAskedForAgainAtTheNextFilm() {
        val camera = FakeCamera()
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        open { FaceCheckRoute(onBack = {}, onPhotos = {}, camera = { _, _ -> camera }) }
        film()
        assertEquals(1, camera.films.size)
        assertEquals("it was there already", emptyList<Any?>(), question.asked)

        // «Only this time» is over, and the person wants another film.
        shadowOf(app).denyPermissions(Manifest.permission.CAMERA)
        press(R.string.verify_retake)
        assertEquals("nobody waits for a picture that cannot come", listOf<Any?>(Manifest.permission.CAMERA), question.asked)
        refuse(again = true)
        waitFor(R.string.verify_camera_asks)

        press(R.string.verify_camera_allow)
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        compose.runOnUiThread { question.answer(given = true) }
        compose.waitForIdle()
        press(R.string.verify_ready)
        watch(R.string.verify_look_title)
        assertEquals(2, camera.films.size)
        assertEquals("both films show the movements of the one start", 1, api.requestLog.count { it == "me.verification.start" })
    }

    /** To the camera, and through the first film. */
    private fun film() {
        waitFor(R.string.verify_start)
        press(R.string.verify_start)
        press(R.string.verify_ready)
        watch(R.string.verify_look_title)
    }

    private fun films() = File(app.cacheDir, FaceClips.FOLDER).list().orEmpty().toList()

    @Test
    fun theSuperLikeThatCameWithTheYesCountsAtOnce() {
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        open(before = { this@FaceCheckRouteTest.api.faceCheck.decideAfter = Duration.ZERO }) { FaceCheckRoute(onBack = {}, onPhotos = {}, camera = { _, _ -> FakeCamera() }) }
        film()
        press(R.string.verify_send)
        waitFor(R.string.verify_sent_title)
        assertFalse("nothing to count yet", "me.entitlements" in api.requestLog)
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        waitFor(R.string.verify_yes_gift)
        until { "me.entitlements" in api.requestLog }
    }

    @Test
    fun whoWaitsOnThePageSeesTheAnswerComeByItself() {
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        open(before = { this@FaceCheckRouteTest.api.faceCheck.decideAfter = Duration.ZERO }) { FaceCheckRoute(onBack = {}, onPhotos = {}, camera = { _, _ -> FakeCamera() }) }
        film()
        press(R.string.verify_send)
        waitFor(R.string.verify_sent_title)
        val live = app.appGraph.realtime
        live.setAccount(SampleData.ME)
        live.setForeground(true)
        until { live.health.value == RealtimeHealth.CONNECTED }
        api.channel.publish(RealtimeTypes.PROFILE, "answer", ProfileEvent.serializer(), ProfileEvent(verification = VerificationStatus.Verified))
        waitFor(R.string.verify_yes_line)
        live.setForeground(false)
    }

    @Test
    fun aSignOutLeavesNothingOfItOnThePhone() {
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        open(before = { runBlocking { FaceMarks(secureStore).setLaterAt(clock.nowMillis()) } }) { FaceCheckRoute(onBack = {}, onPhotos = {}, camera = { _, _ -> FakeCamera() }) }
        film()
        assertEquals(1, films().size)
        val graph = app.appGraph
        graph.appScope.launch { graph.auth.signOut() }
        until { graph.auth.root.value == Root.SignIn }
        until { films().isEmpty() }
        assertNull(runBlocking { FaceMarks(graph.secureStore).laterAt() })
        assertNull(graph.faceCheck.said.value)
    }

    @Test
    fun leavingTheAppCutsTheFilmAndThePageSaysSo() {
        val camera = FakeCamera()
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        open { FaceCheckRoute(onBack = {}, onPhotos = {}, camera = { _, _ -> camera }) }
        waitFor(R.string.verify_start)
        press(R.string.verify_start)
        press(R.string.verify_ready)
        compose.waitUntil(20_000) { camera.films.isNotEmpty().also { if (!it) shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(500)) } }
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        waitFor(R.string.verify_trouble_cut)
        assertEquals("nothing of it is kept", emptyList<String>(), films())

        // The movements are still theirs: another film costs nothing.
        press(R.string.verify_ready)
        watch(R.string.verify_look_title)
        assertEquals(1, api.requestLog.count { it == "me.verification.start" })
    }

    @Test
    fun switchedOffInTheMiddleThePageSaysSoAtOnce() {
        var inUse by mutableStateOf(true)
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        open {
            CompositionLocalProvider(LocalVerifiedBadges provides inUse) { FaceCheckRoute(onBack = {}, onPhotos = {}, camera = { _, _ -> FakeCamera() }) }
        }
        film()
        inUse = false
        waitFor(R.string.verify_other_line)
        compose.waitUntil(5_000) { !there(R.string.verify_send) }
        assertEquals("nobody would look at the film", emptyList<String>(), films())
    }

    @Test
    fun switchedOffInThePanelNothingOfItIsLeft() {
        open { AppNavHost(it) }
        val links = app.appGraph.push.links
        compose.waitUntil(30_000) { there(R.string.tab_home) }
        compose.runOnUiThread { links.open(OpenTarget.Profile) }
        waitFor(R.string.verify_badge_get)
        runBlocking {
            api.setFaceCheck(false)
            app.appGraph.config.refresh()
        }
        compose.waitUntil(10_000) { !there(R.string.verify_badge_get) }
        val asked = api.requestLog.count { it.startsWith("me.verification") }

        // An answer's notification from before, tapped only now: the own profile, as if there had never been one.
        compose.runOnUiThread { links.open(OpenTarget.FaceCheck) }
        compose.waitUntil(10_000) { links.pending.value == null }
        compose.waitForIdle()
        assertTrue(there(R.string.tab_home))
        assertFalse(there(R.string.verify_title))
        assertEquals("and nothing is asked", asked, api.requestLog.count { it.startsWith("me.verification") })
    }

    @Test
    fun aSwitchThatOnlyTheServerKnowsOfYetIsHeardOfAtOnce() {
        open { AppNavHost(it) }
        val links = app.appGraph.push.links
        compose.waitUntil(30_000) { there(R.string.tab_home) }
        compose.runOnUiThread { links.open(OpenTarget.Profile) }
        waitFor(R.string.verify_badge_get)
        runBlocking { api.setFaceCheck(false) }
        compose.runOnUiThread { links.open(OpenTarget.FaceCheck) }
        waitFor(R.string.verify_other_line)
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        // The refusal made the phone read again what is on: the badge's empty place goes too.
        compose.waitUntil(20_000) { !there(R.string.verify_other_line) && there(R.string.tab_home) && !there(R.string.verify_badge_get) }
    }

    @Test
    fun sentAwayFromHomeItIsRememberedOnThePhone() {
        // A page that says all there is to say: the face check is the next thing to do.
        val full: AppGraph.() -> Unit = {
            val fields = SampleData.config("bazaar", "fa", 1).catalog.fields.filterNot { it.sensitive }
            runBlocking { this@FaceCheckRouteTest.api.updateProfile(ProfilePatch(fields = fields.map { FieldEdit(it.id, option = it.options.firstOrNull()?.id, number = it.min) })) }
        }
        open(before = full) { AppNavHost(it) }
        compose.waitUntil(30_000) { there(R.string.tab_home) }
        compose.runOnUiThread { app.appGraph.push.links.open(OpenTarget.Profile) }
        waitFor(R.string.verify_home_line)
        compose.onNodeWithContentDescription(str(R.string.verify_home_later)).performClick()
        compose.waitUntil(10_000) { !there(R.string.verify_home_line) }
        until { app.appGraph.faceCheck.kept.value?.putOff(app.appGraph.clock.nowMillis(), days = 1) == true }
        assertEquals("and it costs nothing", 0, api.requestLog.count { it == "me.verification.start" })
    }

    /** What the control center says. */
    private fun said(vararg values: Pair<String, JsonPrimitive>) = ControlsHere(Controls(JsonObject(values.toMap())))

    @Test
    fun theControlCenterSaysHowLongAMovementTakes() {
        val camera = FakeCamera()
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        open {
            CompositionLocalProvider(LocalControls provides said("verify.seconds" to JsonPrimitive(5))) {
                FaceCheckRoute(onBack = {}, onPhotos = {}, camera = { _, _ -> camera })
            }
        }
        film()
        assertEquals("two movements and the end", listOf(10_000 + FaceCheckModel.TAIL_MS), camera.films)
    }

    @Test
    fun theControlCenterSaysWhetherHomeOffersItAndHowSoonAgain() {
        var here by mutableStateOf(said("verify.home_days" to JsonPrimitive(7)))
        var offer: FaceOffer? = FaceOffer.Soon
        val threeDaysAgo: AppGraph.() -> Unit = { runBlocking { FaceMarks(secureStore).setLaterAt(clock.nowMillis() - Duration.ofDays(3).toMillis()) } }
        open(before = threeDaysAgo) {
            CompositionLocalProvider(LocalControls provides here) { offer = rememberFaceOffer(FaceApi.ownProfile()) }
        }
        compose.waitUntil(5_000) { app.appGraph.faceCheck.kept.value != null }
        compose.waitForIdle()
        assertNull("sent away three days ago, and back after seven", offer)
        here = said("verify.home_days" to JsonPrimitive(2))
        compose.waitForIdle()
        assertEquals("back after two", FaceOffer.Try, offer)
        here = said("verify.home_days" to JsonPrimitive(2), "verify.home" to JsonPrimitive(false))
        compose.waitForIdle()
        assertNull("not on Home at all", offer)
    }

    @Test
    fun theNotificationOfAnAnswerGoesOnceItsPageIsOpen() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        PushChannels.ensure(app)
        val posted = shadowOf(app.getSystemService(NotificationManager::class.java))
        open(
            before = {
                push.notifications.show(PushData.VerificationResult, "Your review is ready", "Open it.")
                assertEquals(1, posted.activeNotifications.size)
            },
        ) { FaceCheckRoute(onBack = {}, onPhotos = {}) }
        waitFor(R.string.verify_start)
        assertEquals(0, posted.activeNotifications.size)
    }

    @Test
    fun homeReadsWhatThisPhoneKnowsWithThePageAndNotAfterTheProfile() {
        open { rememberFaceOffer(profile = null) }
        // Read only once the profile is there, the strip would come in after it and push the page down.
        compose.waitUntil(5_000) { app.appGraph.faceCheck.kept.value != null }
    }

    @Test
    fun puttingItOffLeavesAndIsRemembered() {
        val left = mutableListOf<String>()
        open { FaceCheckRoute(onBack = { left += "back" }, onPhotos = {}) }
        waitFor(R.string.verify_later)
        press(R.string.verify_later)
        assertEquals(listOf("back"), left)
        val own = app.appGraph.faceCheck
        until { own.kept.value?.putOff(app.appGraph.clock.nowMillis(), days = 1) == true }
    }

    @Test
    fun theBadgesEmptyPlaceOnHomeLeadsToIt() {
        open { AppNavHost(it) }
        compose.waitUntil(30_000) { there(R.string.tab_home) }
        compose.runOnUiThread { app.appGraph.push.links.open(OpenTarget.Profile) }
        waitFor(R.string.verify_badge_get)
        compose.onNodeWithContentDescription(str(R.string.verify_badge_get)).performClick()
        waitFor(R.string.verify_start)
    }

    @Test
    fun theEditorAndThePageLeadToEachOtherWithoutPilingUp() {
        val words = "این عکس شبیه خودت نیست."
        open(before = { this@FaceCheckRouteTest.api.faceCheck.put(Verification(VerificationStatus.Refused, reason = VerificationRefusal.NotSamePerson, reasonText = words)) }) { AppNavHost(it) }
        compose.waitUntil(30_000) { there(R.string.tab_home) }
        compose.runOnUiThread { app.appGraph.push.links.open(OpenTarget.FaceCheck) }
        waitFor(R.string.verify_help_photo)
        press(R.string.verify_help_photo)
        waitFor(R.string.edit_photos)
        // The card under the photos says the same no, and leads back.
        val card = hasText(words) and hasClickAction() and hasText(str(R.string.verify_retake))
        compose.waitUntil(20_000) { !there(R.string.verify_help_photo) && compose.onAllNodes(card).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(card).performScrollTo().performClick()
        waitFor(R.string.verify_help_photo)
        compose.waitUntil(10_000) { !there(R.string.edit_photos) }
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitUntil(10_000) { !there(R.string.verify_help_photo) }
        assertFalse("one step back is the app, not the editor again", there(R.string.edit_photos))
        assertTrue(there(R.string.tab_home))
    }

    @Test
    fun theAnswersPushOpensThePageAndBackIsTheAppBehindIt() {
        open { AppNavHost(it) }
        compose.waitUntil(30_000) { there(R.string.tab_home) }
        compose.runOnUiThread { app.appGraph.push.links.open(OpenTarget.FaceCheck) }
        waitFor(R.string.verify_start)
        assertTrue(there(R.string.verify_private))
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitUntil(10_000) { !there(R.string.verify_start) }
        assertNull("taken once", app.appGraph.push.links.pending.value)
    }
}
