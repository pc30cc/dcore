package app.core.feature.paywall

import app.core.BuildConfig
import app.core.billing.Catalogue
import app.core.billing.CatalogueJoin
import app.core.billing.wireName
import app.core.model.BillingPeriod
import app.core.model.ConsumableProduct
import app.core.model.PlanFlags
import app.core.model.PlanQuotas
import app.core.model.StorePlan
import app.core.model.StoreProducts
import app.core.model.SubscriptionProduct
import app.core.model.WalletItem
import app.core.store.ProductType
import app.core.store.Store
import app.core.store.StoreProduct

/** What is on sale in the tests that draw the offers: toman prices as Cafe Bazaar writes them, on this build's store. */
internal object OfferSamples {
    val store = Store.fromId(BuildConfig.STORE)

    private val plus = StorePlan("plus", 1, 1, "پلاس", features = PlanFlags(rewind = true, travelMode = true), quotas = PlanQuotas(dailyLikes = -1, monthlyBoosts = 1))
    private val premium = StorePlan("premium", 2, 2, "پریمیوم", features = PlanFlags(seeLikes = true, rewind = true, travelMode = true, incognito = true, readReceipts = true), quotas = PlanQuotas(dailyLikes = -1, weeklySuperlikes = 5))
    private val platinum = StorePlan("platinum", 3, 3, "پلاتینیوم", features = PlanFlags(seeLikes = true, rewind = true, travelMode = true, incognito = true, readReceipts = true, priorityLikes = true), quotas = PlanQuotas(dailyLikes = -1, weeklySuperlikes = 10, dailyDm = -1, monthlyBoosts = 2))
    private val summer = StorePlan("summer", 4, 4, "طلایی ویژه‌ی تابستون", features = PlanFlags(seeLikes = true), quotas = PlanQuotas(dailyLikes = -1, monthlyBoosts = 2))
    private val short = StorePlan("vip", 5, 5, "VIP", features = PlanFlags(seeLikes = true, incognito = true), quotas = PlanQuotas(dailyLikes = -1))

    private val monthOnly = listOf(BillingPeriod.Month to "۸۹٬۰۰۰ تومان")
    private val two = listOf(BillingPeriod.Month to "۸۹٬۰۰۰ تومان", BillingPeriod.ThreeMonths to "۲۱۹٬۰۰۰ تومان")
    private val three = listOf(BillingPeriod.Month to "۱۸۰٬۰۰۰ تومان", BillingPeriod.ThreeMonths to "۴۵۰٬۰۰۰ تومان", BillingPeriod.Year to "۱٬۲۰۰٬۰۰۰ تومان")
    private val four = three.dropLast(1) + (BillingPeriod.SixMonths to "۷۲۰٬۰۰۰ تومان") + three.takeLast(1)

    private val packs = listOf(
        Triple(WalletItem.Superlike, 5, "۹۰٬۰۰۰ تومان"), Triple(WalletItem.Superlike, 15, "۲۱۰٬۰۰۰ تومان"), Triple(WalletItem.Superlike, 30, "۳۶۰٬۰۰۰ تومان"),
        Triple(WalletItem.Boost, 1, "۶۰٬۰۰۰ تومان"), Triple(WalletItem.Boost, 5, "۲۴۰٬۰۰۰ تومان"), Triple(WalletItem.Boost, 10, "۴۲۰٬۰۰۰ تومان"),
        Triple(WalletItem.Spotlight, 1, "۱۲۰٬۰۰۰ تومان"), Triple(WalletItem.Spotlight, 3, "۳۰۰٬۰۰۰ تومان"),
        Triple(WalletItem.Dm, 30, "۳۹٬۰۰۰ تومان"), Triple(WalletItem.Dm, 100, "۹۹٬۰۰۰ تومان"),
    )

    /** Plus for two periods, Premium for three, Platinum for four; the packs of super likes, boosts, spotlights and first messages. */
    val catalogue: Catalogue = join(listOf(plus to two, premium to three, platinum to four))

    /** Five plans, one with a long name, each for a month. */
    val many: Catalogue = join(listOf(plus, summer, premium, platinum, short).map { it to monthOnly })

    private fun join(plans: List<Pair<StorePlan, List<Pair<BillingPeriod, String>>>>): Catalogue {
        val play = store == Store.PLAY
        val subs = plans.flatMap { (plan, prices) ->
            prices.mapIndexed { i, (period, _) ->
                SubscriptionProduct(if (play) "sub.${plan.key}" else "sub.${plan.key}.${period.wire}", if (play) "b${period.wire.lowercase()}" else null, plan.key, period, if (period == BillingPeriod.ThreeMonths) "popular" else null, i)
            }
        }
        val products = plans.flatMap { (plan, prices) ->
            prices.map { (period, price) ->
                StoreProduct(if (play) "sub.${plan.key}" else "sub.${plan.key}.${period.wire}", ProductType.SUBSCRIPTION, plan.key, "", price, basePlanId = if (play) "b${period.wire.lowercase()}" else null, billingPeriod = if (play) period.wire else null)
            }
        }
        val consumables = packs.mapIndexed { i, (item, n, _) -> ConsumableProduct("cons.${item.wire}.$n", item, n, if (n == 15) "best_value" else null, i) }
        return CatalogueJoin.join(store, StoreProducts(store.wireName(), "ref", plans.map { it.first }, subs, consumables), products, packs.map { (item, n, price) -> StoreProduct("cons.${item.wire}.$n", ProductType.ONE_TIME, "$n", "", price) })
    }
}

/** The actions of a page nobody buys from; [onCall] hears what was asked for. */
internal open class NoStore(private val onCall: (String) -> Unit = {}) : StoreActions {
    override fun close() = onCall("close")
    override fun selectPlan(plan: String) = onCall("plan:$plan")
    override fun select(key: String) = onCall("select:$key")
    override fun selectItem(item: WalletItem) = onCall("item:${item.wire}")
    override fun selectPack(key: String) = onCall("pack:$key")
    override fun buy(key: String) = onCall("buy:$key")
    override fun restore() = onCall("restore")
    override fun retry() = onCall("retry")
    override fun checkAgain() = onCall("checkAgain")
    override fun stepShown() = onCall("stepShown")
    override fun manage() = onCall("manage")
    override fun openLink(url: String) = onCall("link:$url")
    override fun installStore() = onCall("install")
    override fun openStore() = onCall("openStore")
}
