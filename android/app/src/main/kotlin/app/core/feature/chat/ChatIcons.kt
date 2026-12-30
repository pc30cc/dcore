package app.core.feature.chat

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** The glyphs only the chat draws, in the hand of [app.core.ui.icons.AppIcons]: a 24 dp grid, a 1.8 dp line, round ends. */
internal object ChatIcons {

    val Copy: ImageVector by lazy {
        line("chatCopy", "M10,8.5h7.5a2.2,2.2 0 0,1 2.2,2.2v7.6a2.2,2.2 0 0,1 -2.2,2.2H10a2.2,2.2 0 0,1 -2.2,-2.2v-7.6A2.2,2.2 0 0,1 10,8.5z", "M4.6,15V6.2A2.2,2.2 0 0,1 6.8,4h7.4")
    }

    /** A report. */
    val Flag: ImageVector by lazy { line("chatFlag", "M5.5,21V4", "M5.5,4.8h12.2l-2.6,4.1l2.6,4.1H5.5") }

    val Block: ImageVector by lazy { line("chatBlock", circle(12f, 12f, 8.5f), "M6,6l12,12") }

    /** The match is over: a heart with a crack down its middle. */
    val HeartBroken: ImageVector by lazy {
        line(
            "chatHeartBroken",
            "M12,20.2c0,0 -7.6,-4.4 -9.3,-9.3C1.5,7.4 3.8,4.3 7.2,4.3c2,0 3.5,1.1 4.8,2.9c1.3,-1.8 2.8,-2.9 4.8,-2.9c3.4,0 5.7,3.1 4.5,6.6c-1.7,4.9 -9.3,9.3 -9.3,9.3z",
            "M12,7.4l-1.9,3.2l3.4,1.8l-1.9,3.4",
        )
    }

    /** A message taken back: an arrow that turns round to where it came from. */
    val TakeBack: ImageVector by lazy { mirrored("chatTakeBack", "M9,14.5L4.5,10L9,5.5", "M4.5,10h9.7a5.2,5.2 0 0,1 0,10.4H11") }

    /** GIF, spelt in a frame. */
    val Gif: ImageVector by lazy {
        line(
            "chatGif",
            "M6,5h12a3,3 0 0,1 3,3v8a3,3 0 0,1 -3,3H6a3,3 0 0,1 -3,-3V8a3,3 0 0,1 3,-3z",
            "M9.9,10.3a2.2,2.2 0 1,0 0.3,2.5H8.6",
            "M12.7,9.6v4.8",
            "M15.2,14.4V9.6h2.6",
            "M15.2,12.1h2.1",
        )
    }

    /** A call that went out, and one that came in: arrows the way the words read. */
    val CallOut: ImageVector by lazy { mirrored("chatCallOut", "M6.5,17.5L17,7", "M8.8,6.6H17.4V15.2") }
    val CallIn: ImageVector by lazy { mirrored("chatCallIn", "M17.5,6.5L7,17", "M6.6,8.8V17.4H15.2") }

    /** What sends: a folded paper plane, pointing the way the words go. */
    val Send: ImageVector by lazy {
        ImageVector.Builder("chatSend", 24.dp, 24.dp, 24f, 24f, autoMirror = true)
            .addPath(
                pathData = addPathNodes("M4.2,5.1L20.4,12L4.2,18.9l1.9,-5.7L13.2,12L6.1,10.8z"),
                fill = SolidColor(Color.Black),
                stroke = SolidColor(Color.Black),
                strokeLineWidth = 1.7f,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
            .build()
    }

    private fun circle(cx: Float, cy: Float, r: Float): String = "M${cx - r},${cy}a$r,$r 0 1,0 ${2 * r},0a$r,$r 0 1,0 ${-2 * r},0z"

    private fun line(name: String, vararg parts: String): ImageVector = build(name, false, parts)

    private fun mirrored(name: String, vararg parts: String): ImageVector = build(name, true, parts)

    private fun build(name: String, mirror: Boolean, parts: Array<out String>): ImageVector {
        val builder = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f, autoMirror = mirror)
        for (part in parts) {
            builder.addPath(
                pathData = addPathNodes(part),
                stroke = SolidColor(Color.Black),
                strokeLineWidth = 1.8f,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }
        return builder.build()
    }
}
