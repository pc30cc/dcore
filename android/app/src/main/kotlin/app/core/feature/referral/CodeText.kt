package app.core.feature.referral

import app.core.i18n.Digits
import app.core.model.ReferralCodes
import java.util.Locale

/** What a change of the code's field comes to. */
internal sealed interface CodeRead {
    /** The field holds [code] now: all of one, or as much as is typed. */
    data class Holds(val code: String) : CodeRead

    /** A key was hit that no code has. */
    data object WrongKey : CodeRead

    /** A text was put in, and there is no code in it. */
    data object NoCode : CodeRead
}

/** Reads an invite code out of whatever a person has of it: the code, the link, or all of the message it came in. */
internal object CodeText {
    /** A message is not longer than this; a book that was copied is not searched. */
    const val MOST = 4_000

    private const val HALF = ReferralCodes.LENGTH / 2
    private const val LETTER = "[2-9A-HJKMNP-TV-Za-hjkmnp-tv-z]"

    private val IN_LINK = Regex("/i/([^/?#\\s]+)")
    private val IN_REFERRER = Regex("ref_([0-9A-Za-z]+)")
    private val LINK = Regex("\\S+://\\S+")

    /** A code between other words: in one piece, or in the two halves people write them down in. */
    private val WORD = Regex("(?<![0-9A-Za-z])(?:$LETTER{${ReferralCodes.LENGTH}}|$LETTER{$HALF}[ -]$LETTER{$HALF})(?![0-9A-Za-z])")

    /** Direction marks, joiners and the like, which travel along unseen with what is copied out of a message. */
    private val UNSEEN = Regex("[\\u00AD\\u061C\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2069\\uFEFF]")
    private val DASH = Regex("[\\u2010-\\u2015\\u2212]")

    /**
     * The code somewhere in [text], or null where nothing in it is surely
     * one: «sentence» has eight letters too.
     */
    fun find(text: String): String? {
        val plain = plain(text.take(MOST))
        return IN_LINK.codes(plain).firstOrNull()
            ?: IN_REFERRER.codes(plain).firstOrNull()
            ?: ReferralCodes.normalize(plain)
            ?: WORD.findAll(plain.replace(LINK, " ")).map { it.value }.filter(::isSurely).firstNotNullOfOrNull(ReferralCodes::normalize)
    }

    /** What the field, which held [held], comes to with [now] in it: a key more or less, or something pasted behind what was there. */
    fun read(held: String, now: String): CodeRead {
        val added = if (now.startsWith(held)) now.drop(held.length) else now
        if (added.length > 1) find(added)?.let { return CodeRead.Holds(it) }
        val typed = plain(now.take(MOST)).uppercase(Locale.ROOT).filterNot { it.isWhitespace() || it == '-' }
        return when {
            typed.all(ReferralCodes::has) -> CodeRead.Holds(typed.take(ReferralCodes.LENGTH))
            added.length <= 1 -> CodeRead.WrongKey
            else -> find(now)?.let(CodeRead::Holds) ?: CodeRead.NoCode
        }
    }

    private fun Regex.codes(text: String): Sequence<String> = findAll(text).mapNotNull { ReferralCodes.normalize(it.groupValues[1]) }

    private fun plain(text: String): String = Digits.ascii(text).replace(UNSEEN, "").replace(DASH, "-")

    /** Between other words a code is told by its digits, or by its capitals when it has none; digits alone are a number. */
    private fun isSurely(word: String): Boolean {
        val digits = word.count(Char::isDigit)
        return if (digits > 0) digits < ReferralCodes.LENGTH else word.length == ReferralCodes.LENGTH && word == word.uppercase(Locale.ROOT)
    }
}
