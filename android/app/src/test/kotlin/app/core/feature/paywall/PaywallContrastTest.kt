package app.core.feature.paywall

import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.compositeOver
import app.core.ui.components.auroraColors
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.BrandColors
import app.core.ui.theme.Contrast
import app.core.ui.theme.CssLinearGradient
import app.core.ui.theme.Templates
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The colour pairs the paywall, the page after paying, the packs and the
 * boost's sheet draw, read from the live templates with this build's brand:
 * text 4.5:1, large titles and marks 3:1, in `neon` and in `white`. White
 * on the aurora is measured on each of its lights at full strength, under
 * the shade that lies there.
 */
class PaywallContrastTest {

    private val failures = mutableListOf<String>()

    private fun pair(name: String, foreground: Color, background: Color, min: Double = Contrast.AA) {
        val ratio = Contrast.ratio(foreground.compositeOver(background), background)
        if (ratio < min) failures += "$name: ${"%.2f".format(ratio)}:1 is below ${"%.1f".format(min)}:1"
    }

    private fun Brush.colors(): List<Color> = when (this) {
        is SolidColor -> listOf(value)
        is CssLinearGradient -> colors
        else -> emptyList()
    }

    private fun check(name: String, t: AppTemplate) {
        val c = t.colors
        onAurora(name, t)
        // The tabs of two or three plans, and of the packs: each word on its own tint, the chosen one on both ends of its fill.
        val looks = listOf(
            "spark" to OfferLook.Spark, "crown" to OfferLook.Crown, "stone" to OfferLook.Gem, "star" to OfferLook.Star, "bolt" to OfferLook.Bolt,
            "super like" to OfferLook.Superlike, "boost" to OfferLook.Boost, "spotlight" to OfferLook.Spotlight, "message" to OfferLook.Message,
        )
        for ((plan, look) in looks) {
            val tone = look.tone(t.tints)
            pair("$name $plan tab at rest", tone.tint.ink, tone.tint.fill.compositeOver(c.bg))
            pair("$name $plan tab chosen, light end", tone.onFill, tone.fill.first)
            pair("$name $plan tab chosen, deep end", tone.onFill, tone.fill.second)
            // A card of the rail (four plans or more): the name on the soft ground.
            pair("$name $plan card name", c.text, tone.tint.fill.compositeOver(c.bg))
            // The benefits' marks on their tiles, and a pack's marks on its card.
            pair("$name $plan mark/tile", tone.tint.ink, tone.tint.fill.compositeOver(c.bg), Contrast.AA_LARGE)
            for ((state, fill) in cards(t)) pair("$name $plan mark/$state card", tone.tint.ink, fill, Contrast.AA_LARGE)
        }
        pair("$name benefit/page", c.text, c.bg)
        // A period's card or row, chosen or not: its length and price, its unit, the whole price, the saving and the note.
        for ((state, fill) in cards(t)) {
            pair("$name price/$state card", c.text, fill)
            pair("$name unit/$state card", c.text3, fill)
            pair("$name total/$state card", c.text2, fill)
            pair("$name current/$state card", c.text2, c.surface3.compositeOver(fill))
        }
        t.paints.tagFill.colors().forEach { pair("$name saving pill", c.onTag, it) }
        // The button and the tag on a card's edge.
        t.paints.moneyFill.colors().forEach { pair("$name button and tag/money", c.onPrimary, it) }
        // The line under the button, a failure on it, and the links.
        pair("$name store line/page", c.text3, c.bg)
        pair("$name failure line/page", c.error, c.bg)
        pair("$name links/page", c.text2, c.bg)
        pair("$name terms/sheet", c.text3, c.surfaceSheet)
        pair("$name failure/sheet", c.error, c.surfaceSheet)
    }

    /** The two grounds of a period's or a pack's card. */
    private fun cards(t: AppTemplate): List<Pair<String, Color>> =
        listOf("resting" to t.colors.surfaceOption.compositeOver(t.colors.bg), "chosen" to t.colors.primaryTint.compositeOver(t.colors.surfaceOption.compositeOver(t.colors.bg)))

    private fun onAurora(name: String, t: AppTemplate) {
        val aurora = auroraColors(t)
        val lights = listOf("ground" to aurora.ground) + aurora.lights.mapIndexed { i, light -> "light ${i + 1}" to light.compositeOver(aurora.ground) }
        for ((light, under) in lights) {
            val words = SHADE.copy(alpha = SHADE_ALPHA).compositeOver(under)
            pair("$name title/$light", Color.White, words, Contrast.AA_LARGE)
            pair("$name line/$light", Color.White.copy(alpha = LINE_ALPHA), words)
            val page = SHADE.copy(alpha = PAGE_SHADE).compositeOver(under)
            pair("$name later/$light", Color.White.copy(alpha = LINE_ALPHA), page)
            pair("$name open now/$light", Color.White, SHADE.copy(alpha = PANEL_ALPHA).compositeOver(under))
        }
        pair("$name thanks button", aurora.ground, Color.White)
    }

    @Test
    fun `the paywall, the thanks, the packs and the boost pass AA in both templates`() {
        check("neon", Templates.of(Templates.NEON, BrandColors.Build))
        check("white", Templates.of(Templates.WHITE, BrandColors.Build))
        assertTrue(failures.joinToString("\n"), failures.isEmpty())
    }
}
