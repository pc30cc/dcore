package app.core.feature.settings

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/**
 * The icons only the settings, help, safety and invite pages use, drawn as
 * the app's own set is (`AppIcons`): 24 dp, a 1.8 dp line, round caps and
 * joins. A path of no length is a dot as wide as the line.
 */
internal object PageIcons {

    /** The template. */
    val Palette: ImageVector by lazy {
        icon(
            "palette",
            "M12,3.5a8.5,8.5 0 0,0 0,17c1.4,0 2.1,-0.8 2.1,-1.8c0,-1.1 -0.9,-1.5 -0.9,-2.6c0,-0.9 0.7,-1.6 1.7,-1.6h2.1c2,0 3.5,-1.4 3.5,-3.6C20.5,6.6 16.7,3.5 12,3.5z",
            "M7.7,12v0.01",
            "M9.2,8v0.01",
            "M13.6,7v0.01",
        )
    }

    /** Not to be seen. */
    val EyeOff: ImageVector by lazy {
        icon(
            "eyeOff",
            "M4,4l16,16",
            "M9.9,5.7a9.4,9.4 0 0,1 2.1,-0.2c6,0 9.5,6.5 9.5,6.5a17,17 0 0,1 -2.7,3.5",
            "M6.6,7.2C4,9 2.5,12 2.5,12s3.5,6.5 9.5,6.5c1.7,0 3.2,-0.5 4.5,-1.2",
            "M9.9,9.9a3,3 0 0,0 4.2,4.2",
        )
    }

    val Gift: ImageVector by lazy {
        icon(
            "gift",
            "M4.8,11.5h14.4v7.5a1.5,1.5 0 0,1 -1.5,1.5H6.3a1.5,1.5 0 0,1 -1.5,-1.5z",
            "M3.5,8h17v3.5h-17z",
            "M12,8v12.5",
            "M12,8c-1.2,-3.2 -2.8,-4.5 -4.3,-4.5a2.2,2.2 0 0,0 0,4.5z",
            "M12,8c1.2,-3.2 2.8,-4.5 4.3,-4.5a2.2,2.2 0 0,1 0,4.5z",
        )
    }

    val Copy: ImageVector by lazy {
        icon(
            "copy",
            "M10,8.5h8.5a1.5,1.5 0 0,1 1.5,1.5v8.5a1.5,1.5 0 0,1 -1.5,1.5H10a1.5,1.5 0 0,1 -1.5,-1.5V10A1.5,1.5 0 0,1 10,8.5z",
            "M15.5,5.5a1.5,1.5 0 0,0 -1.5,-1.5H5.5A1.5,1.5 0 0,0 4,5.5V14a1.5,1.5 0 0,0 1.5,1.5",
        )
    }

    /** Out of the app, to someone. */
    val Share: ImageVector by lazy { icon("share", "M12,14.5V3.5", "M8,7.5l4,-4l4,4", "M5,12v6.5a2,2 0 0,0 2,2h10a2,2 0 0,0 2,-2V12") }

    /** Into the phone: a copy to keep. */
    val Download: ImageVector by lazy { icon("download", "M12,3.5v11", "M8,10.5l4,4l4,-4", "M5,16v2.5a2,2 0 0,0 2,2h10a2,2 0 0,0 2,-2V16") }

    val Phone: ImageVector by lazy { icon("handset", "M8.2,3h7.6a1.7,1.7 0 0,1 1.7,1.7v14.6a1.7,1.7 0 0,1 -1.7,1.7H8.2a1.7,1.7 0 0,1 -1.7,-1.7V4.7A1.7,1.7 0 0,1 8.2,3z", "M10.7,17.8h2.6") }

    val Paper: ImageVector by lazy {
        icon("paper", "M7,3h7l4.5,4.5v12a1.5,1.5 0 0,1 -1.5,1.5H7a1.5,1.5 0 0,1 -1.5,-1.5v-15A1.5,1.5 0 0,1 7,3z", "M14,3v4.5h4.5", "M9,12.5h6", "M9,16.3h6")
    }

    val Code: ImageVector by lazy { icon("code", "M8.5,7.5L4,12l4.5,4.5", "M15.5,7.5L20,12l-4.5,4.5") }

    val Flag: ImageVector by lazy { icon("flag", "M6,21V3.8", "M6,4.5h12l-2.6,4l2.6,4H6") }

    val Cake: ImageVector by lazy {
        icon(
            "cake",
            "M4.5,20.5h15v-6.8a2.2,2.2 0 0,0 -2.2,-2.2H6.7a2.2,2.2 0 0,0 -2.2,2.2z",
            "M4.5,15.8c1.9,0 1.9,1.4 3.75,1.4S10.1,15.8 12,15.8s1.9,1.4 3.75,1.4S17.6,15.8 19.5,15.8",
            "M12,11.5V8.3",
            "M12,5v0.01",
        )
    }

    val Question: ImageVector by lazy { icon("question", circle(12f, 12f, 8.5f), "M9.6,9.6a2.45,2.45 0 1,1 3.7,2.1c-0.85,0.5 -1.3,0.95 -1.3,1.8", "M12,16.4v0.01") }

    /** Resting for a while. */
    val Moon: ImageVector by lazy { icon("moon", "M19.8,14.3A8.3,8.3 0 0,1 9.7,4.2a8.3,8.3 0 1,0 10.1,10.1z") }

    val Block: ImageVector by lazy { icon("block", circle(12f, 12f, 8.5f), "M6,6l12,12") }

    /** A trip. */
    val Suitcase: ImageVector by lazy {
        icon(
            "suitcase",
            "M5,8h14a1.5,1.5 0 0,1 1.5,1.5v9A1.5,1.5 0 0,1 19,20H5a1.5,1.5 0 0,1 -1.5,-1.5v-9A1.5,1.5 0 0,1 5,8z",
            "M9,8V5.5A1.5,1.5 0 0,1 10.5,4h3A1.5,1.5 0 0,1 15,5.5V8",
            "M3.5,13h17",
        )
    }

    /** Where the phone is. */
    val Target: ImageVector by lazy { icon("target", circle(12f, 12f, 6.3f), "M12,2.8v2.9", "M12,18.3v2.9", "M2.8,12h2.9", "M18.3,12h2.9", "M12,12v0.01") }

    val City: ImageVector by lazy {
        icon("city", "M3.5,20.5h17", "M5.5,20.5V6.2L12,3.5v17", "M12,9.5h6.5v11", "M8.8,9.5v0.01", "M8.8,13v0.01", "M8.8,16.5v0.01", "M15.3,13v0.01", "M15.3,16.5v0.01")
    }

    val Tag: ImageVector by lazy { icon("tag", "M12.7,3.5H19a1.5,1.5 0 0,1 1.5,1.5v6.3l-9,9a1.5,1.5 0 0,1 -2.1,0l-5.7,-5.7a1.5,1.5 0 0,1 0,-2.1z", "M16.2,7.8v0.01") }

    /** A café: a place with people. */
    val Cup: ImageVector by lazy { icon("cup", "M4.5,9.5h11.5v4.5a5,5 0 0,1 -5,5h-1.5a5,5 0 0,1 -5,-5z", "M16,10.8h1.4a2.4,2.4 0 0,1 0,4.8h-1.7", "M8,6.5V4.8", "M12.3,6.5V4.8") }

    val Card: ImageVector by lazy { icon("card", "M5,5.5h14A1.5,1.5 0 0,1 20.5,7v10a1.5,1.5 0 0,1 -1.5,1.5H5A1.5,1.5 0 0,1 3.5,17V7A1.5,1.5 0 0,1 5,5.5z", "M3.5,10h17", "M7,14.7h3.5") }

    /** A bug: something that does not work. */
    val Bug: ImageVector by lazy {
        icon(
            "bug",
            "M12,8a4.5,4.5 0 0,1 4.5,4.5v3a4.5,4.5 0 0,1 -9,0v-3A4.5,4.5 0 0,1 12,8z",
            "M9.3,8.7a2.8,2.8 0 0,1 5.4,0",
            "M12,12v7.8",
            "M4,14h3.5",
            "M16.5,14H20",
            "M4.8,8.5l2.9,2",
            "M19.2,8.5l-2.9,2",
            "M4.8,19.5l2.9,-2",
            "M19.2,19.5l-2.9,-2",
        )
    }

    val Bulb: ImageVector by lazy { icon("bulb", "M9,16.5c0,-1.6 -2.8,-3 -2.8,-6.7a5.8,5.8 0 0,1 11.6,0c0,3.7 -2.8,5.1 -2.8,6.7z", "M9.7,20.3h4.6") }

    /** Work under way. */
    val Tools: ImageVector by lazy {
        icon(
            "tools",
            "M14.4,6.6a4.2,4.2 0 0,1 5.3,-1.2l-2.6,2.7l1.8,1.8l2.6,-2.6a4.2,4.2 0 0,1 -5.6,5.2l-7.5,7.5a1.9,1.9 0 0,1 -2.7,-2.7l7.5,-7.5a4.2,4.2 0 0,1 1.2,-3.2z",
        )
    }

    private const val LINE = 1.8f

    /** A circle as path data. */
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
