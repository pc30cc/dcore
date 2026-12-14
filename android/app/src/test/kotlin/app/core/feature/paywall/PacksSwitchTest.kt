package app.core.feature.paywall

import app.core.billing.Catalogue
import app.core.billing.PackOption
import app.core.model.WalletItem
import app.core.store.ProductType
import app.core.store.Store
import app.core.store.StoreProduct
import org.junit.Assert.assertEquals
import org.junit.Test

/** The packs sheet's switch: super likes and boosts, with spotlights after them where this store sells them. */
class PacksSwitchTest {

    private fun pack(item: WalletItem, n: Int) =
        PackOption(item, n, null, 0, StoreProduct("cons.${item.wire}.$n", ProductType.ONE_TIME, "$n", "", "$n"))

    private fun catalogue(vararg items: WalletItem) = Catalogue(Store.PLAY, "ref", emptyList(), items.map { pack(it, 5) })

    @Test
    fun spotlightsJoinTheSwitchOnlyWhenSold() {
        val all = catalogue(WalletItem.Superlike, WalletItem.Boost, WalletItem.Spotlight)
        assertEquals(listOf(WalletItem.Superlike, WalletItem.Boost, WalletItem.Spotlight), switchedItems(WalletItem.Spotlight, all))
        assertEquals(listOf(WalletItem.Superlike, WalletItem.Boost, WalletItem.Spotlight), switchedItems(WalletItem.Boost, all))
        val two = catalogue(WalletItem.Superlike, WalletItem.Boost)
        assertEquals(listOf(WalletItem.Superlike, WalletItem.Boost), switchedItems(WalletItem.Superlike, two))
    }

    @Test
    fun noSwitchWhenOneOfTheTwoIsNotSoldOrTheItemIsNotOnIt() {
        assertEquals(emptyList<WalletItem>(), switchedItems(WalletItem.Spotlight, catalogue(WalletItem.Spotlight)))
        assertEquals(emptyList<WalletItem>(), switchedItems(WalletItem.Spotlight, catalogue(WalletItem.Boost, WalletItem.Spotlight)))
        assertEquals(emptyList<WalletItem>(), switchedItems(WalletItem.Dm, catalogue(WalletItem.Superlike, WalletItem.Boost, WalletItem.Dm)))
    }

    @Test
    fun whileTheCatalogueLoadsTheTwoAreShownButASpotlightSheetWaits() {
        assertEquals(listOf(WalletItem.Superlike, WalletItem.Boost), switchedItems(WalletItem.Boost, null))
        assertEquals(emptyList<WalletItem>(), switchedItems(WalletItem.Spotlight, null))
    }
}
