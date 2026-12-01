package app.core.i18n

import android.content.res.Resources
import androidx.annotation.StringRes
import androidx.compose.runtime.staticCompositionLocalOf
import app.core.brand.AppBrand
import java.util.IllegalFormatException
import java.util.concurrent.ConcurrentHashMap

/**
 * The admin panel's overrides of the app's own strings (`GET /v1/config`
 * `strings`, by resource name), for the language [locale] they were read in.
 *
 * An override is used only where all of these hold, else the resource is:
 * - the resources being read are in [locale] (a stored copy of another
 *   language never puts its words on screen);
 * - the resource may be overridden at all: never a [LockedTexts] one (consent,
 *   legal, deletion and payment texts) and never a notification channel's
 *   name (registered with the system once);
 * - its format specifiers take only arguments the resource's own text takes,
 *   with the same conversion ([FormatSpecs]); the server checks this too,
 *   and a row written by hand into its database would bypass that check;
 * - formatting it succeeds.
 *
 * `{appName}` in an override is filled like the resources' own: by
 * [brandText], with the active brand's name ([appName], else the build's).
 */
class TextOverrides(
    /** The language tag the overrides are in (`fa`, `en`, `tr`). */
    val locale: String,
    texts: Map<String, String>,
    /** The name `{appName}` stands for, from the server's configuration; null: the build's. */
    val appName: String? = null,
) {
    private val texts: Map<String, String> = texts.filter { (name, value) -> overridable(name) && value.isNotEmpty() }

    /** Whether results of [resolve] already checked, by resource name (the override and the language are fixed). */
    private val fits = ConcurrentHashMap<String, Boolean>()

    /** No override to apply: every lookup goes straight to the resources. */
    val isEmpty: Boolean get() = texts.isEmpty()

    /** The override of resource [name], as the server sent it, or null. */
    fun text(name: String): String? = texts[name]

    /**
     * Resource [id] from the override, formatted with [args] like
     * `Resources.getString(id, args)`, or null to read the resource instead.
     * `{appName}` is left for [brandText].
     */
    fun resolve(resources: Resources, @StringRes id: Int, args: Array<out Any?>): String? {
        if (texts.isEmpty()) return null
        val shown = resources.configuration.locales[0] ?: return null
        if (AppLanguage.fromTag(shown.toLanguageTag())?.tag != locale) return null
        val name = entryName(resources, id) ?: return null
        val override = texts[name] ?: return null
        val fit = fits.getOrPut(name) {
            val base = try {
                resources.getString(id)
            } catch (_: Resources.NotFoundException) {
                null
            }
            val wanted = FormatSpecs.of(override)
            val offered = base?.let(FormatSpecs::of)
            wanted != null && offered != null && FormatSpecs.fit(wanted, offered)
        }
        if (!fit) return null
        return try {
            String.format(shown, override, *args)
        } catch (_: IllegalFormatException) {
            null
        }
    }

    companion object {
        /** No overrides (the build's strings everywhere). */
        val Empty: TextOverrides = TextOverrides("", emptyMap())

        /**
         * The overrides of the configuration on screen, for text drawn
         * outside composition (notifications, snackbars from a model). Set by
         * `ConfigRepository` whenever it holds a copy.
         */
        @Volatile
        var current: TextOverrides = Empty

        private const val CHANNEL_PREFIX = "push_channel_"

        /** Whether the panel's text may stand in for resource [name] at all. */
        fun overridable(name: String): Boolean = !LockedTexts.isLocked(name) && !name.startsWith(CHANNEL_PREFIX)

        /** Resource ids to names; ids are fixed for the life of the process. */
        private val names = ConcurrentHashMap<Int, String>()

        private fun entryName(resources: Resources, id: Int): String? =
            names[id] ?: try {
                resources.getResourceEntryName(id).also { names[id] = it }
            } catch (_: Resources.NotFoundException) {
                null
            }
    }
}

/** The overrides for the screens in composition; `MainActivity` provides `ConfigRepository.overrides`. */
val LocalTextOverrides = staticCompositionLocalOf { TextOverrides.Empty }

/** The name `{appName}` stands for outside composition: the server's, once a configuration names one, else the build's. */
fun runtimeAppName(): String = TextOverrides.current.appName?.takeIf { it.isNotBlank() } ?: AppBrand.appName

/**
 * Strings the panel never overrides: what people accept or rely on when they
 * consent, confirm their age, delete or restore their account or pay (the
 * privacy notice, the legal links, the birthday confirmation, the deletion
 * and restore screens, the subscription terms, renewal lines and the price
 * on a buy button, the rules a person agrees to). The server refuses them
 * and never sends them; the app holds the same list so that no copy of the
 * configuration can change them. The same names as the server's
 * `lockedTextKeys` (a unit test compares them).
 */
object LockedTexts {
    val prefixes: List<String> = listOf(
        "privacy_",
        "auth_legal_",
        "legal_",
        "delete_",
        "restore_",
        "paywall_renew_",
        "onboarding_rule",
        "onboarding_birthday_confirm_",
    )
    val names: Set<String> = setOf(
        "paywall_terms",
        "paywall_privacy",
        "paywall_cta",
        "packs_terms",
        "packs_buy",
        "packs_buy_store_price",
        "restricted_billing",
        "settings_terms",
        "settings_privacy_policy",
        "settings_delete",
        "manage_subscription",
        // The marketing consent switch (Settings → Notifications); its line is a channel text, never overridden.
        "settings_notifications_offers",
    )

    fun isLocked(name: String): Boolean = name in names || prefixes.any { name.startsWith(it) }
}

/**
 * The Android format specifiers of a text, as the server reads them
 * (`packages/shared/src/texts.ts`, `formatSpecs` and `specsFit`): `%s`,
 * `%d`, `%1$s`, `%2$d`; `%%` is a literal `%`.
 */
object FormatSpecs {
    /** One specifier: the 1-based argument it takes and its conversion (`s` or `d`). */
    data class Spec(val index: Int, val conversion: Char)

    private val SPEC = Regex("^(?:([1-9][0-9]?)\\$)?([sd])")

    /** The specifiers of [text]; null when a `%` starts anything else, or positional and ordinary ones are mixed. */
    fun of(text: String): List<Spec>? {
        val out = ArrayList<Spec>()
        var ordinary = 0
        var positional = 0
        var i = 0
        while (i < text.length) {
            if (text[i] != '%') {
                i += 1
                continue
            }
            if (i + 1 < text.length && text[i + 1] == '%') {
                i += 2
                continue
            }
            val match = SPEC.find(text.substring(i + 1)) ?: return null
            val position = match.groupValues[1]
            val conversion = match.groupValues[2][0]
            if (position.isNotEmpty()) {
                positional += 1
                out += Spec(position.toInt(), conversion)
            } else {
                ordinary += 1
                out += Spec(ordinary, conversion)
            }
            i += 1 + match.value.length
        }
        if (positional > 0 && ordinary > 0) return null
        return out
    }

    /** Whether every specifier of [value] takes an argument [base] takes, as the same conversion. */
    fun fit(value: List<Spec>, base: List<Spec>): Boolean {
        val offered = base.associate { it.index to it.conversion }
        return value.all { offered[it.index] == it.conversion }
    }
}
