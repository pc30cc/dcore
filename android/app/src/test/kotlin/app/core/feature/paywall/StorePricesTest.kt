package app.core.feature.paywall

import app.core.billing.PackOption
import app.core.billing.PlanGroup
import app.core.billing.PlanOption
import app.core.billing.ProductBadge
import app.core.i18n.AppLanguage
import app.core.model.BillingPeriod
import app.core.model.WalletItem
import app.core.store.ProductType
import app.core.store.StoreProduct
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The store's own price, written for the reader: a toman price regrouped in
 * the reader's digits and separator (never a Latin comma in Persian) with
 * its word apart; any other currency exactly as the store writes it, except
 * in Persian, where its number is in Persian digits with «٫» and «٬» and the
 * store's symbol after it; and the saving per month rounded half up.
 */
class StorePricesTest {

    @Test
    fun aTomanPriceIsReadWhateverDigitsAndGroupingTheStoreUses() {
        assertEquals(450_000L, StorePrices.toman("۴۵۰٬۰۰۰ تومان"))
        assertEquals(450_000L, StorePrices.toman("۴۵۰,۰۰۰ تومان"))
        assertEquals(1_200_000L, StorePrices.toman("1,200,000 Toman"))
        assertEquals(1_200_000L, StorePrices.toman("تومان ۱٬۲۰۰٬۰۰۰"))
        assertEquals(90_000L, StorePrices.toman("90000 IRT"))
        assertNull("another currency", StorePrices.toman("€4.99"))
        assertEquals("ten rials are a toman", 45_000L, StorePrices.toman("۴۵۰٬۰۰۰ ریال"))
        assertEquals(89_000L, StorePrices.toman("890,000 Rials"))
        assertEquals(89_000L, StorePrices.toman("IRR 890000"))
        assertNull("rials that make no whole toman stay as the store wrote them", StorePrices.toman("۴۵۰٬۰۰۵ ریال"))
        assertNull("a word that only holds the letters", StorePrices.toman("5 serial"))
        assertNull("two numbers", StorePrices.toman("۱۲۰٬۰۰۰ تومان / ۳ ماه"))
        assertNull("no digits", StorePrices.toman("تومان"))
    }

    @Test
    fun aTomanPriceIsWrittenInTheReadersStyle() {
        assertEquals(PriceText("۴۵۰٬۰۰۰", "تومان"), StorePrices.display("450,000 Toman", AppLanguage.FA, "تومان"))
        assertEquals(PriceText("450,000", "Toman"), StorePrices.display("۴۵۰٬۰۰۰ تومان", AppLanguage.EN, "Toman"))
        assertEquals(PriceText("1.200.000", "Toman"), StorePrices.display("۱٬۲۰۰٬۰۰۰ تومان", AppLanguage.TR, "Toman"))
        assertEquals("۴۵۰٬۰۰۰ تومان", StorePrices.display("۴۵۰,۰۰۰ تومان", AppLanguage.FA, "تومان").full)
        assertEquals("a price in rials, said as people say it", "۸۹٬۰۰۰ تومان", StorePrices.display("۸۹۰٬۰۰۰ ریال", AppLanguage.FA, "تومان").full)
        // Any other currency is the store's own string, untouched, in English and Turkish.
        assertEquals(PriceText("€4.99", null), StorePrices.display("€4.99", AppLanguage.EN, "Toman"))
        assertEquals("US$4.99", StorePrices.display("US$4.99", AppLanguage.EN, "Toman").full)
        assertEquals("₺149,99", StorePrices.display("₺149,99", AppLanguage.TR, "Toman").full)
    }

    @Test
    fun anotherCurrencyInPersianIsWrittenInPersianDigitsWithItsSymbolAfterIt() {
        val euro = "\u2068€\u2069"
        // From the store's micros, with the currency's own decimals.
        assertEquals(PriceText("۱۲٫۴۹", euro), StorePrices.display("€12.49", AppLanguage.FA, "تومان", 12_490_000, "EUR"))
        assertEquals(PriceText("۱٬۲۳۴٫۵۰", euro), StorePrices.display("€1,234.50", AppLanguage.FA, "تومان", 1_234_500_000, "EUR"))
        assertEquals(PriceText("۵۰۰", "\u2068¥\u2069"), StorePrices.display("¥500", AppLanguage.FA, "تومان", 500_000_000, "JPY"))
        assertEquals("the store's own symbol", PriceText("۴٫۹۹", "\u2068US$\u2069"), StorePrices.display("US$4.99", AppLanguage.FA, "تومان", 4_990_000, "USD"))
        // Without micros, read from the string: the last mark followed by one or two digits is the decimal point.
        assertEquals(PriceText("۱۲٫۴۹", euro), StorePrices.display("12,49 €", AppLanguage.FA, "تومان"))
        assertEquals(PriceText("۱٬۲۳۴٫۵۶", euro), StorePrices.display("1.234,56 €", AppLanguage.FA, "تومان"))
        assertEquals(PriceText("۱٬۲۳۴", euro), StorePrices.display("€1,234", AppLanguage.FA, "تومان"))
        assertEquals("bidi marks are not the symbol", PriceText("۱۲٫۴۹", euro), StorePrices.display("\u200F€\u200E12.49", AppLanguage.FA, "تومان"))
        // Never a Latin digit, comma or point.
        val written = StorePrices.display("€1,234.50", AppLanguage.FA, "تومان", 1_234_500_000, "EUR").full
        assertTrue(written, written.none { it in '0'..'9' || it == ',' || it == '.' })
        // Not one number: the store's string as it is.
        assertEquals(PriceText("€4.99 / €9.99", null), StorePrices.display("€4.99 / €9.99", AppLanguage.FA, "تومان"))
    }

    private fun option(period: BillingPeriod, price: String, micros: Long? = null, currency: String? = null) = PlanOption(
        plan = "premium",
        period = period,
        badge = null,
        sort = period.ordinal,
        product = StoreProduct("sub.premium.${period.wire}", ProductType.SUBSCRIPTION, "", "", price, micros, currency),
    )

    @Test
    fun theSavingIsPerMonthAgainstTheShortestPeriodRoundedHalfUp() {
        val month = option(BillingPeriod.Month, "۱۸۰٬۰۰۰ تومان")
        val three = option(BillingPeriod.ThreeMonths, "۴۵۰٬۰۰۰ تومان")
        val year = option(BillingPeriod.Year, "۱٬۲۰۰٬۰۰۰ تومان")
        val plan = PlanGroup("premium", listOf(month, three, year))
        assertNull("nothing to compare the base with", StorePrices.savingPercent(month, plan))
        assertEquals("16.7 % is said as 17, as the design writes it", 17, StorePrices.savingPercent(three, plan))
        assertEquals(44, StorePrices.savingPercent(year, plan))
        // 41.7 % (Plus's year in the design) reads 42; 15.4 % (Platinum's three months) reads 15.
        val plusMonth = option(BillingPeriod.Month, "۱۲۰٬۰۰۰ تومان")
        val plusYear = option(BillingPeriod.Year, "۸۴۰٬۰۰۰ تومان")
        assertEquals(42, StorePrices.savingPercent(plusYear, PlanGroup("plus", listOf(plusMonth, plusYear))))
        val platMonth = option(BillingPeriod.Month, "۲۶۰٬۰۰۰ تومان")
        val platThree = option(BillingPeriod.ThreeMonths, "۶۶۰٬۰۰۰ تومان")
        assertEquals(15, StorePrices.savingPercent(platThree, PlanGroup("platinum", listOf(platMonth, platThree))))
    }

    @Test
    fun pricesThatCannotBeComparedSaveNothing() {
        val week = option(BillingPeriod.Week, "€1.99", 1_990_000, "EUR")
        val month = option(BillingPeriod.Month, "€4.99", 4_990_000, "EUR")
        val dollars = option(BillingPeriod.ThreeMonths, "$9.99", 9_990_000, "USD")
        val dearer = option(BillingPeriod.Year, "€99.99", 99_990_000, "EUR")
        val plan = PlanGroup("premium", listOf(week, month, dollars, dearer))
        assertNull("a week is not counted in months", StorePrices.savingPercent(week, plan))
        assertNull("another currency", StorePrices.savingPercent(dollars, plan))
        assertNull("dearer per month: no saving", StorePrices.savingPercent(dearer, plan))
        val noPrice = option(BillingPeriod.SixMonths, "six months")
        assertNull(StorePrices.savingPercent(noPrice, PlanGroup("premium", listOf(month, noPrice))))
        // Play's micros decide where the store gives them.
        val half = option(BillingPeriod.SixMonths, "€14.97", 14_970_000, "EUR")
        assertEquals(50, StorePrices.savingPercent(half, PlanGroup("premium", listOf(month, half))))
    }

    private fun product(price: String, micros: Long? = null, currency: String? = null) = StoreProduct("p", ProductType.ONE_TIME, "", "", price, micros, currency)

    @Test
    fun aMonthsShareIsRoundedUpSoItNeverPromisesLessThanIsPaid() {
        fun toman(price: String, parts: Int) = StorePrices.share(product(price), parts, AppLanguage.FA, "تومان")
        assertEquals(PriceText("۱۵۰٬۰۰۰", "تومان"), toman("۴۵۰٬۰۰۰ تومان", 3))
        assertEquals("the whole price for one", PriceText("۴۵۰٬۰۰۰", "تومان"), toman("۴۵۰٬۰۰۰ تومان", 1))
        // 219,000 for three months is 73,000 each; 599,000 for six is 99,833.3, said as 99,900.
        assertEquals("۷۳٬۰۰۰", toman("۲۱۹٬۰۰۰ تومان", 3)!!.amount)
        assertEquals("۹۹٬۹۰۰", toman("۵۹۹٬۰۰۰ تومان", 6)!!.amount)
        // A small share keeps three digits: 1,000 for three is 333.3, said as 334, not as 400.
        assertEquals("۳۳۴", toman("۱٬۰۰۰ تومان", 3)!!.amount)
        assertNull("not one number", StorePrices.share(product("€4.99 / €9.99"), 3, AppLanguage.EN, "Toman"))
    }

    @Test
    fun aShareInAnotherCurrencyIsInTheStoresOwnWritingToItsSmallestCoin() {
        fun share(price: String, parts: Int, language: AppLanguage = AppLanguage.EN, micros: Long? = null, currency: String? = null) =
            StorePrices.share(product(price, micros, currency), parts, language, "Toman")?.full
        assertEquals("€3.33", share("€9.99", 3, micros = 9_990_000, currency = "EUR") ?: "")
        assertEquals("up, never down", "€3.34", share("€10.00", 3) ?: "")
        assertEquals("the symbol and the marks stay where the store puts them", "33,34 €", share("99,99 €", 3, AppLanguage.TR, 100_000_000, "EUR") ?: "")
        assertEquals("¥167", share("¥500", 3, micros = 500_000_000, currency = "JPY") ?: "")
        assertEquals("$1,111.12", share("$12,222.22", 11) ?: "")
    }

    @Test
    fun thePagesPickIsTheAdminsBestValueThenTheirPopularOneThenWhatSavesMost() {
        val month = option(BillingPeriod.Month, "۱۸۰٬۰۰۰ تومان")
        val three = option(BillingPeriod.ThreeMonths, "۴۵۰٬۰۰۰ تومان")
        val year = option(BillingPeriod.Year, "۱٬۲۰۰٬۰۰۰ تومان")
        assertEquals("the year saves most", year, StorePrices.pick(PlanGroup("premium", listOf(month, three, year))))
        val popular = three.copy(badge = ProductBadge.POPULAR)
        assertEquals(popular, StorePrices.pick(PlanGroup("premium", listOf(month, popular, year))))
        val best = month.copy(badge = ProductBadge.BEST_VALUE)
        assertEquals("the admin's word wins", best, StorePrices.pick(PlanGroup("premium", listOf(best, popular, year))))
        assertNull("one period is no choice", StorePrices.pick(PlanGroup("premium", listOf(best))))
        assertNull("nothing marked and nothing saved", StorePrices.pick(PlanGroup("premium", listOf(month, option(BillingPeriod.ThreeMonths, "۵۴۰٬۰۰۰ تومان")))))
    }

    @Test
    fun theBestPackIsTheOneWhoseSinglePriceIsTrulyTheLowest() {
        fun pack(n: Int, price: String, currency: String? = null, micros: Long? = null) = PackOption(WalletItem.Superlike, n, null, 0, product(price, micros, currency))
        val packs = listOf(pack(5, "۹۰٬۰۰۰ تومان"), pack(15, "۲۱۰٬۰۰۰ تومان"), pack(30, "۳۶۰٬۰۰۰ تومان"))
        assertEquals(30, StorePrices.bestPack(packs)?.quantity)
        assertNull("all the same", StorePrices.bestPack(listOf(pack(5, "۵۰٬۰۰۰ تومان"), pack(10, "۱۰۰٬۰۰۰ تومان"))))
        assertNull("a pack alone is not the best of anything", StorePrices.bestPack(packs.take(1)))
        assertNull("a price that cannot be read", StorePrices.bestPack(listOf(pack(5, "۵۰٬۰۰۰ تومان"), pack(10, "soon"))))
        assertNull("two currencies", StorePrices.bestPack(listOf(pack(5, "€5.00", "EUR", 5_000_000), pack(10, "$9.00", "USD", 9_000_000))))
    }
}
