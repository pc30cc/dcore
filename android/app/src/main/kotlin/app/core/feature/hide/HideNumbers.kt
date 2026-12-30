package app.core.feature.hide

import app.core.feature.auth.DialCountry
import app.core.feature.auth.PhoneNumbers
import app.core.feature.auth.PhoneParse

/** What somebody wrote, or what a contact brought, read as the number of a person to hide from. */
internal sealed interface HideNumber {
    /** A whole number, as the server takes it (`+98…`). It never says itself in a log line or a failure. */
    class Whole(val e164: String) : HideNumber {
        override fun toString(): String = "Whole(…)"
    }

    /** The beginning of one. */
    data object Short : HideNumber

    /** No number of a mobile phone, whatever is written after it. */
    data object Wrong : HideNumber
}

/**
 * Phone numbers as people write them down and as their contacts have them:
 * «۰۹۱۲ ۳۴۵ ۶۷۸۹», `912…`, `0098…`, `98912…`, with spaces, dashes and
 * brackets, and with the marks nobody sees that a copied number carries. The
 * server guesses no country, so what goes to it has one.
 *
 * In an app for one country (`oneCountry`) a number is one of that country's
 * mobile numbers and nothing else; otherwise the country chosen beside the
 * field says what a number without a code means.
 */
internal object HideNumbers {

    fun read(text: String, country: DialCountry, oneCountry: Boolean): HideNumber {
        val number = coded(plain(text) ?: return HideNumber.Wrong, country)
        val named = PhoneNumbers.international(number)?.first
        if (oneCountry && named != null && named.dialCode != country.dialCode) return HideNumber.Wrong
        return when (val parsed = PhoneNumbers.parse(country, number)) {
            PhoneParse.Incomplete -> HideNumber.Short
            PhoneParse.Invalid -> HideNumber.Wrong
            // A code nobody lists is one the server may know, unless it cannot be one at all.
            is PhoneParse.Valid -> if (parsed.country == null && (oneCountry || parsed.e164.startsWith("+0"))) HideNumber.Wrong else HideNumber.Whole(parsed.e164)
        }
    }

    /**
     * What the field holds once [input] was typed or pasted into it: digits
     * and a leading `+`, whatever stood between them. In an app for one
     * country a whole number that came with its code stands as it is written
     * at home: no code is ever shown there.
     */
    fun field(input: String, country: DialCountry, oneCountry: Boolean): String {
        val kept = buildString {
            for (c in input) {
                val digit = PhoneNumbers.asciiDigit(c)
                if (digit != null) append(digit) else if (c == '+' && isEmpty()) append(c)
            }
        }.take(MOST)
        val coded = coded(kept, country)
        val abroad = coded.startsWith("+") || coded.startsWith("00")
        return if (oneCountry && abroad && read(coded, country, oneCountry = true) is HideNumber.Whole) PhoneNumbers.atHome(country, coded) else kept
    }

    /**
     * The name in what a contact is called, or what somebody typed as one;
     * null where there is none. Many a contact is called by its number, or has
     * it behind the name, and no number is ever kept.
     */
    fun nameIn(text: String): String? {
        val name = StringBuilder(text.length)
        val run = StringBuilder()
        var cut = false
        fun close() {
            if (run.count { PhoneNumbers.asciiDigit(it) != null } < NUMBER_IN_NAME) name.append(run) else name.append(' ').also { cut = true }
            run.clear()
        }
        for (c in text) {
            if (PhoneNumbers.asciiDigit(c) != null || c.isAroundNumbers()) {
                run.append(c)
            } else {
                close()
                name.append(c)
            }
        }
        close()
        // What stood around the number goes with it.
        val left = name.trim { it.isWhitespace() || (cut && it.isAroundNumbers()) }.toString()
        return left.takeUnless { it.isEmpty() || isNumber(it) }
    }

    private fun isNumber(text: String): Boolean = plain(text)?.count(Char::isDigit)?.let { it >= NUMBER_FROM } ?: false

    /** The digits and the leading `+` of [text]; null where it holds anything a number is not written with. */
    private fun plain(text: String): String? {
        val out = StringBuilder(text.length)
        for (c in text) {
            val digit = PhoneNumbers.asciiDigit(c)
            when {
                digit != null -> out.append(digit)
                c == '+' && out.isEmpty() -> out.append(c)
                !c.isBetweenDigits() -> return null
            }
        }
        return out.toString()
    }

    private fun Char.isBetweenDigits(): Boolean = isWhitespace() || category in UNSEEN || this in BETWEEN

    private fun Char.isAroundNumbers(): Boolean = this == '+' || isBetweenDigits() || this in AROUND

    /** «۹۸۹۱۲…»: the country's code written without its `+`, known by the number being longer than any at home. */
    private fun coded(number: String, country: DialCountry): String =
        if (number.length > country.nationalLengths.last && number.startsWith(country.dialCode)) "+$number" else number

    /** Half spaces and direction marks, and every kind of dash. */
    private val UNSEEN = setOf(CharCategory.FORMAT, CharCategory.DASH_PUNCTUATION)
    private const val BETWEEN = "().·/\u2212\u0640"

    /** What a number that stands beside a name is set apart with. */
    private const val AROUND = ":,،;؛|_[]"

    /** Room for any number with its code, and for a slip or two in it. */
    private const val MOST = 20

    /** Digits from which a contact's "name" is taken for its number: «عمو ۲» is a name, and so is «۱۱۸». */
    private const val NUMBER_FROM = 5

    /** And from which they are taken for one beside a name: fewer may belong to it. */
    private const val NUMBER_IN_NAME = 7
}
