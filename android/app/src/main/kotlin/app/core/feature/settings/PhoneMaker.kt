package app.core.feature.settings

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.annotation.StringRes
import app.core.R

/** One thing to do on the phone, in [words], and what the phone calls it when it speaks English while the app does not. */
internal class PhoneStep(@param:StringRes val words: Int, val inEnglish: String? = null)

private val Lock = PhoneStep(R.string.phone_guide_lock)

/**
 * The phones that end an app nobody looks at, whatever Android allows it: how
 * the owner of one lets this app be, in the phone's own words ([steps]), and
 * the page of the phone where that is done ([pages]: it has moved from one
 * version to the next, so each place it was at is tried in turn).
 */
internal enum class PhoneMaker(
    private val made: Set<String>,
    val steps: List<PhoneStep>,
    internal val pages: List<Pair<String, String>>,
) {
    Xiaomi(
        setOf("xiaomi", "redmi", "poco", "blackshark"),
        listOf(PhoneStep(R.string.phone_guide_xiaomi_start, "Autostart"), PhoneStep(R.string.phone_guide_xiaomi_battery, "Battery saver › No restrictions"), Lock),
        listOf("com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity"),
    ),
    Huawei(
        setOf("huawei", "honor"),
        listOf(PhoneStep(R.string.phone_guide_huawei_launch, "App launch › Manage automatically"), PhoneStep(R.string.phone_guide_huawei_all), Lock),
        listOf("com.huawei.systemmanager", "com.hihonor.systemmanager").flatMap { system ->
            listOf(
                system to "$system.startupmgr.ui.StartupNormalAppListActivity",
                system to "$system.appcontrol.activity.StartupAppControlActivity",
                system to "$system.optimize.process.ProtectActivity",
            )
        },
    ),
    Oppo(
        setOf("oppo", "realme", "oneplus"),
        listOf(PhoneStep(R.string.phone_guide_oppo_start, "Auto launch"), PhoneStep(R.string.phone_guide_oppo_battery, "Battery usage › Allow background activity"), Lock),
        listOf(
            "com.coloros.safecenter" to "com.coloros.safecenter.startupapp.StartupAppListActivity",
            "com.coloros.safecenter" to "com.coloros.safecenter.permission.startup.StartupAppListActivity",
            "com.oplus.safecenter" to "com.oplus.safecenter.startupapp.StartupAppListActivity",
            "com.oplus.safecenter" to "com.oplus.safecenter.permission.startup.StartupAppListActivity",
            "com.oppo.safe" to "com.oppo.safe.permission.startup.StartupAppListActivity",
            "com.oneplus.security" to "com.oneplus.security.chainlaunch.view.ChainLaunchAppListActivity",
        ),
    ),
    Vivo(
        setOf("vivo", "iqoo"),
        listOf(PhoneStep(R.string.phone_guide_vivo_start, "Autostart"), PhoneStep(R.string.phone_guide_vivo_battery, "High background power consumption"), Lock),
        listOf(
            "com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
            "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager",
            "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity",
        ),
    ),
    Samsung(
        setOf("samsung"),
        listOf(PhoneStep(R.string.phone_guide_samsung_limits, "Background usage limits"), PhoneStep(R.string.phone_guide_samsung_awake, "Never sleeping apps")),
        listOf(
            "com.samsung.android.lool" to "com.samsung.android.sm.battery.ui.BatteryActivity",
            "com.samsung.android.lool" to "com.samsung.android.sm.ui.battery.BatteryActivity",
            "com.samsung.android.sm" to "com.samsung.android.sm.ui.battery.BatteryActivity",
        ),
    ),
    ;

    /** What its owner calls this phone: a brand of the house has its own name. */
    @StringRes
    fun calls(manufacturer: String = Build.MANUFACTURER, brand: String = Build.BRAND): Int {
        val names = setOf(manufacturer.trim().lowercase(), brand.trim().lowercase())
        return when (this) {
            Xiaomi -> R.string.phone_guide_xiaomi
            Huawei -> if ("honor" in names) R.string.phone_guide_honor else R.string.phone_guide_huawei
            Oppo -> if ("realme" in names) R.string.phone_guide_realme else if ("oneplus" in names) R.string.phone_guide_oneplus else R.string.phone_guide_oppo
            Vivo -> R.string.phone_guide_vivo
            Samsung -> R.string.phone_guide_samsung
        }
    }

    companion object {
        /** Whose phone this is; null for one that leaves its apps alone, or that nobody here knows. */
        fun of(manufacturer: String = Build.MANUFACTURER, brand: String = Build.BRAND): PhoneMaker? =
            listOf(manufacturer, brand).firstNotNullOfOrNull { name -> entries.firstOrNull { name.trim().lowercase() in it.made } }
    }
}

/** Opens the maker's page for apps that may go on working while they are closed; where the phone has none of those known, the app's own page in the phone's settings. */
internal fun openPhonePage(context: Context, maker: PhoneMaker) {
    val pages = maker.pages.map { (owner, page) -> Intent().setComponent(ComponentName(owner, page)) } +
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
    // One that is not there, or that the phone keeps to itself, refuses.
    pages.firstOrNull { runCatching { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess }
}
