package app.core.feature.call

import android.app.Application
import android.media.AudioManager
import android.os.Build
import android.os.Looper
import android.os.Vibrator
import android.os.VibratorManager
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.model.CallKind
import app.core.push.CallRing
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import java.time.Duration

/**
 * A ring no notification can carry (the app's notifications off) still
 * reaches somebody looking at the app: the ring screen opens there and the
 * phone rings and buzzes, by its ringer mode, until the ring comes down.
 */
@RunWith(AndroidJUnit4::class)
class InAppRingTest {

    private val context = ApplicationProvider.getApplicationContext<Application>()

    private val ring = CallRing(
        callId = "9001",
        conversationId = "500",
        kind = CallKind.Audio,
        peerName = "Negar",
        peerPhotoUrl = null,
        expiresAt = at(45_000),
    )

    private class Paths(var canNotify: Boolean, var inFront: Boolean) {
        val notified = mutableListOf<CallRing>()
        val opened = mutableListOf<CallRing>()
        val presenter = RingPresenter(
            canNotify = { canNotify },
            notify = { notified += it; true },
            openInApp = { if (inFront) opened += it; inFront },
        )
    }

    @Test
    fun withNotificationsTheRingIsTheNotificationAlone() = runTest {
        val paths = Paths(canNotify = true, inFront = true)
        assertTrue(paths.presenter.show(ring))
        assertEquals(listOf(ring), paths.notified)
        assertTrue("the app in front does not open a second ring", paths.opened.isEmpty())
    }

    @Test
    fun withoutNotificationsTheAppInFrontRingsItself() = runTest {
        val paths = Paths(canNotify = false, inFront = true)
        assertTrue(paths.presenter.show(ring))
        assertEquals(listOf(ring), paths.opened)
        assertTrue(paths.notified.isEmpty())
    }

    @Test
    fun withoutNotificationsAndTheAppBehindNothingRings() = runTest {
        val paths = Paths(canNotify = false, inFront = false)
        assertFalse("not shown: the router forgets it, so a later copy may still ring", paths.presenter.show(ring))
        assertTrue(paths.notified.isEmpty())
    }

    private val vibrator: Vibrator
        get() = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            context.getSystemService(VibratorManager::class.java).defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Vibrator::class.java)
        }

    private fun ringerMode(mode: Int) {
        context.getSystemService(AudioManager::class.java).ringerMode = mode
    }

    @Test
    fun itBuzzesOnVibrateAndStopsWhenTheRingComesDown() {
        ringerMode(AudioManager.RINGER_MODE_VIBRATE)
        val ringer = InAppRinger(context)
        ringer.start("9001", forMillis = 45_000)
        assertEquals("9001", ringer.ringing)
        assertTrue(shadowOf(vibrator).isVibrating)
        // Another call's stop leaves this ring alone.
        ringer.stop("9002")
        assertEquals("9001", ringer.ringing)
        assertTrue(shadowOf(vibrator).isVibrating)
        ringer.stop("9001")
        assertNull(ringer.ringing)
        assertFalse(shadowOf(vibrator).isVibrating)
    }

    @Test
    fun aSilencedPhoneDoesNotBuzz() {
        ringerMode(AudioManager.RINGER_MODE_SILENT)
        val ringer = InAppRinger(context)
        ringer.start("9001", forMillis = 45_000)
        assertEquals("9001", ringer.ringing)
        assertFalse(shadowOf(vibrator).isVibrating)
        ringer.stop("9001")
    }

    @Test
    fun itStopsByItselfWhenTheRingRunsOut() {
        ringerMode(AudioManager.RINGER_MODE_VIBRATE)
        val ringer = InAppRinger(context)
        ringer.start("9001", forMillis = 45_000)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(44_000))
        assertEquals("9001", ringer.ringing)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(1_500))
        assertNull(ringer.ringing)
        assertFalse(shadowOf(vibrator).isVibrating)
    }

    @Test
    fun aRingAlreadyOverDoesNotStart() {
        val ringer = InAppRinger(context)
        ringer.start("9001", forMillis = 0)
        assertNull(ringer.ringing)
    }
}
