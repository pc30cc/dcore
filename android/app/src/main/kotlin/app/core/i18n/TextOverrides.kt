package app.core.i18n

import android.content.res.Resources
import androidx.annotation.PluralsRes
import androidx.annotation.StringRes
import androidx.compose.runtime.staticCompositionLocalOf
import app.core.brand.AppBrand
import java.util.IllegalFormatException
import java.util.Locale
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
 * A sentence with a number ([resolvePlural]) is one text for every number,
 * and a second one ([ONE]) where the language words it another way for one;
 * it is used only while it still says its number.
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
        val shown = languageOf(resources) ?: return null
        val name = entryName(resources, id) ?: return null
        return filled(name, shown, args, counted = false) { resources.getString(id) }
    }

    /**
     * The same for a sentence with a number (`Resources.getQuantityString`):
     * the panel's words for any number, or, where the language words [count]
     * another way (one person, two people), those written for it. A sentence
     * whose own words for one were not changed keeps them, so one language's
     * singular is never made of the plural's words.
     */
    fun resolvePlural(resources: Resources, @PluralsRes id: Int, count: Int, args: Array<out Any?>): String? {
        val shown = languageOf(resources) ?: return null
        val name = entryName(resources, id) ?: return null
        if (name !in texts && name + ONE !in texts) return null
        val words = words(resources, id, count) ?: return null
        return filled(if (words == words(resources, id, MANY)) name else name + ONE, shown, args, counted = true) { words }
    }

    /** The language of [resources], where it is the one these overrides are in. */
    private fun languageOf(resources: Resources): Locale? =
        if (texts.isEmpty()) null else resources.configuration.locales[0]?.takeIf { AppLanguage.fromTag(it.toLanguageTag())?.tag == locale }

    /** The override [name] with [args] in it, where it fits the text it replaces ([base]). */
    private fun filled(name: String, shown: Locale, args: Array<out Any?>, counted: Boolean, base: () -> String?): String? {
        val override = texts[name] ?: return null
        val fit = fits.getOrPut(name) {
            val wanted = FormatSpecs.of(override)
            val offered = try {
                base()?.let(FormatSpecs::of)
            } catch (_: Resources.NotFoundException) {
                null
            }
            wanted != null && offered != null && FormatSpecs.fit(wanted, offered) && (!counted || FormatSpecs.keeps(wanted, offered))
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

        /** What follows a sentence's name in the name of its words for one (`paywall_likes__one`), as the server names them. */
        const val ONE = "__one"

        /** A number every language of the app counts as «many». */
        private const val MANY = 5

        private const val CHANNEL_PREFIX = "push_channel_"

        /** Whether the panel's text may stand in for resource [name] at all. */
        fun overridable(name: String): Boolean = !LockedTexts.isLocked(name) && !name.startsWith(CHANNEL_PREFIX)

        /** The words of the plural resource [id] for [count], its number not filled in. */
        private fun words(resources: Resources, id: Int, count: Int): String? = try {
            resources.getQuantityText(id, count).toString()
        } catch (_: Resources.NotFoundException) {
            null
        }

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
        // How long a subscription on sale lasts.
        "paywall_months",
        "paywall_weeks",
        // The marketing consent switch (Settings → Notifications); its line is a channel text, never overridden.
        "settings_notifications_offers",
    )

    fun isLocked(name: String): Boolean = name.removeSuffix(TextOverrides.ONE) in names || prefixes.any { name.startsWith(it) }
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

    /** Whether [value] says every argument [base] says: a sentence with a number is its number. */
    fun keeps(value: List<Spec>, base: List<Spec>): Boolean {
        val said = value.mapTo(HashSet()) { it.index }
        return base.all { it.index in said }
    }
}
