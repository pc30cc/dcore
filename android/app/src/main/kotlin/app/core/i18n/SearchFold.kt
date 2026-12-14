package app.core.i18n

import java.text.Normalizer
import java.util.Locale

/**
 * [text] for searching: lower case, accents and Arabic marks dropped, Arabic
 * yeh, alef maksura and kaf as their Persian letters, the dotless i as i,
 * hyphens and slashes as spaces and every run of spaces as one. The
 * zero-width non-joiner becomes [joiner]: a space keeps the parts of a
 * Persian word apart, an empty string joins them.
 */
internal fun searchFold(text: String, joiner: String = " "): String {
    val lower = Normalizer.normalize(text.lowercase(Locale.ROOT), Normalizer.Form.NFD)
    val sb = StringBuilder(lower.length)
    for (c in lower) {
        when {
            c.category == CharCategory.NON_SPACING_MARK -> Unit
            c == 'ı' -> sb.append('i')
            c == 'ي' || c == 'ى' -> sb.append('ی')
            c == 'ك' -> sb.append('ک')
            c == '‌' -> sb.append(joiner)
            c == '-' || c == '/' || c.isWhitespace() -> sb.append(' ')
            else -> sb.append(c)
        }
    }
    return sb.toString().replace(SPACES, " ")
}

private val SPACES = Regex(" +")
