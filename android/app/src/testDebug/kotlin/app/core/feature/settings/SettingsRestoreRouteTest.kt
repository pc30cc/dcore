package app.core.feature.settings

import android.app.LocaleManager
import android.os.LocaleList
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.AppGraph
import app.core.CoreApp
import app.core.LocalAppGraph
import app.core.billing.RestoreOutcome
import app.core.brand.AppBrand
import app.core.i18n.LocalAppName
import app.core.net.Backend
import app.core.net.SampleApi
import app.core.net.SampleData
import app.core.store.BillingResult
import app.core.store.ProductType
import app.core.store.SampleBilling
import app.core.ui.LocalIoDispatcher
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Settings' «بازیابی خریدها» on the app's own graph (the sample server and
 * the sample store): the row right under the plan's, and a tap that runs the
 * store layer's manual restore, which sends again what the server already
 * settled (an ordinary sync does not).
 */
@RunWith(AndroidJUnit4::class)
@Config(qualifiers = "en-w411dp-h891dp")
class SettingsRestoreRouteTest {

    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app: CoreApp get() = ApplicationProvider.getApplicationContext()

    @After fun tearDown() {
        System.clearProperty(Backend.SAMPLE_PROPERTY)
    }

    /** Runs [block] on the app's scope and waits for it, turning the main looper meanwhile (nothing is composed yet). */
    private fun <T> onApp(graph: AppGraph, block: suspend () -> T): T {
        var result: Result<T>? = null
        graph.appScope.launch { result = runCatching { block() } }
        val deadline = System.currentTimeMillis() + 20_000
        while (result == null) {
            check(System.currentTimeMillis() < deadline) { "no answer in 20 s" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        return result!!.getOrThrow()
    }

    @Test
    fun theRowIsUnderThePlanAndItsTapSendsEveryPurchaseTheStoreHolds() {
        System.setProperty(Backend.SAMPLE_PROPERTY, "true")
        // The app's own language setting (Cafe Bazaar's build would otherwise stay Persian).
        app.getSystemService(LocaleManager::class.java).applicationLocales = LocaleList.forLanguageTags("en")
        val graph = app.graph
        check(graph.api is SampleApi) { "runs on the sample backend" }
        val billing = graph.billing as SampleBilling
        // A plan bought in the store and settled with the server by an ordinary sync.
        onApp(graph) {
            val id = SampleData.subscriptions(billing.store.id).first().productId
            val product = (billing.products(ProductType.SUBSCRIPTION, listOf(id)) as BillingResult.Ok).value.first()
            billing.purchase(compose.activity, product, accountToken = "settings-test", change = null)
            graph.purchases.restore(manual = false)
        }
        // A second ordinary sync has nothing to send: only the manual restore sends a settled purchase again.
        assertEquals(RestoreOutcome.NothingToRestore, onApp(graph) { graph.purchases.restore(manual = false) })

        compose.setContent {
            AppTheme(template = Templates.White) {
                CompositionLocalProvider(
                    LocalAppGraph provides graph,
                    LocalAppName provides AppBrand.appName,
                    LocalIoDispatcher provides Dispatchers.Main,
                ) {
                    Surface(Modifier.fillMaxSize()) { SettingsRoute(SettingsLinks(onDelete = {})) }
                }
            }
        }
        compose.waitForIdle()

        val restore = compose.onNode(hasText("Restore purchases") and hasClickAction())
        restore.performScrollTo()
        val plan = compose.onNode(hasText("Subscription") and hasClickAction()).getBoundsInRoot()
        val row = restore.getBoundsInRoot()
        // Right under the plan's row, past the hairline between them.
        assertTrue("under the plan (${row.top} vs ${plan.bottom})", row.top >= plan.bottom && row.top - plan.bottom <= 2.dp)

        restore.performClick()
        compose.waitUntil(20_000) {
            compose.onAllNodes(hasText("Everything you bought is already on your account.")).fetchSemanticsNodes().isNotEmpty()
        }
    }
}
