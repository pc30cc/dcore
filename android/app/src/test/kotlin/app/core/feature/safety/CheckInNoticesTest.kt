package app.core.feature.safety

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.push.OpenTarget
import app.core.push.OpenTargets
import app.core.push.PushChannels
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf

/**
 * A date's check-in on the shade: on its own channel, the person met named
 * only behind the lock screen, its tap opening the safety page and «I'm OK»
 * clearing it.
 */
@RunWith(AndroidJUnit4::class)
class CheckInNoticesTest {

    @Test
    fun theCheckInIsPrivateOpensTheSafetyPageAndOkClearsIt() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        PushChannels.ensure(app)
        CheckInNotices.show(app, CheckIn("c1", "Sara", 0))
        val manager = app.getSystemService(NotificationManager::class.java)
        val posted = shadowOf(manager).activeNotifications.single()
        assertEquals("safety:c1", posted.tag)
        val notification = posted.notification
        assertEquals(PushChannels.SAFETY, notification.channelId)
        assertTrue(notification.extras.getCharSequence(Notification.EXTRA_TITLE).toString().contains("Sara"))
        assertEquals(Notification.VISIBILITY_PRIVATE, notification.visibility)
        val public = notification.publicVersion
        assertFalse(public.extras.getCharSequence(Notification.EXTRA_TITLE).toString().contains("Sara"))
        assertFalse(public.extras.getCharSequence(Notification.EXTRA_TEXT).toString().contains("Sara"))

        assertEquals(OpenTarget.Safety, OpenTargets.fromIntent(shadowOf(notification.contentIntent).savedIntent))

        val ok = shadowOf(notification.actions.single().actionIntent).savedIntent
        SafetyActionReceiver().onReceive(app, ok)
        assertTrue(shadowOf(manager).activeNotifications.isEmpty())
    }

    @Test
    fun withoutThePermissionNothingIsPosted() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        PushChannels.ensure(app)
        CheckInNotices.show(app, CheckIn("c1", "Sara", 0))
        assertTrue(shadowOf(app.getSystemService(NotificationManager::class.java)).activeNotifications.isEmpty())
    }
}
