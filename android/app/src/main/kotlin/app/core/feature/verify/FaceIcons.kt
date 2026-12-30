package app.core.feature.verify

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp
import app.core.ui.components.VerifiedMark

/** The icons only the face check uses, drawn as the app's own set is (`AppIcons`): 24 dp, a 1.8 dp line, round caps and joins. */
internal object FaceIcons {

    /** A face in the camera's frame: the face check itself. */
    val Face: ImageVector by lazy {
        icon(
            "face",
            "M4,8.2V6.5A2.5,2.5 0 0,1 6.5,4h1.7",
            "M15.8,4h1.7A2.5,2.5 0 0,1 20,6.5v1.7",
            "M20,15.8v1.7a2.5,2.5 0 0,1 -2.5,2.5h-1.7",
            "M8.2,20H6.5A2.5,2.5 0 0,1 4,17.5v-1.7",
            "M9.2,9.4v0.9",
            "M14.8,9.4v0.9",
            "M8.8,14.2c0.9,1.2 2,1.8 3.2,1.8s2.3,-0.6 3.2,-1.8",
        )
    }

    /** The badge as a place still empty: its outline with the check. */
    val Seal: ImageVector by lazy { icon("seal", VerifiedMark.SEAL, VerifiedMark.CHECK, scale = 0.92f) }

    /** Where it is bright. */
    val Sun: ImageVector by lazy {
        icon(
            "sun",
            "M12,8a4,4 0 1,0 0,8a4,4 0 1,0 0,-8z",
            "M12,3v1.6", "M12,19.4v1.6", "M3,12h1.6", "M19.4,12h1.6",
            "M5.6,5.6l1.1,1.1", "M17.3,17.3l1.1,1.1", "M18.4,5.6l-1.1,1.1", "M6.7,17.3l-1.1,1.1",
        )
    }

    /** Slowly, and all the way. */
    val Slow: ImageVector by lazy { icon("slow", "M4.5,14.5a7.5,7.5 0 0,1 15,0", "M12,14.5l3.2,-3.6", "M4.5,18.5h15") }

    private fun icon(name: String, vararg lines: String, scale: Float = 1f): ImageVector =
        ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply {
            addGroup(pivotX = 12f, pivotY = 12f, scaleX = scale, scaleY = scale)
            for (line in lines) {
                addPath(
                    pathData = addPathNodes(line),
                    stroke = SolidColor(Color.Black),
                    strokeLineWidth = 1.8f,
                    strokeLineCap = StrokeCap.Round,
                    strokeLineJoin = StrokeJoin.Round,
                )
            }
            clearGroup()
        }.build()
}
