package app.core.feature.deck

import androidx.compose.runtime.Composable
import app.core.R
import app.core.feature.card.rememberNumbers
import app.core.i18n.brandString
import app.core.i18n.screenLanguage
import app.core.model.FieldDef
import java.util.Locale

/*
 * The filters as values: what of the stored ones still counts, what is sent,
 * and how each reads.
 */

/**
 * The stored filters the catalogue still offers: only keys of its filters,
 * and for a choice filter only the options it offers (a key left with none
 * is dropped); a range stays as it is. The server refuses the whole set when
 * one key or id is no longer offered, and the sheet has no chip to remove
 * it, so a stale entry is never sent back. An empty catalogue (not read
 * yet) drops nothing.
 */
internal fun currentFilters(filters: Map<String, Collection<Int>>, fields: List<FieldDef>): Map<String, List<Int>> {
    if (fields.isEmpty()) return filters.mapValues { it.value.toList() }
    val byKey = fields.associateBy { it.key }
    return buildMap {
        for ((key, values) in filters) {
            val field = byKey[key] ?: continue
            val kept = if (field.kind == RANGE_KIND) values.toList() else field.options.map { it.id }.toSet().let { offered -> values.filter { it in offered } }
            if (kept.isNotEmpty()) put(key, kept)
        }
    }
}

/**
 * What «نشونم بده» sends as `filters` (the whole set replaces the stored
 * one), or null to leave them; only what the catalogue still offers
 * ([currentFilters]), compared with the set as stored, so a set holding a
 * filter or an option turned off since is written back clean. With the
 * plan: every chosen filter, when they changed. Without it: only the free
 * ones the person may set, when one of them changed (the server refuses a
 * paid filter without the plan, and a paid one stored under an earlier plan
 * has no effect without it).
 */
internal fun filtersPatch(
    chosen: Map<String, Set<Int>>,
    stored: Map<String, List<Int>>,
    fields: List<FieldDef>,
    advanced: Boolean,
): Map<String, List<Int>>? {
    val next = currentFilters(chosen.filterValues { it.isNotEmpty() }, fields).mapValues { it.value.sorted() }
    val before = stored.mapValues { it.value.sorted() }
    if (advanced) return next.takeIf { it != before }
    val free = fields.filterNot { it.premium }.map { it.key }.toSet()
    if (free.isEmpty()) return null
    val mine = next.filterKeys { it in free }
    return mine.takeIf { it != before.filterKeys { key -> key in free } }
}

/** The "active recently" choices besides everyone (0), in days. */
internal val ACTIVE_DAYS = listOf(1, 3, 7)

/** «همه», «امروز», «۳ روز اخیر», «این هفته». */
@Composable
internal fun activeLabel(days: Int): String = when (days) {
    1 -> brandString(R.string.filters_active_today)
    3 -> brandString(R.string.filters_active_3d, rememberNumbers()(3))
    7 -> brandString(R.string.filters_active_week)
    else -> brandString(R.string.filters_active_any)
}

/** A range filter's value, «۱۶۰ تا ۱۸۰ سانت» (or «{a} تا {b}» without a unit), or null when unset. */
@Composable
internal fun rangeText(field: FieldDef, picked: Set<Int>, number: (Int) -> String): String? {
    if (picked.size != 2) return null
    val (a, b) = picked.sorted()
    val cm = field.unit.equals(CM, ignoreCase = true) || (field.unit.isNullOrEmpty() && field.key == HEIGHT)
    return brandString(if (cm) R.string.filters_cm_range else R.string.filters_age_value, number(a), number(b))
}

private const val CM = "cm"
private const val HEIGHT = "height"

/**
 * The country's name in the screen's language, or null when the code names
 * none. Turkish puts it in the genitive («İran’ın», «Türkiye’nin») for
 * «… her yeri».
 */
@Composable
internal fun countryName(iso: String?): String? {
    if (iso.isNullOrBlank() || iso.length != 2) return null
    val language = Locale.forLanguageTag(screenLanguage().tag)
    val name = runCatching { Locale.Builder().setRegion(iso).build().getDisplayCountry(language) }.getOrNull()
        ?.takeIf { it.isNotBlank() && !it.equals(iso, ignoreCase = true) }
        ?: return null
    return if (language.language == TURKISH) turkishGenitive(name) else name
}

private const val TURKISH = "tr"

/**
 * A Turkish proper name in the genitive, with its apostrophe: the suffix's
 * vowel follows the name's last vowel (ı/a → ın, i/e → in, u/o → un, ü/ö →
 * ün), and an `n` joins it after a final vowel: «İran’ın», «Türkiye’nin»,
 * «Irak’ın», «Almanya’nın».
 */
fun turkishGenitive(name: String): String {
    val lower = name.lowercase(Locale.forLanguageTag(TURKISH))
    val last = lower.lastOrNull { it in TR_VOWELS } ?: return name
    val vowel = when (last) {
        'a', 'ı' -> 'ı'
        'e', 'i' -> 'i'
        'o', 'u' -> 'u'
        else -> 'ü'
    }
    val joiner = if (lower.last() in TR_VOWELS) "n" else ""
    return "$name’$joiner${vowel}n"
}

private const val TR_VOWELS = "aeıioöuü"
