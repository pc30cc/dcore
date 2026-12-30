package app.core.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.ui.Modifier
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.BuildConfig
import app.core.billing.Catalogue
import app.core.billing.CatalogueJoin
import app.core.feature.paywall.PacksContent
import app.core.feature.paywall.PaywallEntry
import app.core.feature.paywall.PaywallLinks
import app.core.feature.paywall.PaywallScreen
import app.core.feature.paywall.StoreActions
import app.core.feature.paywall.StoreLoad
import app.core.feature.paywall.StoreUiState
import app.core.feature.paywall.startPack
import app.core.model.ConsumableProduct
import app.core.model.Entitlements
import app.core.model.ListPrice
import app.core.model.StoreProducts
import app.core.model.WalletItem
import app.core.model.Wire
import app.core.store.Store
import app.core.ui.components.AppBottomSheet
import app.core.ui.theme.AppTheme
import java.io.File
import java.lang.reflect.Proxy
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The plans and the packs before the store sells anything: what they give and
 * cost, as the server's price list has it, and a button that says buying has
 * not begun.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w411dp-h891dp-xhdpi")
class SoonTourTest : PictureTour() {

    override val part get() = "m"

    @Test @Config(qualifiers = "+fa") fun plansPersianLight() = plans()
    @Test @Config(qualifiers = "+fa-night") fun plansPersianDark() = plans()
    @Test @Config(qualifiers = "fa-w320dp-h640dp-xhdpi", fontScale = 1.5f) fun plansPersianSmallPhoneLargeText() = plans()
    @Test @Config(qualifiers = "+fa") fun packsPersianLight() = packs()
    @Test @Config(qualifiers = "+fa-night") fun packsPersianDark() = packs()

    private val store = Store.fromId(BuildConfig.STORE)

    /** The server's own answer for a store that sells nothing yet, with three packs of super likes more. */
    private val coming: Catalogue by lazy {
        val file = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
            .map { File(it, "server/packages/shared/fixtures/v1/store-preview.json") }
            .first { it.isFile }
        val server = Wire.json.decodeFromString(StoreProducts.serializer(), file.readText())
        val packs = listOf(5 to 29_000L, 15 to 69_000L, 30 to 119_000L).mapIndexed { i, (count, toman) ->
            ConsumableProduct("cons.superlike.$count", WalletItem.Superlike, count, if (count == 15) "popular" else null, i, ListPrice(toman * 1_000, "IRR"))
        }
        CatalogueJoin.preview(store, server.copy(preview = server.preview!!.copy(consumables = server.preview!!.consumables + packs)))!!
    }

    private val actions = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(StoreActions::class.java)) { _, _, _ -> null } as StoreActions

    private fun plans() {
        assumeTrue("the fixture is Cafe Bazaar's answer", store == Store.BAZAAR)
        val plan = coming.plans.last().plan
        show(emptyMap()) {
            PaywallScreen(
                StoreUiState(load = StoreLoad.Ready(coming), plan = plan, selected = coming.defaultOption(plan)?.key, entitlements = Entitlements()),
                PaywallEntry.GENERAL, store, emptyMap(), PaywallLinks("https://example.com/terms", "https://example.com/privacy"), actions,
            )
        }
        write("soon-plans")
    }

    @OptIn(ExperimentalMaterial3Api::class)
    private fun packs() {
        assumeTrue("the fixture is Cafe Bazaar's answer", store == Store.BAZAAR)
        show(emptyMap()) {
            Box(Modifier.fillMaxSize().background(AppTheme.template.colors.bg)) {
                AppBottomSheet(onDismissRequest = {}, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
                    PacksContent(StoreUiState(load = StoreLoad.Ready(coming), item = WalletItem.Superlike, selectedPack = coming.packsFor(WalletItem.Superlike).startPack()?.key, entitlements = Entitlements()), actions)
                }
            }
        }
        compose.waitForIdle()
        write("soon-packs")
    }
}
