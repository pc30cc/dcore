package app.core.feature.paywall

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import app.core.billing.PlanGroup
import app.core.model.BoostKind
import app.core.model.WalletItem
import app.core.ui.components.OfferTone
import app.core.ui.icons.AppIcons
import app.core.ui.theme.TemplateTints
import app.core.ui.theme.Tint

/**
 * The metal a medal is struck from: the light on its edge, its own colour,
 * its shade, and what is engraved in it ([mark]). Drawn material, the same
 * in every template, like the figures under a lock.
 */
@Immutable
internal class Metal(val light: Color, val mid: Color, val deep: Color, val mark: Color) {
    companion object {
        val Rose = Metal(Color(0xFFFFC2DA), Color(0xFFF2578F), Color(0xFFA81B62), Color.White)
        val Gold = Metal(Color(0xFFFFF0BD), Color(0xFFF7BE4B), Color(0xFFC9780F), Color(0xFF5B2B00))
        val Ice = Metal(Color(0xFFFFFFFF), Color(0xFFBFD2FA), Color(0xFF6F8CD8), Color(0xFF22357F))
        val Violet = Metal(Color(0xFFDCCBFF), Color(0xFF8E63F2), Color(0xFF4B22BE), Color.White)
        val Pearl = Metal(Color(0xFFFFFFFF), Color(0xFFE4D9FF), Color(0xFF9F82E6), Color(0xFF5426CE))
        val Mint = Metal(Color(0xFFCFFBE4), Color(0xFF35C78A), Color(0xFF0B7A4C), Color.White)
    }
}

/**
 * How a plan, or a thing sold by the pack, looks wherever it is offered or
 * thanked for: its mark, the metal of its medal, the pair its tab is
 * painted with and the soft tint of its lines. Plans are the server's, any
 * number of them, so a plan's look goes by its place among those on sale
 * ([planLooks]), never by its name.
 */
@Immutable
internal class OfferLook(val icon: ImageVector, val metal: Metal, private val fill: Pair<Color, Color>, private val onFill: Color, private val tint: (TemplateTints) -> Tint) {
    fun tone(tints: TemplateTints): OfferTone = OfferTone(tint(tints), fill, onFill)

    companion object {
        val Spark = OfferLook(PaywallIcons.Spark, Metal.Rose, Color(0xFFD62E7D) to Color(0xFFA5186A), Color.White) { it.rose }
        val Crown = OfferLook(PaywallIcons.Crown, Metal.Gold, Color(0xFFFFE092) to Color(0xFFF5B53C), Color(0xFF442200)) { it.sand }
        val Gem = OfferLook(PaywallIcons.Gem, Metal.Ice, Color(0xFFE6EEFF) to Color(0xFFA9C1F7), Color(0xFF1B2C6B)) { it.sky }
        val Star = OfferLook(AppIcons.Star, Metal.Violet, Color(0xFF7A4DEE) to Color(0xFF5426CE), Color.White) { it.violet }
        val Bolt = OfferLook(AppIcons.Bolt, Metal.Mint, Color(0xFF10804F) to Color(0xFF0A6540), Color.White) { it.mint }

        /** Gold, like the star on a card. */
        val Superlike = OfferLook(AppIcons.Star, Metal.Gold, Crown.fill, Crown.onFill) { it.sand }
        val Boost = OfferLook(AppIcons.Bolt, Metal.Pearl, Star.fill, Star.onFill) { it.violet }
        val Spotlight = OfferLook(AppIcons.Sparkle, Metal.Ice, Gem.fill, Gem.onFill) { it.sky }
        val Message = OfferLook(AppIcons.MessageSolid, Metal.Rose, Spark.fill, Spark.onFill) { it.rose }
    }
}

/**
 * The look of every plan on sale, by its key: a lone plan wears the crown;
 * two or three the spark, the crown and the stone, from the first to the
 * last; more, the others between them.
 */
internal fun planLooks(plans: List<PlanGroup>): Map<String, OfferLook> {
    val looks = when (plans.size) {
        0, 1 -> listOf(OfferLook.Crown)
        2, 3 -> listOf(OfferLook.Spark, OfferLook.Crown, OfferLook.Gem)
        else -> listOf(OfferLook.Spark, OfferLook.Star, OfferLook.Crown, OfferLook.Gem, OfferLook.Bolt)
    }
    return plans.mapIndexed { i, plan -> plan.plan to looks[i % looks.size] }.toMap()
}

/** The look of a thing sold by the pack. */
internal val WalletItem.look: OfferLook
    get() = when (this) {
        WalletItem.Boost -> OfferLook.Boost
        WalletItem.Spotlight -> OfferLook.Spotlight
        WalletItem.Dm -> OfferLook.Message
        else -> OfferLook.Superlike
    }

internal val BoostKind.look: OfferLook get() = if (this == BoostKind.Spotlight) OfferLook.Spotlight else OfferLook.Boost
