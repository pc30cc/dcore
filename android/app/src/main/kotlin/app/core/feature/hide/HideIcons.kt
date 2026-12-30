package app.core.feature.hide

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** The icons only «پنهان از آشناها» uses, drawn as the app's own set is (`AppIcons`): 24 dp, a 1.8 dp line, round caps and joins. */
internal object HideIcons {

    /** Somebody who does not see: crossed out as the eye and the bell are ([app.core.feature.settings.PageIcons]). */
    val PersonOff: ImageVector by lazy {
        icon(
            "personOff",
            "M4,4l16,16",
            "M12,4.4a3.8,3.8 0 1,0 0,7.6a3.8,3.8 0 1,0 0,-7.6z",
            "M4.7,20c0.7,-3.5 3.6,-5.5 7.3,-5.5c1.4,0 2.7,0.3 3.8,0.8",
        )
    }

    /** The phone's own contacts: a book with somebody in it. */
    val Contacts: ImageVector by lazy {
        icon(
            "contacts",
            "M6.5,3.5h9.5a2,2 0 0,1 2,2v13a2,2 0 0,1 -2,2h-9.5a2,2 0 0,1 -2,-2v-13a2,2 0 0,1 2,-2z",
            "M11.2,7.8a2.1,2.1 0 1,0 0,4.2a2.1,2.1 0 1,0 0,-4.2z",
            "M7.8,16.6c0.3,-1.6 1.7,-2.6 3.4,-2.6s3.1,1 3.4,2.6",
            "M20.6,7.2v2.2",
            "M20.6,12.4v2.2",
        )
    }

    /** The keys a number is written with. A path of no length is a dot as wide as the line. */
    val Keys: ImageVector by lazy {
        val rows = listOf(5.2f, 10f, 14.8f)
        val keys = rows.flatMap { y -> listOf(6.4f, 12f, 17.6f).map { x -> x to y } } + (12f to 19.6f)
        icon("keys", *keys.map { (x, y) -> "M$x,${y}v0.01" }.toTypedArray(), width = 2.9f)
    }

    private fun icon(name: String, vararg lines: String, width: Float = 1.8f): ImageVector =
        ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply {
            for (line in lines) {
                addPath(
                    pathData = addPathNodes(line),
                    stroke = SolidColor(Color.Black),
                    strokeLineWidth = width,
                    strokeLineCap = StrokeCap.Round,
                    strokeLineJoin = StrokeJoin.Round,
                )
            }
        }.build()
}

/** An icon before words in [style], in the middle of their first line however large the letters are; it takes [width] beside them. */
@Composable
internal fun LineIcon(icon: ImageVector, style: TextStyle, tint: Color, size: Dp, width: Dp = size) {
    Box(Modifier.width(width).heightIn(min = with(LocalDensity.current) { style.lineHeight.toDp() }), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(size))
    }
}
