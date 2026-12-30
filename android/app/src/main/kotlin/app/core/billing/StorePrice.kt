package app.core.billing

import app.core.i18n.Digits
import app.core.model.ListPrice
import app.core.store.StoreProduct
import java.math.BigDecimal
import java.math.RoundingMode
import java.util.Currency

/** The number in a price as a store writes it, which Cafe Bazaar gives as a sentence only («۸۹٬۰۰۰ تومان»). */
object StorePrice {
    private val TOMAN = Regex("""(?i)تومان|toman|\bIRT\b""")
    private val RIAL_WORD = Regex("""(?i)ریال|\brials?\b|\bIRR\b|﷼""")

    /** What may stand between a price's digits. */
    internal val GROUPING = setOf(',', '٬', '.', '\'', '\u2019', ' ', '\u00A0', '\u202F', '\u2009')

    /** ISO 4217's rial has two decimals nobody uses; a toman is ten rials. */
    internal const val RIAL = "IRR"
    internal const val MINOR_PER_TOMAN = 1_000L

    /**
     * The whole number of toman in a store's price string («۴۵۰٬۰۰۰ تومان»,
     * "450,000 Toman"), one in rials included («۴٬۵۰۰٬۰۰۰ ریال»: ten rials
     * are a toman). Null when it is neither, holds no digits or more than one
     * number, or its rials make no whole toman.
     */
    fun toman(formatted: String): Long? {
        val rials = !TOMAN.containsMatchIn(formatted)
        if (rials && !RIAL_WORD.containsMatchIn(formatted)) return null
        val ascii = Digits.ascii(formatted)
        val first = ascii.indexOfFirst(Char::isDigit).takeIf { it >= 0 } ?: return null
        val last = ascii.indexOfLast(Char::isDigit)
        val number = ascii.substring(first, last + 1)
        if (number.any { !it.isDigit() && it !in GROUPING }) return null
        val amount = number.filter(Char::isDigit).takeIf { it.length in 1..15 }?.toLongOrNull() ?: return null
        return if (!rials) amount else (amount / 10).takeIf { amount % 10 == 0L }
    }

    /**
     * The price the store shows for [product], as the server keeps prices:
     * from the store's micros, else the toman in its string. Null when neither
     * can be read. It goes with a purchase as a hint for the panel, which can
     * then say where the store's price and the price list differ.
     */
    fun listed(product: StoreProduct): ListPrice? {
        val micros = product.priceMicros
        val currency = product.currencyCode
        if (micros != null && micros > 0 && currency != null) {
            val decimals = runCatching { Currency.getInstance(currency).defaultFractionDigits }.getOrNull()?.takeIf { it >= 0 } ?: 2
            val minor = BigDecimal.valueOf(micros, 6).setScale(decimals, RoundingMode.HALF_UP).movePointRight(decimals).toLong()
            return ListPrice(minor, currency).takeIf { minor > 0 }
        }
        return toman(product.formattedPrice)?.takeIf { it > 0 }?.let { ListPrice(it * MINOR_PER_TOMAN, RIAL) }
    }
}
