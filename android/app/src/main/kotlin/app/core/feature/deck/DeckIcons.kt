package app.core.feature.deck

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** The deck's own glyphs, drawn as [app.core.ui.icons.AppIcons] draws its: 24 dp, a 1.8 dp line, round ends. */
internal object DeckIcons {
    /** One person, to stay: a line without an end. */
    val Endless: ImageVector by lazy {
        glyph("endless", "M12,12c-1.9,-2.6 -3.5,-3.9 -5.4,-3.9a3.9,3.9 0 0,0 0,7.8c1.9,0 3.5,-1.3 5.4,-3.9s3.5,-3.9 5.4,-3.9a3.9,3.9 0 0,1 0,7.8c-1.9,0 -3.5,-1.3 -5.4,-3.9z")
    }

    /** What two people have in common: two circles, full where they meet. */
    val Common: ImageVector by lazy {
        glyph(
            "common",
            "M3.2,12a5.9,5.9 0 1,0 11.8,0a5.9,5.9 0 1,0 -11.8,0z",
            "M9,12a5.9,5.9 0 1,0 11.8,0a5.9,5.9 0 1,0 -11.8,0z",
            fill = "M12,6.9a5.9,5.9 0 0,1 0,10.2a5.9,5.9 0 0,1 0,-10.2z",
        )
    }

    /** What a plan opens. */
    val Crown: ImageVector by lazy {
        glyph("crown", fill = "M4.4,17.9L3,8.6c-0.1,-0.6 0.6,-1 1.1,-0.6L8,11l3.3,-5.5c0.3,-0.6 1.1,-0.6 1.4,0L16,11l3.9,-3c0.5,-0.4 1.2,0 1.1,0.6L19.6,17.9c-0.1,0.6 -0.5,0.9 -1.1,0.9H5.5c-0.6,0 -1,-0.3 -1.1,-0.9z")
    }

    private fun glyph(name: String, vararg lines: String, fill: String? = null): ImageVector {
        val builder = ImageVector.Builder(name = name, defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
        fill?.let { builder.addPath(pathData = addPathNodes(it), pathFillType = PathFillType.NonZero, fill = SolidColor(Color.Black)) }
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

    private const val LINE = 1.8f
}
