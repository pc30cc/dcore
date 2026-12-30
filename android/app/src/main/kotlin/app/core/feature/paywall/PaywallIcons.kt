package app.core.feature.paywall

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/**
 * The marks only an offer needs, on the grid of the app's own icons (24 dp,
 * 1.8 dp line, round ends): the lines of what a plan gives, and the solid
 * ones a medal carries. A solid mark's lighter facets are the same colour,
 * thinner, so one tint paints it.
 */
internal object PaywallIcons {

    /** One path of a mark: a line, or a filled shape of [alpha]. */
    private class Part(val d: String, val fill: Boolean, val alpha: Float = 1f)

    private fun line(d: String) = Part(d, fill = false)
    private fun solid(d: String, alpha: Float = 1f) = Part(d, fill = true, alpha = alpha)

    private fun circle(cx: Float, cy: Float, r: Float): String = "M${cx - r},${cy}a$r,$r 0 1,0 ${2 * r},0a$r,$r 0 1,0 ${-2 * r},0z"

    private fun mark(name: String, vararg parts: Part): ImageVector {
        val builder = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f)
        for (part in parts) {
            if (part.fill) {
                builder.addPath(addPathNodes(part.d), fill = SolidColor(Color.Black), fillAlpha = part.alpha)
            } else {
                builder.addPath(
                    addPathNodes(part.d),
                    stroke = SolidColor(Color.Black),
                    strokeLineWidth = LINE,
                    strokeLineCap = StrokeCap.Round,
                    strokeLineJoin = StrokeJoin.Round,
                )
            }
        }
        return builder.build()
    }

    /** No limit: the figure eight on its side. */
    val Endless: ImageVector by lazy {
        mark("endless", line("M12,12c-1.9,-2.8 -3.4,-4.1 -5.4,-4.1a4.1,4.1 0 1,0 0,8.2c2,0 3.5,-1.3 5.4,-4.1c1.9,-2.8 3.4,-4.1 5.4,-4.1a4.1,4.1 0 1,1 0,8.2c-2,0 -3.5,-1.3 -5.4,-4.1z"))
    }

    /** Not seen: a hat over a pair of glasses. */
    val Unseen: ImageVector by lazy {
        mark(
            "unseen",
            line("M3,11.6h18"),
            line("M6.4,11.6l1.3,-5.3a1.7,1.7 0 0,1 2.2,-1.2l2.1,0.7l2.1,-0.7a1.7,1.7 0 0,1 2.2,1.2l1.3,5.3"),
            line(circle(7.6f, 16.7f, 2.7f)),
            line(circle(16.4f, 16.7f, 2.7f)),
            line("M10.3,16.3c1.1,-0.7 2.3,-0.7 3.4,0"),
        )
    }

    /** A moving picture: its three letters in a frame. */
    val Gif: ImageVector by lazy {
        mark(
            "gif",
            line("M5,5h14a2,2 0 0,1 2,2v10a2,2 0 0,1 -2,2H5a2,2 0 0,1 -2,-2V7a2,2 0 0,1 2,-2z"),
            line("M10,10.1a2.3,2.3 0 1,0 0.2,3.4v-1.4H8.6"),
            line("M13,9.6v4.8"),
            line("M16,14.4V9.6h2.6"),
            line("M16,12h2.1"),
        )
    }

    /** Someone at the head of the line: a figure with a rising arrow. */
    val First: ImageVector by lazy {
        mark(
            "first",
            line(circle(9f, 8.4f, 3.4f)),
            line("M3,20c0.4,-3.7 3,-6 6,-6s5.6,2.3 6,6"),
            line("M18.5,14V5"),
            line("M15.7,7.7L18.5,4.9l2.8,2.8"),
        )
    }

    /** The medal of the first plan: a four-pointed spark with a small one beside it. */
    val Spark: ImageVector by lazy {
        mark(
            "spark",
            solid("M10.6,4.2c0.8,5.4 3,7.6 8.4,8.4c-5.4,0.8 -7.6,3 -8.4,8.4c-0.8,-5.4 -3,-7.6 -8.4,-8.4c5.4,-0.8 7.6,-3 8.4,-8.4z"),
            solid("M18.6,2.4c0.4,2.4 1.3,3.3 3.7,3.7c-2.4,0.4 -3.3,1.3 -3.7,3.7c-0.4,-2.4 -1.3,-3.3 -3.7,-3.7c2.4,-0.4 3.3,-1.3 3.7,-3.7z", alpha = 0.72f),
        )
    }

    val Crown: ImageVector by lazy {
        mark(
            "crownSolid",
            solid("M3.7,8.3l4.1,3.3l3.5,-5.6a0.85,0.85 0 0,1 1.4,0l3.5,5.6l4.1,-3.3a0.6,0.6 0 0,1 1,0.6l-1.7,7.8H4.4L2.7,8.9a0.6,0.6 0 0,1 1,-0.6z"),
            solid("M5,18h14a0.9,0.9 0 0,1 0.9,0.9v0.6a0.9,0.9 0 0,1 -0.9,0.9H5a0.9,0.9 0 0,1 -0.9,-0.9v-0.6A0.9,0.9 0 0,1 5,18z", alpha = 0.72f),
            solid(circle(12f, 4.1f, 1.5f)),
            solid(circle(2.6f, 6.9f, 1.3f)),
            solid(circle(21.4f, 6.9f, 1.3f)),
        )
    }

    /** A cut stone, each facet in its own light. */
    val Gem: ImageVector by lazy {
        mark(
            "gem",
            solid("M7.2,3.8L2.4,9.6h5.8z", alpha = 0.7f),
            solid("M7.2,3.8l1,5.8L12,3.8z", alpha = 0.95f),
            solid("M12,3.8L8.2,9.6h7.6z", alpha = 0.78f),
            solid("M12,3.8l3.8,5.8l1,-5.8z", alpha = 0.95f),
            solid("M16.8,3.8l-1,5.8h5.8z", alpha = 0.7f),
            solid("M2.4,9.6L12,21L8.2,9.6z", alpha = 0.88f),
            solid("M8.2,9.6L12,21l3.8,-11.4z"),
            solid("M15.8,9.6L12,21l9.6,-11.4z", alpha = 0.8f),
        )
    }

    private const val LINE = 1.8f
}
