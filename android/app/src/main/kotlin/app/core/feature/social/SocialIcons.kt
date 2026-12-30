package app.core.feature.social

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp
import app.core.ui.icons.AppIcons
import app.core.ui.theme.AppTemplate
import app.core.ui.theme.Tint

/**
 * What somebody is up for, as a picture. The panel keeps the list and may
 * add to it: the six it starts with have an icon of their own by their id,
 * and any other gets the neutral sparkle. Drawn in the hand of [AppIcons]:
 * 24 units, a 1.8 line, round ends.
 */
internal object SocialIcons {
    private const val LINE = 1.8f

    /** A dumb-bell. */
    val Sport: ImageVector by lazy { icon("sport", "M7,7.6v8.8", "M4,9.8v4.4", "M17,7.6v8.8", "M20,9.8v4.4", "M7,12h10") }

    /** Three people who know each other. */
    val Network: ImageVector by lazy {
        icon("network", circle(12f, 5.4f, 2.4f), circle(5.2f, 17.4f, 2.4f), circle(18.8f, 17.4f, 2.4f), "M10.8,7.6l-4.4,7.6", "M13.2,7.6l4.4,7.6", "M7.9,17.4h8.2")
    }

    /** Somebody walking. */
    val Walk: ImageVector by lazy {
        icon(
            "walk",
            circle(13.3f, 4.3f, 1.6f),
            "M12.7,8.4l-1.5,5.4l3.1,2.8l1.1,4.4",
            "M11.4,14.2l-1.5,3.5l-3,3.3",
            "M7.8,12.4l1.3,-3l3.6,-1l2.2,3l2.7,0.9",
        )
    }

    /** A cup, its steam rising. */
    val Coffee: ImageVector by lazy {
        icon(
            "coffee",
            "M4.8,10.2h11.6v5.1a4.4,4.4 0 0,1 -4.4,4.4H9.2a4.4,4.4 0 0,1 -4.4,-4.4z",
            "M16.4,11.4h1.2a2.5,2.5 0 0,1 0,5h-1.4",
            "M8.5,7c-0.8,-1.1 0.8,-1.9 0,-3",
            "M12.6,7c-0.8,-1.1 0.8,-1.9 0,-3",
        )
    }

    /** Two bubbles answering each other. */
    val Languages: ImageVector by lazy {
        icon(
            "languages",
            "M5,4h8a1.7,1.7 0 0,1 1.7,1.7v4.6A1.7,1.7 0 0,1 13,12H8.6l-3,2.7V12H5a1.7,1.7 0 0,1 -1.7,-1.7V5.7A1.7,1.7 0 0,1 5,4z",
            "M6.8,8h4.4",
            "M17.6,9.4H19a1.7,1.7 0 0,1 1.7,1.7v4.8a1.7,1.7 0 0,1 -1.7,1.7h-0.6v2.7l-3,-2.7H11a1.7,1.7 0 0,1 -1.7,-1.7v-0.6",
        )
    }

    /** A packed case: somebody who has just come to town. */
    val NewInTown: ImageVector by lazy {
        icon(
            "newInTown",
            "M5.6,7.8h12.8A1.6,1.6 0 0,1 20,9.4v8.4a1.6,1.6 0 0,1 -1.6,1.6H5.6A1.6,1.6 0 0,1 4,17.8V9.4a1.6,1.6 0 0,1 1.6,-1.6z",
            "M8.8,7.6V6a1.6,1.6 0 0,1 1.6,-1.6h3.2A1.6,1.6 0 0,1 15.2,6v1.6",
            "M8.2,8v11.2",
            "M15.8,8v11.2",
        )
    }

    /** A ticket: one's own plans. */
    val Ticket: ImageVector by lazy {
        icon(
            "ticket",
            "M4.8,6.2h14.4a1.3,1.3 0 0,1 1.3,1.3v2.3a2.2,2.2 0 0,0 0,4.4v2.3a1.3,1.3 0 0,1 -1.3,1.3H4.8a1.3,1.3 0 0,1 -1.3,-1.3v-2.3a2.2,2.2 0 0,0 0,-4.4V7.5a1.3,1.3 0 0,1 1.3,-1.3z",
            "M14.6,6.6v1.6",
            "M14.6,11.2v1.6",
            "M14.6,15.8v1.6",
        )
    }

    private fun circle(cx: Float, cy: Float, r: Float): String = "M${cx - r},${cy}a$r,$r 0 1,0 ${2 * r},0a$r,$r 0 1,0 ${-2 * r},0z"

    private fun icon(name: String, vararg lines: String): ImageVector {
        val builder = ImageVector.Builder(name = name, defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
        for (line in lines) {
            builder.addPath(
                pathData = addPathNodes(line),
                stroke = SolidColor(Color.Black),
                strokeLineWidth = LINE,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }
        return builder.build()
    }
}

/** The icon of the purpose [id]: the neutral one for a purpose the panel added. */
internal fun purposeIcon(id: Int): ImageVector = when (id) {
    1 -> SocialIcons.Sport
    2 -> SocialIcons.Network
    3 -> SocialIcons.Walk
    4 -> SocialIcons.Coffee
    5 -> SocialIcons.Languages
    6 -> SocialIcons.NewInTown
    else -> AppIcons.Sparkle
}

/** The colour of the purpose [id]: the same on its tile, its chip and its plans' tickets, and never its neighbour's. */
internal fun AppTemplate.purposeTint(id: Int): Tint = when (id % PURPOSE_TINTS) {
    1 -> tints.rose
    2 -> tints.sky
    3 -> tints.mint
    4 -> tints.sand
    else -> tints.violet
}

private const val PURPOSE_TINTS = 5
