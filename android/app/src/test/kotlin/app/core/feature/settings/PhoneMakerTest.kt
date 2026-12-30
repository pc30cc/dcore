package app.core.feature.settings

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.provider.Settings
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf

/** The guides for phones that close apps by themselves: whose phone it is, what its owner calls it, and a button that always leads somewhere. */
@RunWith(AndroidJUnit4::class)
class PhoneMakerTest {

    private val context get() = ApplicationProvider.getApplicationContext<Application>()
    private val phone get() = shadowOf(context)

    @Test
    fun aPhoneIsKnownByItsMakerOrItsBrand() {
        assertEquals(PhoneMaker.Xiaomi, PhoneMaker.of("Xiaomi", "Redmi"))
        assertEquals(PhoneMaker.Xiaomi, PhoneMaker.of("Xiaomi", "POCO"))
        assertEquals(PhoneMaker.Huawei, PhoneMaker.of("HUAWEI", "HUAWEI"))
        assertEquals(PhoneMaker.Huawei, PhoneMaker.of("HONOR", "HONOR"))
        assertEquals(PhoneMaker.Oppo, PhoneMaker.of("OPPO", "OPPO"))
        assertEquals(PhoneMaker.Oppo, PhoneMaker.of("realme", "realme"))
        assertEquals(PhoneMaker.Oppo, PhoneMaker.of("OnePlus", "OnePlus"))
        assertEquals(PhoneMaker.Vivo, PhoneMaker.of("vivo", "iQOO"))
        assertEquals(PhoneMaker.Samsung, PhoneMaker.of("samsung", "samsung"))
    }

    @Test
    fun aPhoneThatLeavesAppsAloneHasNoGuide() {
        assertNull(PhoneMaker.of("Google", "google"))
        assertNull(PhoneMaker.of("motorola", "motorola"))
        assertNull(PhoneMaker.of("", ""))
    }

    @Test
    fun aBrandOfTheHouseIsCalledByItsOwnName() {
        assertEquals(R.string.phone_guide_xiaomi, PhoneMaker.Xiaomi.calls("Xiaomi", "Redmi"))
        assertEquals(R.string.phone_guide_huawei, PhoneMaker.Huawei.calls("HUAWEI", "HUAWEI"))
        assertEquals(R.string.phone_guide_honor, PhoneMaker.Huawei.calls("HUAWEI", "HONOR"))
        assertEquals(R.string.phone_guide_oppo, PhoneMaker.Oppo.calls("OPPO", "OPPO"))
        assertEquals(R.string.phone_guide_realme, PhoneMaker.Oppo.calls("realme", "realme"))
        assertEquals(R.string.phone_guide_oneplus, PhoneMaker.Oppo.calls("OnePlus", "OnePlus"))
    }

    @Test
    fun everyGuideIsShort() {
        for (maker in PhoneMaker.entries) assertTrue("$maker", maker.steps.size in 2..3 && maker.pages.isNotEmpty())
    }

    @Test
    fun theButtonOpensThePageThePhoneHas() {
        phone.checkActivities(true)
        // The second of the pages this maker's phones are known to have.
        val page = PhoneMaker.Samsung.pages[1].let { (owner, name) -> ComponentName(owner, name) }
        shadowOf(context.packageManager).run {
            addActivityIfNotPresent(page)
            addIntentFilterForActivity(page, IntentFilter("any"))
        }
        openPhonePage(context, PhoneMaker.Samsung)
        assertEquals(page, phone.nextStartedActivity.component)
    }

    @Test
    fun theMakersThatWantToBeAskedByNameAre() {
        @Suppress("DEPRECATION")
        val named = context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS).requestedPermissions.orEmpty()
        for (own in listOf("com.huawei.permission.external_app_settings.USE_COMPONENT", "oppo.permission.OPPO_COMPONENT_SAFE")) assertTrue(own, own in named)
    }

    @Test
    fun withoutOneItOpensTheAppsOwnPage() {
        phone.checkActivities(true)
        val own = ComponentName("com.android.settings", "com.android.settings.AppDetails")
        shadowOf(context.packageManager).run {
            addActivityIfNotPresent(own)
            addIntentFilterForActivity(
                own,
                IntentFilter(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    addDataScheme("package")
                    addCategory(Intent.CATEGORY_DEFAULT)
                },
            )
        }
        openPhonePage(context, PhoneMaker.Huawei)
        val opened = phone.nextStartedActivity
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, opened.action)
        assertEquals("package:${context.packageName}", opened.dataString)
        assertNull(phone.nextStartedActivity)
    }

    @Test
    fun aPhoneWithNeitherIsLeftAsItIs() {
        phone.checkActivities(true)
        openPhonePage(context, PhoneMaker.Vivo)
    }
}
