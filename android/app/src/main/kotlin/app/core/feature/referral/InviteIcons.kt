package app.core.feature.referral

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** The two marks only the invitation needs, on the grid of the app's own icons (24 dp, 1.8 dp line, round ends). */
internal object InviteIcons {
    val Ticket: ImageVector by lazy {
        mark(
            "ticket",
            "M4.8,6h14.4a1.8,1.8 0 0,1 1.8,1.8v1.9a2.3,2.3 0 0,0 0,4.6v1.9a1.8,1.8 0 0,1 -1.8,1.8H4.8a1.8,1.8 0 0,1 -1.8,-1.8v-1.9a2.3,2.3 0 0,0 0,-4.6V7.8a1.8,1.8 0 0,1 1.8,-1.8z",
            "M14.6,9.2v0.9",
            "M14.6,13.9v0.9",
        )
    }

    /** A paper plane; it flies the way the page is read. */
    val Send: ImageVector by lazy { mark("send", "M20.4,3.6L10.2,13.8", "M20.4,3.6L14.2,20.4l-4,-6.6l-6.6,-4z", turns = true) }

    private fun mark(name: String, vararg lines: String, turns: Boolean = false): ImageVector {
        val builder = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f, autoMirror = turns)
        for (line in lines) {
            builder.addPath(addPathNodes(line), stroke = SolidColor(Color.Black), strokeLineWidth = 1.8f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
        }
        return builder.build()
    }
}
