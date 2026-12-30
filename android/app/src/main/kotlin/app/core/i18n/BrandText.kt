package app.core.i18n

import android.content.Context
import android.content.res.Resources
import androidx.annotation.PluralsRes
import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import app.core.brand.AppBrand

/** The placeholder every string uses for the product's name. */
const val APP_NAME_PLACEHOLDER: String = "{appName}"

/**
 * [text] with `{appName}` replaced by [appName].
 *
 * The strings never carry a brand name: they say `{appName}` and the name is
 * put in here, so the same translations serve every brand and a rename is a
 * build, or, once `GET /v1/config` names the brand ([runtimeAppName]), not
 * even that.
 */
fun brandText(text: String, appName: String = runtimeAppName()): String =
    text.replace(APP_NAME_PLACEHOLDER, appName)

/**
 * The name `{appName}` stands for, for the whole UI. The build's default
 * until the server's configuration provides one.
 */
val LocalAppName = staticCompositionLocalOf { AppBrand.appName }

/**
 * A string resource with the panel's override ([LocalTextOverrides], when it
 * fits) and `{appName}` filled in. Every string the app draws goes through
 * this or the [Context.brandString] / [Resources.brandString] below, so a
 * text the panel changes changes everywhere it is shown.
 */
@Composable
@ReadOnlyComposable
fun brandString(@StringRes id: Int, vararg formatArgs: Any): String {
    val overrides = LocalTextOverrides.current
    val appName = LocalAppName.current
    if (!overrides.isEmpty) {
        overrides.resolve(LocalResources.current, id, formatArgs)?.let { return brandText(it, appName) }
    }
    return brandText(stringResource(id, *formatArgs), appName)
}

/** The same outside composition (notifications, toasts), with the overrides on screen ([TextOverrides.current]). */
fun Context.brandString(@StringRes id: Int, vararg formatArgs: Any): String = resources.brandString(id, *formatArgs)

/** The same from a [Resources] (a screen's own, read in a callback); [overrides] and [appName] default to the ones on screen. */
fun Resources.brandString(
    @StringRes id: Int,
    vararg formatArgs: Any,
    overrides: TextOverrides = TextOverrides.current,
    appName: String = overrides.appName?.takeIf { it.isNotBlank() } ?: runtimeAppName(),
): String = brandText(overrides.resolve(this, id, formatArgs) ?: getString(id, *formatArgs), appName)

/**
 * A sentence with a number (a plural resource), worded for [count], with the
 * panel's override and `{appName}` filled in like [brandString]. [formatArgs]
 * holds the number as it is written, digits of the screen's language.
 */
@Composable
@ReadOnlyComposable
fun brandPlural(@PluralsRes id: Int, count: Int, vararg formatArgs: Any): String {
    val overrides = LocalTextOverrides.current
    val appName = LocalAppName.current
    if (!overrides.isEmpty) {
        overrides.resolvePlural(LocalResources.current, id, count, formatArgs)?.let { return brandText(it, appName) }
    }
    return brandText(pluralStringResource(id, count, *formatArgs), appName)
}

/** The same outside composition, from a [Resources]; [overrides] and [appName] default to the ones on screen. */
fun Resources.brandPlural(
    @PluralsRes id: Int,
    count: Int,
    vararg formatArgs: Any,
    overrides: TextOverrides = TextOverrides.current,
    appName: String = overrides.appName?.takeIf { it.isNotBlank() } ?: runtimeAppName(),
): String = brandText(overrides.resolvePlural(this, id, count, formatArgs) ?: getQuantityString(id, count, *formatArgs), appName)
