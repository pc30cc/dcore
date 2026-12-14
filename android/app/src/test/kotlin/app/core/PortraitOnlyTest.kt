package app.core

import android.content.Context
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** The app never turns sideways: every activity of its own, in the merged manifest, is portrait. */
@RunWith(AndroidJUnit4::class)
class PortraitOnlyTest {

    @Test
    fun everyActivityOfTheAppIsPortrait() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val activities = context.packageManager
            .getPackageInfo(context.packageName, PackageManager.GET_ACTIVITIES)
            .activities.orEmpty()
            .filter { it.name.startsWith("app.core.") }
        assertTrue("the app declares its activities", activities.isNotEmpty())
        for (activity in activities) {
            assertEquals(activity.name, ActivityInfo.SCREEN_ORIENTATION_PORTRAIT, activity.screenOrientation)
        }
    }
}
