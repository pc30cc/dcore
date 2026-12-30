package app.core.push.news

import android.Manifest
import android.app.LocaleManager
import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.LocaleList
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.R
import app.core.i18n.AppLanguage
import app.core.i18n.AppLocales
import app.core.i18n.brandString
import app.core.model.NewsConfig
import app.core.push.PushChannels
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController

/**
 * «همیشه خبرم کن» as the phone sees it: when the service that keeps the quiet
 * connection stands and when it goes, what comes back after a restart, and
 * how little its notification shows.
 */
@RunWith(AndroidJUnit4::class)
class LiveNewsTest {

    private val app = ApplicationProvider.getApplicationContext<CoreApp>()
    private val memory = NewsMemory.of(app)
    private val manager = app.getSystemService(NotificationManager::class.java)
    private var service: ServiceController<NewsConnectionService>? = null

    /** Somebody is signed in, the panel allows it, and the person chose it (or not). */
    private fun given(always: Boolean = true, live: Boolean = true, signedIn: Boolean = true) {
        memory.config = NewsConfig(enabled = true, checkMinutes = 15, live = live)
        memory.signedIn = signedIn
        memory.always = always
    }

    /** The service as Android would start it for the app. */
    private fun started(action: String? = null): NewsConnectionService {
        val controller = Robolectric.buildService(NewsConnectionService::class.java, Intent(action)).create()
        service = controller
        controller.startCommand(0, 1)
        shadowOf(Looper.getMainLooper()).idle()
        return controller.get()
    }

    private val startedService get() = shadowOf(app).nextStartedService?.component
    private val stoppedService get() = shadowOf(app).nextStoppedService?.component
    private val connection = ComponentName(app, NewsConnectionService::class.java)

    private fun eventually(what: String, holds: () -> Boolean) {
        val end = System.nanoTime() + 5_000_000_000
        while (!holds()) {
            assertTrue(what, System.nanoTime() < end)
            Thread.sleep(20)
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    @After
    fun leaveNothingRunning() {
        service?.destroy()
        LiveNews.running = false
    }

    @Test
    fun theManifestDeclaresItForWhatItIs() {
        val packages = app.packageManager
        val info = packages.getServiceInfo(connection, 0)
        assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE, info.foregroundServiceType)
        assertFalse(info.exported)
        for (action in listOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED)) {
            val receivers = packages.queryBroadcastReceivers(Intent(action).setPackage(app.packageName), 0).map { it.activityInfo }
            val ours = receivers.single { it.name == NewsStartReceiver::class.java.name }
            assertFalse(action, ours.exported)
        }
    }

    @Test
    fun thePhoneIsAskedToLeaveItOutOfItsBatterySaver() {
        val phone = shadowOf(app.getSystemService(PowerManager::class.java))
        assertTrue(LiveNews.mayBeEnded(app))
        // Without this line in the manifest the phone would show nothing, and say nothing.
        @Suppress("DEPRECATION")
        val asked = app.packageManager.getPackageInfo(app.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions.orEmpty()
        assertTrue(Manifest.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS in asked)
        LiveNews.askToBeSpared(app)
        val question = shadowOf(app).nextStartedActivity
        assertEquals(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, question.action)
        assertEquals("package:${app.packageName}", question.dataString)
        assertNull("one page, not all of them", shadowOf(app).nextStartedActivity)

        phone.setIgnoringBatteryOptimizations(app.packageName, true)
        assertFalse(LiveNews.mayBeEnded(app))
    }

    @Test
    fun itsNotificationIsSilentAndNeverOnALockedScreen() {
        given()
        val shown = shadowOf(started()).lastForegroundNotification
        assertEquals(Notification.VISIBILITY_SECRET, shown.visibility)
        assertEquals(PushChannels.CONNECTION, shown.channelId)
        assertTrue(shown.flags and Notification.FLAG_ONGOING_EVENT != 0)
        assertEquals("one button: off", 1, shown.actions.size)

        val channel = manager.getNotificationChannel(PushChannels.CONNECTION)
        assertEquals(NotificationManager.IMPORTANCE_LOW, channel.importance)
        assertEquals(Notification.VISIBILITY_SECRET, channel.lockscreenVisibility)
        assertNull(channel.sound)
        assertFalse(channel.shouldVibrate())
        assertFalse(channel.canShowBadge())
    }

    @Test
    fun itsNotificationSaysNothingOfAnybody() {
        given()
        val shown = shadowOf(started()).lastForegroundNotification
        val words = AppLocales.wrap(app)
        // The two sentences of the app itself, and no third one: no name, no count, no news.
        assertEquals(words.brandString(R.string.push_live_title), shown.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals(words.brandString(R.string.push_live_body), shown.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        assertNull(shown.extras.getCharSequence(Notification.EXTRA_SUB_TEXT))
        assertNull(shown.extras.getCharSequence(Notification.EXTRA_BIG_TEXT))
        assertEquals(0, shown.number)
    }

    /** It may stand for weeks: it speaks the language the app is in, not the one the app was in when it was turned on. */
    @Test
    fun itsNotificationFollowsTheAppsLanguage() {
        given()
        val stands = started()
        fun title() = shadowOf(stands).lastForegroundNotification.extras.getCharSequence(Notification.EXTRA_TITLE).toString()
        val before = title()
        LiveNews.start(app)
        assertNull("it stands, and has nothing to say anew", startedService)

        val other = AppLanguage.entries.first { it != AppLocales.current(app) }
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags(other.tag)
        RuntimeEnvironment.setQualifiers("+${other.tag}")
        LiveNews.start(app)
        assertEquals("the app was opened again", connection, startedService)
        stands.onStartCommand(Intent(), 0, 2)
        assertNotEquals(before, title())
        assertEquals(app.brandString(R.string.push_live_title), title())
        LiveNews.start(app)
        assertNull(startedService)
    }

    @Test
    fun aPhoneThatNeverKeptOneHasNoSuchChannel() {
        PushChannels.ensure(app)
        assertNull(manager.getNotificationChannel(PushChannels.CONNECTION))
    }

    @Test
    fun itStaysWhileItIsWanted() {
        given()
        val stands = started()
        Thread.sleep(300)
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue(LiveNews.running)
        assertFalse(shadowOf(stands).isStoppedBySelf)
        assertNull(stoppedService)
    }

    @Test
    fun startedWithoutTheChoiceItGoesByItself() {
        given(always = false)
        val stands = started()
        eventually("it should have gone") { shadowOf(stands).isStoppedBySelf }
    }

    @Test
    fun theButtonOnTheNotificationTurnsTheChoiceOff() {
        given()
        started()
        service!!.get().onStartCommand(Intent(NewsConnectionService.ACTION_OFF), 0, 2)
        shadowOf(Looper.getMainLooper()).idle()
        assertFalse(memory.always)
        assertEquals(connection, stoppedService)
        // The phone still asks now and then.
        assertNotNull(memory.config.takeIf { it.enabled })
    }

    @Test
    fun signingOutEndsItAndForgetsTheChoice() {
        given()
        started()
        runBlocking { app.graph.push.news.signedOut() }
        assertFalse(memory.always)
        assertEquals(connection, stoppedService)
    }

    /** The one that was told to go may still stand for a moment; the choice made in that moment gets one that stays. */
    @Test
    fun turnedOffAndOnAgainAtOnceAnotherOneStarts() {
        given()
        started()
        val news = app.graph.push.news
        runBlocking { news.choose(always = false) }
        assertEquals(connection, stoppedService)
        assertNull(startedService)
        runBlocking { news.choose(always = true) }
        assertEquals(connection, startedService)
    }

    @Test
    fun thePanelsSwitchEndsItAndTheChoiceWaits() {
        given()
        started()
        runBlocking { app.graph.push.news.configured(memory.config.copy(live = false)) }
        assertTrue(memory.always)
        assertEquals(connection, stoppedService)
    }

    @Test
    fun theStartOfThePhoneAndAnUpdateBringItBack() {
        for (action in listOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED)) {
            given()
            NewsStartReceiver().onReceive(app, Intent(action))
            assertEquals(action, connection, startedService)
        }
    }

    @Test
    fun withoutTheChoiceTheStartOfThePhoneDoesNothing() {
        val boot = Intent(Intent.ACTION_BOOT_COMPLETED)
        given(always = false)
        NewsStartReceiver().onReceive(app, boot)
        assertNull("not chosen", startedService)
        given(live = false)
        NewsStartReceiver().onReceive(app, boot)
        assertNull("closed by the panel", startedService)
        given(signedIn = false)
        NewsStartReceiver().onReceive(app, boot)
        assertNull("nobody is signed in", startedService)
        given()
        NewsStartReceiver().onReceive(app, Intent(Intent.ACTION_USER_PRESENT))
        assertNull("another word of the phone's", startedService)
    }
}
