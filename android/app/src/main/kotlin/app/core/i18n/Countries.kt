package app.core.i18n

import java.text.Collator
import java.util.Locale

/** Countries by their ISO 3166-1 alpha-2 code, named in the screen's language. */
object Countries {

    /** Every code the platform knows, uppercase. */
    val codes: List<String> by lazy { Locale.getISOCountries().toList() }

    /** [iso]'s name in [language]; the code itself when the platform has no name for it. */
    fun name(iso: String, language: AppLanguage): String {
        val code = iso.trim().uppercase(Locale.ROOT)
        val name = runCatching { Locale.Builder().setRegion(code).build().getDisplayCountry(Locale.forLanguageTag(language.tag)) }.getOrNull()
        return name?.takeIf { it.isNotBlank() && !it.equals(code, ignoreCase = true) } ?: code
    }

    /** Every country, sorted by its name in [language]: code to name. */
    fun sorted(language: AppLanguage): List<Pair<String, String>> {
        val collator = Collator.getInstance(Locale.forLanguageTag(language.tag))
        return codes.map { it to name(it, language) }.sortedWith { a, b -> collator.compare(a.second, b.second) }
    }
}
