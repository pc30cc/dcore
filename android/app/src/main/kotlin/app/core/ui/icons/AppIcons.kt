package app.core.ui.icons

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/**
 * The app's one drawn icon set: 24 dp, 1.8 dp line, round caps and joins,
 * with filled variants for the active tabs and the like heart. Drawn here,
 * not taken from an icon font, and never an emoji. Icons that point along
 * the reading direction (back, forward, chevrons) mirror in right-to-left
 * layouts; the rewind arrow (↶) never does.
 *
 * Paths are plain SVG path data on a 24 × 24 grid.
 */
object AppIcons {

    private class Spec(val d: String, val fill: Boolean, val hollow: Boolean = false)

    private fun line(d: String) = Spec(d, fill = false)
    private fun solid(d: String) = Spec(d, fill = true)

    /** Filled, with what lies inside another part of it left open. */
    private fun hollow(d: String) = Spec(d, fill = true, hollow = true)

    /** The line width on the 24-unit grid; a few small glyphs are drawn heavier, as the design draws them. */
    private const val LINE = 1.8f
    private const val LINE_BOLD = 2.4f
    private const val LINE_HEAVY = 3f

    /** A circle as path data. */
    private fun circle(cx: Float, cy: Float, r: Float): String =
        "M${cx - r},${cy}a$r,$r 0 1,0 ${2 * r},0a$r,$r 0 1,0 ${-2 * r},0z"

    private fun mirrored(name: String, vararg parts: Spec): ImageVector = build(name, true, parts)

    private fun icon(name: String, vararg parts: Spec): ImageVector = build(name, false, parts)

    private fun weighted(name: String, width: Float, vararg parts: Spec): ImageVector = build(name, false, parts, width)

    private fun build(name: String, mirror: Boolean, parts: Array<out Spec>, width: Float = LINE): ImageVector {
        val builder = ImageVector.Builder(
            name = name,
            defaultWidth = 24.dp,
            defaultHeight = 24.dp,
            viewportWidth = 24f,
            viewportHeight = 24f,
            autoMirror = mirror,
        )
        for (part in parts) {
            if (part.fill) {
                builder.addPath(pathData = addPathNodes(part.d), pathFillType = if (part.hollow) PathFillType.EvenOdd else PathFillType.NonZero, fill = SolidColor(Color.Black))
            } else {
                builder.addPath(
                    pathData = addPathNodes(part.d),
                    stroke = SolidColor(Color.Black),
                    strokeLineWidth = width,
                    strokeLineCap = StrokeCap.Round,
                    strokeLineJoin = StrokeJoin.Round,
                )
            }
        }
        return builder.build()
    }

    private const val HEART =
        "M12,20.2c0,0 -7.6,-4.4 -9.3,-9.3C1.5,7.4 3.8,4.3 7.2,4.3c2,0 3.5,1.1 4.8,2.9c1.3,-1.8 2.8,-2.9 4.8,-2.9c3.4,0 5.7,3.1 4.5,6.6c-1.7,4.9 -9.3,9.3 -9.3,9.3z"
    private const val STAR =
        "M12,2.9l2.8,5.7l6.3,0.9l-4.6,4.4l1.1,6.3L12,17.2l-5.6,3l1.1,-6.3L2.9,9.5l6.3,-0.9z"
    private const val HOME = "M4.5,10.6L12,4l7.5,6.6v8.1a1.8,1.8 0 0,1 -1.8,1.8H6.3a1.8,1.8 0 0,1 -1.8,-1.8z"
    private const val GEAR =
        "M10.3,3.5h3.4l0.5,2.4l1.6,0.9l2.3,-0.8l1.7,2.9l-1.8,1.6v1.9l1.8,1.6l-1.7,2.9l-2.3,-0.8l-1.6,0.9l-0.5,2.4h-3.4" +
            "l-0.5,-2.4l-1.6,-0.9l-2.3,0.8l-1.7,-2.9l1.8,-1.6v-1.9L4.2,8.9l1.7,-2.9l2.3,0.8l1.6,-0.9z"
    private const val CLOSE_A = "M6,6l12,12"
    private const val CLOSE_B = "M18,6L6,18"
    private const val CHECK = "M5,12.5l4.5,4.5L19,7.5"
    private const val SHIELD = "M12,3l7,2.8v5.4c0,4.4 -2.9,7.9 -7,9.8c-4.1,-1.9 -7,-5.4 -7,-9.8V5.8z"

    // Direction.
    val Back: ImageVector by lazy { mirrored("back", line("M19,12H5"), line("M11,6l-6,6l6,6")) }
    val Forward: ImageVector by lazy { mirrored("forward", line("M5,12h14"), line("M13,6l6,6l-6,6")) }
    val ChevronEnd: ImageVector by lazy { mirrored("chevronEnd", line("M9.5,6l6,6l-6,6")) }
    val ChevronDown: ImageVector by lazy { icon("chevronDown", line("M6,9.5l6,6l6,-6")) }
    val ChevronUp: ImageVector by lazy { icon("chevronUp", line("M6,14.5l6,-6l6,6")) }

    /** ↶, the same glyph everywhere (deck, paywall, sheets), never mirrored. */
    val Rewind: ImageVector by lazy {
        icon("rewind", line("M9,14.5L4,9.5l5,-5"), line("M4,9.5h10.5a5.5,5.5 0 0,1 0,11H11"))
    }

    // Actions.
    /** A quarter turn to the left: the crop's rotate. */
    val Rotate: ImageVector by lazy { icon("rotate", line("M4,12a8,8 0 1,0 8,-8a8.7,8.7 0 0,0 -6,2.4L4,8.5"), line("M4,4v4.5h4.5")) }
    val Close: ImageVector by lazy { icon("close", line(CLOSE_A), line(CLOSE_B)) }

    /** The remove mark on a photo tile (16 dp): 2.4 units. */
    val CloseBold: ImageVector by lazy { weighted("closeBold", LINE_BOLD, line(CLOSE_A), line(CLOSE_B)) }
    val Check: ImageVector by lazy { icon("check", line(CHECK)) }

    /** A chosen chip's check (17 dp): 2.4 units. */
    val CheckBold: ImageVector by lazy { weighted("checkBold", LINE_BOLD, line(CHECK)) }

    /** The check on a filled radio or checkbox (15-16 dp): 3 units. */
    val CheckHeavy: ImageVector by lazy { weighted("checkHeavy", LINE_HEAVY, line(CHECK)) }
    /** Delivered, and read in colour: two checks, one behind the other. */
    val CheckDouble: ImageVector by lazy { icon("checkDouble", line("M1.8,12.8l4.2,4.2L15.2,7.5"), line("M11.2,16.4l0.8,0.6L21.6,7.5")) }
    val Plus: ImageVector by lazy { icon("plus", line("M12,5v14"), line("M5,12h14")) }
    val Search: ImageVector by lazy { icon("search", line(circle(11f, 11f, 7f)), line("M20,20l-3.8,-3.8")) }
    val Pencil: ImageVector by lazy { icon("pencil", line("M14.5,5.5l4,4L8,20H4v-4z"), line("M12.5,7.5l4,4")) }

    /** Three solid dots. */
    val More: ImageVector by lazy {
        icon("more", solid(circle(5f, 12f, 2f)), solid(circle(12f, 12f, 2f)), solid(circle(19f, 12f, 2f)))
    }
    /** The voice answer's play: a solid triangle, never mirrored. */
    val Play: ImageVector by lazy { icon("play", solid("M8,5.2v13.6l10.8,-6.8z")) }
    val Pause: ImageVector by lazy { icon("pause", solid("M7,5h3.6v14h-3.6z"), solid("M13.4,5h3.6v14h-3.6z")) }
    val Trash: ImageVector by lazy {
        icon("trash", line("M4.5,6.5h15"), line("M9.5,6.5v-2h5v2"), line("M6.5,6.5l1,13h9l1,-13"), line("M10.5,10.5v5.5"), line("M13.5,10.5v5.5"))
    }
    val Tune: ImageVector by lazy {
        icon("tune", line("M4,7h9"), line("M19,7h1"), line(circle(16f, 7f, 2.5f)), line("M4,17h1"), line("M11,17h9"), line(circle(8f, 17f, 2.5f)))
    }

    /** The settings gear: a twelve-step outline round a 2.8-unit hub. */
    val Settings: ImageVector by lazy {
        icon(
            "settings",
            line(
                "M10.3,3.5h3.4l0.5,2.4l1.6,0.9l2.3,-0.8l1.7,2.9l-1.8,1.6v1.9l1.8,1.6l-1.7,2.9l-2.3,-0.8l-1.6,0.9l-0.5,2.4h-3.4" +
                    "l-0.5,-2.4l-1.6,-0.9l-2.3,0.8l-1.7,-2.9l1.8,-1.6v-1.9L4.2,8.9l1.7,-2.9l2.3,0.8l1.6,-0.9z",
            ),
            line(circle(12f, 12f, 2.8f)),
        )
    }

    /** Leaving the account: a door and the arrow out of it, along the reading direction. */
    val SignOut: ImageVector by lazy { mirrored("signOut", line("M13.5,4H7a2,2 0 0,0 -2,2v12a2,2 0 0,0 2,2h6.5"), line("M10.5,12H20M16.5,8.5L20,12l-3.5,3.5")) }

    // Swipe.
    val Heart: ImageVector by lazy { icon("heart", solid(HEART)) }
    val HeartLine: ImageVector by lazy { icon("heartLine", line(HEART)) }
    val Star: ImageVector by lazy { icon("star", solid(STAR)) }
    val StarLine: ImageVector by lazy { icon("starLine", line(STAR)) }
    val Bolt: ImageVector by lazy { icon("bolt", solid("M13.5,2.5L5,13.5h6.5l-1,8L19,10.5h-6.5z")) }

    // Tabs: line when idle, solid when selected.
    val Home: ImageVector by lazy { icon("home", line(HOME), line("M9.7,20v-5.2a1.3,1.3 0 0,1 1.3,-1.3h2a1.3,1.3 0 0,1 1.3,1.3V20")) }
    val HomeSolid: ImageVector by lazy {
        icon("homeSolid", hollow(HOME + "M9.9,20.9v-5.6a1.2,1.2 0 0,1 1.2,-1.2h1.8a1.2,1.2 0 0,1 1.2,1.2v5.6z"))
    }
    val SettingsSolid: ImageVector by lazy { icon("settingsSolid", hollow(GEAR + circle(12f, 11.35f, 2.6f)), line(GEAR)) }
    val Discover: ImageVector by lazy {
        icon("discover", line("M7,6h9a2,2 0 0,1 2,2v11a2,2 0 0,1 -2,2H7a2,2 0 0,1 -2,-2V8a2,2 0 0,1 2,-2z"), line("M9,3h8.5a2.5,2.5 0 0,1 2.5,2.5V16"))
    }
    val DiscoverSolid: ImageVector by lazy {
        icon("discoverSolid", solid("M7,6h9a2,2 0 0,1 2,2v11a2,2 0 0,1 -2,2H7a2,2 0 0,1 -2,-2V8a2,2 0 0,1 2,-2z"), line("M9,3h8.5a2.5,2.5 0 0,1 2.5,2.5V16"))
    }
    val Chat: ImageVector by lazy {
        mirrored("chat", line("M4,6.5a2.5,2.5 0 0,1 2.5,-2.5h11a2.5,2.5 0 0,1 2.5,2.5v8a2.5,2.5 0 0,1 -2.5,2.5H10l-4.5,3.5V17A2.5,2.5 0 0,1 4,14.5z"))
    }
    val ChatSolid: ImageVector by lazy {
        mirrored("chatSolid", solid("M4,6.5a2.5,2.5 0 0,1 2.5,-2.5h11a2.5,2.5 0 0,1 2.5,2.5v8a2.5,2.5 0 0,1 -2.5,2.5H10l-4.5,3.5V17A2.5,2.5 0 0,1 4,14.5z"))
    }
    val Profile: ImageVector by lazy { icon("profile", line(circle(12f, 8f, 4f)), line("M4.5,20.5c0.8,-3.8 3.9,-6 7.5,-6s6.7,2.2 7.5,6")) }
    val ProfileSolid: ImageVector by lazy { icon("profileSolid", solid(circle(12f, 8f, 4.6f)), solid("M3.8,21c0.6,-4.4 4,-7.2 8.2,-7.2s7.6,2.8 8.2,7.2z")) }

    /** The person silhouette that stands in for a missing photo (never initials). */
    val Person: ImageVector by lazy { icon("person", solid(circle(12f, 8.6f, 4.3f)), solid("M3.5,21c0.5,-4.5 4.1,-7.6 8.5,-7.6s8,3.1 8.5,7.6z")) }

    // Media and calls.
    val Camera: ImageVector by lazy { icon("camera", line("M4.5,8h3l2,-3h5l2,3h3a1.5,1.5 0 0,1 1.5,1.5v9a1.5,1.5 0 0,1 -1.5,1.5h-15A1.5,1.5 0 0,1 3,18.5v-9A1.5,1.5 0 0,1 4.5,8z"), line(circle(12f, 13.5f, 3.5f))) }
    /** A picture (the photo picker, a photo message). */
    val Image: ImageVector by lazy {
        icon(
            "image",
            line("M5,4.5h14a1.5,1.5 0 0,1 1.5,1.5v12a1.5,1.5 0 0,1 -1.5,1.5H5A1.5,1.5 0 0,1 3.5,18V6A1.5,1.5 0 0,1 5,4.5z"),
            line("M3.5,16l5,-5l4.5,4.5l2.5,-2.5l5,5"),
            line(circle(15.5f, 8.8f, 1.6f)),
        )
    }
    val Phone: ImageVector by lazy { icon("phone", line("M5,4h3.5l1.5,4l-2,1.5a12,12 0 0,0 6.5,6.5l1.5,-2l4,1.5V19a2,2 0 0,1 -2,2A16,16 0 0,1 3,6a2,2 0 0,1 2,-2z")) }
    val Video: ImageVector by lazy { icon("video", line("M5,6.5h8a2,2 0 0,1 2,2v7a2,2 0 0,1 -2,2H5a2,2 0 0,1 -2,-2v-7a2,2 0 0,1 2,-2z"), line("M15,10.5l6,-3.5v10l-6,-3.5")) }
    val VideoOff: ImageVector by lazy {
        icon("videoOff", line("M3.5,3.5l17,17"), line("M9,6.5h3.9a2.6,2.6 0 0,1 2.6,2.6v3.4l5,-3.1v7.2"), line("M15.5,15.4v0.5a2.6,2.6 0 0,1 -2.6,2.6H5.6A2.6,2.6 0 0,1 3,15.9V9.1c0,-1.2 0.8,-2.2 1.9,-2.5"))
    }
    val Mic: ImageVector by lazy { icon("mic", line("M12,3.5a3,3 0 0,1 3,3v5a3,3 0 0,1 -6,0v-5a3,3 0 0,1 3,-3z"), line("M5.6,11.5a6.4,6.4 0 0,0 12.8,0"), line("M12,18v2.6")) }
    val MicOff: ImageVector by lazy {
        icon(
            "micOff",
            line("M3.5,3.5l17,17"),
            line("M9,9v2.5a3,3 0 0,0 5,2.2"),
            line("M15,10.6V6.5a3,3 0 0,0 -5.6,-1.5"),
            line("M5.6,11.5a6.4,6.4 0 0,0 10.2,5.1"),
            line("M18.4,11.5c0,0.9 -0.2,1.7 -0.5,2.5"),
            line("M12,18v2.6"),
        )
    }
    /** Hang up: the handset turned down (filled), never mirrored. */
    val PhoneDown: ImageVector by lazy { icon("phoneDown", solid("M3.2,13.6c4.9,-4.4 12.7,-4.4 17.6,0l-1.6,2.9l-3.5,-0.6l-0.5,-2.4a9.3,9.3 0 0,0 -6.4,0l-0.5,2.4l-3.5,0.6z")) }
    val FlipCamera: ImageVector by lazy {
        icon(
            "flipCamera",
            line("M4,8.6A2.6,2.6 0 0,1 6.6,6h1.7l1.5,-2h4.4l1.5,2h1.7A2.6,2.6 0 0,1 20,8.6v7.8A2.6,2.6 0 0,1 17.4,19H6.6A2.6,2.6 0 0,1 4,16.4z"),
            line("M9.2,11.6a3,3 0 0,1 5.3,-1"),
            line("M14.8,13.2a3,3 0 0,1 -5.3,1"),
            line("M14.6,8.9v1.9h-1.9"),
            line("M9.4,15.9v-1.9h1.9"),
        )
    }
    val Speaker: ImageVector by lazy { icon("speaker", line("M4,9.5h3.2L12,5.5v13l-4.8,-4H4z"), line("M15.5,9.2a4,4 0 0,1 0,5.6"), line("M18,6.8a7.4,7.4 0 0,1 0,10.4")) }
    /** The speaker crossed out: sound off. */
    val SpeakerOff: ImageVector by lazy { icon("speakerOff", line("M4,9.5h3.2L12,5.5v13l-4.8,-4H4z"), line("M15.5,9.5l5,5"), line("M20.5,9.5l-5,5")) }
    /** A round bubble with its three dots cut out: writing to someone, on the actions under a photo. */
    val MessageSolid: ImageVector by lazy {
        icon(
            "messageSolid",
            hollow(
                "M12,3.4c5.2,0 9.3,3.5 9.3,8s-4.1,8 -9.3,8c-1.1,0 -2.2,-0.2 -3.2,-0.5L4.6,21c-0.6,0.3 -1.2,-0.2 -1.1,-0.8l0.7,-3.6" +
                    "C3.3,15.2 2.7,13.4 2.7,11.4c0,-4.5 4.1,-8 9.3,-8z" + circle(8f, 11.45f, 1.25f) + circle(12f, 11.45f, 1.25f) + circle(16f, 11.45f, 1.25f),
            ),
        )
    }

    /** A message (the call screen's way back to the chat). */
    val Message: ImageVector by lazy {
        mirrored("message", line("M6.8,4.4h10.4a3,3 0 0,1 3,3v6.9a3,3 0 0,1 -3,3h-6.1l-4.6,3.5v-3.5h0.3a3,3 0 0,1 -3,-3V7.4a3,3 0 0,1 3,-3z"))
    }

    // Safety and trust.
    val Shield: ImageVector by lazy { icon("shield", line(SHIELD), line("M9,12l2,2l4,-4")) }
    val ShieldAlert: ImageVector by lazy { icon("shieldAlert", line(SHIELD), line("M12,8v4.5"), line("M12,16v0.01")) }
    val Lock: ImageVector by lazy { icon("lock", line("M7,10.5h10a1.5,1.5 0 0,1 1.5,1.5v7a1.5,1.5 0 0,1 -1.5,1.5H7A1.5,1.5 0 0,1 5.5,19v-7A1.5,1.5 0 0,1 7,10.5z"), line("M8.5,10.5V8a3.5,3.5 0 0,1 7,0v2.5")) }
    val Eye: ImageVector by lazy { icon("eye", line("M2.5,12c0,0 3.5,-6.5 9.5,-6.5s9.5,6.5 9.5,6.5s-3.5,6.5 -9.5,6.5S2.5,12 2.5,12z"), line(circle(12f, 12f, 3f))) }
    val Mail: ImageVector by lazy { icon("mail", line("M5,6h14a1.5,1.5 0 0,1 1.5,1.5v9A1.5,1.5 0 0,1 19,18H5a1.5,1.5 0 0,1 -1.5,-1.5v-9A1.5,1.5 0 0,1 5,6z"), line("M4,7.5l8,5.5l8,-5.5")) }
    val Clock: ImageVector by lazy { icon("clock", line(circle(12f, 12f, 8.5f)), line("M12,7.5V12l3,2")) }
    val Globe: ImageVector by lazy { icon("globe", line(circle(12f, 12f, 8.5f)), line("M3.5,12h17"), line("M12,3.5c2.3,2.4 3.5,5.2 3.5,8.5s-1.2,6.1 -3.5,8.5c-2.3,-2.4 -3.5,-5.2 -3.5,-8.5S9.7,5.9 12,3.5z")) }
    val Bell: ImageVector by lazy { icon("bell", line("M6,16.5V11a6,6 0 0,1 12,0v5.5l1.5,1.5h-15z"), line("M10,20.5a2,2 0 0,0 4,0")) }
    val WifiOff: ImageVector by lazy { icon("wifiOff", line("M5,12.5a10,10 0 0,1 4,-2.3"), line("M14.5,10.2a10,10 0 0,1 4.5,2.3"), line("M8.5,16a5,5 0 0,1 7,0"), line("M12,19.5v0.01"), line("M4,4l16,16")) }
    /** Zooming out (the map). */
    val Minus: ImageVector by lazy { icon("minus", line("M5,12h14")) }
    /** People together: the social mode. */
    val People: ImageVector by lazy {
        icon(
            "people",
            line(circle(9f, 8.5f, 3.3f)),
            line("M3,20c0.4,-3.6 3,-6 6,-6s5.6,2.4 6,6"),
            line(circle(16.6f, 9.2f, 2.6f)),
            line("M15.9,14.1c2.7,0.3 4.6,2.5 5.1,5.9"),
        )
    }
    /** A raised hand: a wave in the social mode. */
    val Wave: ImageVector by lazy {
        icon(
            "wave",
            line("M8.5,12.5V6.8a1.5,1.5 0 0,1 3,0v4.7"),
            line("M11.5,11V5a1.5,1.5 0 0,1 3,0v6"),
            line("M14.5,11.2V6.8a1.5,1.5 0 0,1 3,0v6.7c0,4 -2.6,6.5 -6.1,6.5c-2.5,0 -4.2,-1.2 -5.5,-3.3l-2.2,-3.6a1.4,1.4 0 0,1 2.3,-1.6l2,2.5"),
            line("M19.5,3.5c0.9,0.6 1.5,1.5 1.7,2.6"),
        )
    }
    /** A folded map: the social map. */
    val MapFolded: ImageVector by lazy {
        icon("map", line("M3.5,6.5l5.5,-2l6,2l5.5,-2v13l-5.5,2l-6,-2l-5.5,2z"), line("M9,4.5v13"), line("M15,6.5v13"))
    }
    /** Rows: a list in place of the map. */
    val Rows: ImageVector by lazy {
        icon(
            "list",
            line("M9,7h11.5"), line("M9,12h11.5"), line("M9,17h11.5"),
            solid(circle(4.8f, 7f, 1.3f)), solid(circle(4.8f, 12f, 1.3f)), solid(circle(4.8f, 17f, 1.3f)),
        )
    }
    val Pin: ImageVector by lazy { icon("pin", line("M12,21c0,0 -6.5,-5.6 -6.5,-11a6.5,6.5 0 0,1 13,0c0,5.4 -6.5,11 -6.5,11z"), line(circle(12f, 10f, 2.3f))) }

    // Facts and interests.
    val Height: ImageVector by lazy { icon("height", line("M12,3.5v17"), line("M8.5,7l3.5,-3.5L15.5,7"), line("M8.5,17l3.5,3.5l3.5,-3.5")) }
    val Education: ImageVector by lazy { icon("education", line("M2.5,9.5L12,5l9.5,4.5L12,14z"), line("M6.5,11.5v4c1.5,1.4 3.5,2.2 5.5,2.2s4,-0.8 5.5,-2.2v-4"), line("M21.5,9.5v5")) }
    val Libra: ImageVector by lazy { icon("libra", line("M4,19h16"), line("M4,15h4.3a3.7,3.7 0 1,1 7.4,0H20")) }
    val Paw: ImageVector by lazy {
        icon(
            "paw",
            line("M12,12.5c-2.7,0 -5,2.3 -5,4.4c0,1.4 1.1,2.3 2.5,2.3c1,0 1.6,-0.5 2.5,-0.5s1.5,0.5 2.5,0.5c1.4,0 2.5,-0.9 2.5,-2.3c0,-2.1 -2.3,-4.4 -5,-4.4z"),
            line(circle(6.5f, 10f, 1.6f)), line(circle(9.7f, 6.3f, 1.7f)), line(circle(14.3f, 6.3f, 1.7f)), line(circle(17.5f, 10f, 1.6f)),
        )
    }
    val NoSmoking: ImageVector by lazy { icon("noSmoking", line("M3.5,14h11v3.5h-11z"), line("M17.5,14v3.5"), line("M20.5,14v3.5"), line("M4,5l16,15")) }
    val Book: ImageVector by lazy { icon("book", line("M12,6.5C10.5,5 8,4.5 4,4.5v14c4,0 6.5,0.5 8,2c1.5,-1.5 4,-2 8,-2v-14c-4,0 -6.5,0.5 -8,2z"), line("M12,6.5v14")) }
    val Film: ImageVector by lazy { icon("film", line("M5,4h14a1,1 0 0,1 1,1v14a1,1 0 0,1 -1,1H5a1,1 0 0,1 -1,-1V5a1,1 0 0,1 1,-1z"), line("M8,4v16"), line("M16,4v16"), line("M4,9h4"), line("M4,15h4"), line("M16,9h4"), line("M16,15h4")) }
    val Compass: ImageVector by lazy { icon("compass", line(circle(12f, 12f, 8.5f)), line("M15.5,8.5l-2,5l-5,2l2,-5z")) }
    /** Two rings: marriage. */
    val Rings: ImageVector by lazy { icon("rings", line(circle(8.8f, 14.2f, 5.6f)), line(circle(15.2f, 14.2f, 5.6f)), line("M7,5.2l1.8,-1.7l1.8,1.7l-1.8,2z")) }
    val Crown: ImageVector by lazy { icon("crown", line("M4,8l4,4l4,-6l4,6l4,-4l-1.5,10h-13z")) }
    val Quote: ImageVector by lazy {
        icon(
            "quote",
            solid("M4,17.5v-5c0,-3.4 1.8,-5.8 4.9,-6.8l0.7,1.6C7.7,8.2 6.9,9.6 6.8,11.2H9.5v6.3z"),
            solid("M13.5,17.5v-5c0,-3.4 1.8,-5.8 4.9,-6.8l0.7,1.6c-1.9,0.9 -2.7,2.3 -2.8,3.9H19v6.3z"),
        )
    }

    /** Four-point sparkle: shared interests, and any benefit the app has no icon for. */
    val Sparkle: ImageVector by lazy {
        icon("sparkle", line("M11,3.5l1.7,4.8l4.8,1.7l-4.8,1.7L11,16.5l-1.7,-4.8L4.5,10l4.8,-1.7z"), line("M18.5,14.5l0.8,2.2l2.2,0.8l-2.2,0.8l-0.8,2.2l-0.8,-2.2l-2.2,-0.8l2.2,-0.8z"))
    }
}
