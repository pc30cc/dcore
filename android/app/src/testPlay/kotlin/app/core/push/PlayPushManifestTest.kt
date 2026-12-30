package app.core.push

import android.app.Application
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.push.news.LiveNews
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The Play build keeps Play services' resolution screen, which its own FCM
 * errors may open, and has nothing of the quiet connection that phones
 * without them can keep open in the other build.
 */
@RunWith(AndroidJUnit4::class)
class PlayPushManifestTest {

    private val app = ApplicationProvider.getApplicationContext<Application>()

    @Test
    fun theResolutionScreenIsKept() {
        @Suppress("DEPRECATION")
        val activities = app.packageManager.getPackageInfo(app.packageName, PackageManager.GET_ACTIVITIES).activities.orEmpty().map { it.name }
        assertTrue(activities.toString(), activities.any { it == "com.google.android.gms.common.api.GoogleApiActivity" })
    }

    @Test
    fun nothingKeepsAConnectionOpen() {
        @Suppress("DEPRECATION")
        val info = app.packageManager.getPackageInfo(app.packageName, PackageManager.GET_PERMISSIONS or PackageManager.GET_SERVICES)
        val asked = info.requestedPermissions.orEmpty()
        assertFalse(LiveNews.OFFERED)
        assertFalse("android.permission.FOREGROUND_SERVICE_SPECIAL_USE" in asked)
        assertFalse("android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" in asked)
        assertTrue(info.services.orEmpty().none { it.foregroundServiceType and ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE != 0 })
    }
}
