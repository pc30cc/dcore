package app.core.i18n

/**
 * The order of a Persian word list: letter by letter as the alphabet has
 * them («آ» before «ا», «پ» after «ب», «گ» after «ک»), a space or a
 * non-joiner before every letter, a word before the longer one it begins.
 * The platform's own collation differs between phones; this one does not.
 */
val PersianOrder: Comparator<String> = Comparator { a, b ->
    val shorter = minOf(a.length, b.length)
    for (i in 0 until shorter) {
        val step = rank(a[i]) - rank(b[i])
        if (step != 0) return@Comparator step
    }
    a.length - b.length
}

private const val ALPHABET = "آابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهی"

private fun rank(c: Char): Int = when (c) {
    ' ', '‌' -> 0
    'أ', 'إ', 'ء' -> 1 + ALPHABET.indexOf('ا')
    'ؤ' -> 1 + ALPHABET.indexOf('و')
    'ئ' -> 1 + ALPHABET.indexOf('ی')
    else -> ALPHABET.indexOf(c).let { if (it >= 0) it + 1 else ALPHABET.length + 1 + c.code }
}
