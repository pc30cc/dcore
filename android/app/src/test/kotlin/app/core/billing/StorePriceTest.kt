package app.core.billing

import app.core.model.BazaarPurchaseRequest
import app.core.model.ListPrice
import app.core.model.PurchaseKind
import app.core.model.Wire
import app.core.store.ProductType
import app.core.store.StoreProduct
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

/** The store's price as the server keeps prices, and how it travels with a purchase. */
class StorePriceTest {
    private fun product(price: String, micros: Long? = null, currency: String? = null) =
        StoreProduct("sub.plus.1m", ProductType.SUBSCRIPTION, "", "", price, priceMicros = micros, currencyCode = currency)

    @Test
    fun cafeBazaarsSentenceIsReadInTomanAndInRials() {
        assertEquals(ListPrice(89_000_000, "IRR"), StorePrice.listed(product("۸۹٬۰۰۰ تومان")))
        assertEquals(ListPrice(89_000_000, "IRR"), StorePrice.listed(product("۸۹۰٬۰۰۰ ریال")))
        assertEquals(ListPrice(89_000_000, "IRR"), StorePrice.listed(product("890000 IRR")))
    }

    @Test
    fun microsCountInTheCurrencysOwnSmallestCoin() {
        assertEquals(ListPrice(499, "USD"), StorePrice.listed(product("US$4.99", 4_990_000, "USD")))
        assertEquals(ListPrice(500, "JPY"), StorePrice.listed(product("¥500", 500_000_000, "JPY")))
    }

    @Test
    fun aPriceNobodyCanReadIsNoPrice() {
        assertNull(StorePrice.listed(product("رایگان")))
        assertNull(StorePrice.listed(product("۰ تومان")))
        assertNull(StorePrice.listed(product("€4.99")))
    }

    @Test
    fun theHintIsLeftOutWhenThereIsNone() {
        val request = BazaarPurchaseRequest("sub.plus.1m", "tok", "{}", "sig", PurchaseKind.Subscription)
        assertFalse("shownPrice" in Wire.json.encodeToString(BazaarPurchaseRequest.serializer(), request))
        val said = Wire.json.encodeToString(BazaarPurchaseRequest.serializer(), request.copy(shownPrice = ListPrice(89_000_000, "IRR")))
        assertEquals(true, """"shownPrice":{"amountMinor":89000000,"currency":"IRR"}""" in said)
    }
}
