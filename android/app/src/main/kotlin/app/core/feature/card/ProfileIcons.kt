package app.core.feature.card

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp
import app.core.model.Intention
import app.core.ui.icons.AppIcons

/** The glyphs of the facts on a profile, drawn as [AppIcons] draws its: 24 dp, a 1.8 dp line, round ends. */
internal object ProfileIcons {
    val Job: ImageVector by lazy {
        glyph(
            "job",
            "M4.8,8.3h14.4a1.8,1.8 0 0,1 1.8,1.8v7.6a2,2 0 0,1 -2,2H5a2,2 0 0,1 -2,-2v-7.6a1.8,1.8 0 0,1 1.8,-1.8z",
            "M8.6,8.3V6.4a1.9,1.9 0 0,1 1.9,-1.9h3a1.9,1.9 0 0,1 1.9,1.9v1.9",
            "M3,12.8c2.8,1.3 5.8,1.9 9,1.9s6.2,-0.6 9,-1.9",
        )
    }
    val Smoke: ImageVector by lazy {
        glyph(
            "smoke",
            "M3,15.4h12.6v3.6H3z",
            "M18.5,15.4V19",
            "M21.2,15.4V19",
            "M18.5,12.2c0,-1.7 -1,-2.5 -2.4,-2.5h-1c-1.5,0 -2.4,-0.9 -2.4,-2.2s0.9,-2.3 2.2,-2.3",
            "M21.2,12.2v-0.9c0,-2.3 -1.4,-3.8 -3.5,-4.1",
        )
    }
    val Drink: ImageVector by lazy {
        glyph("drink", "M6.8,3.8h10.4l-0.8,6.2a4.4,4.4 0 0,1 -8.8,0z", "M12,14.4v5.8", "M8.4,20.2h7.2", "M7.4,8.4h9.2")
    }
    val Child: ImageVector by lazy {
        glyph(
            "child",
            "M4,12.4a8,8 0 1,0 16,0a8,8 0 1,0 -16,0z",
            "M9,14.8c0.8,0.9 1.8,1.4 3,1.4s2.2,-0.5 3,-1.4",
            "M9.2,11.2v0.1",
            "M14.8,11.2v0.1",
            "M12,4.4c1.5,0.4 2.1,1.7 1.3,2.8",
        )
    }
    val House: ImageVector by lazy {
        glyph("house", "M3.6,11.2L12,4.2l8.4,7", "M5.8,9.6v8.2a2,2 0 0,0 2,2h8.4a2,2 0 0,0 2,-2V9.6", "M10,19.8v-4.6h4v4.6")
    }
    val Smile: ImageVector by lazy {
        glyph(
            "smile",
            "M3.6,12a8.4,8.4 0 1,0 16.8,0a8.4,8.4 0 1,0 -16.8,0z",
            "M8.4,14.2c0.9,1.4 2.1,2.1 3.6,2.1s2.7,-0.7 3.6,-2.1",
            "M9.2,9.8v0.4",
            "M14.8,9.8v0.4",
        )
    }
    val Shirt: ImageVector by lazy {
        glyph("shirt", "M8.4,4L3.8,6.4l1.4,4.4l2.4,-0.5v8.5a1,1 0 0,0 1,1h6.8a1,1 0 0,0 1,-1v-8.5l2.4,0.5l1.4,-4.4L15.6,4a3.7,3.7 0 0,1 -7.2,0z")
    }
    val Gift: ImageVector by lazy {
        glyph(
            "gift",
            "M3.6,8h16.8v3.6H3.6z",
            "M5.2,11.6v6.6a1.8,1.8 0 0,0 1.8,1.8h10a1.8,1.8 0 0,0 1.8,-1.8v-6.6",
            "M12,8v12",
            "M12,8C10.6,4.6 7.2,3.9 7.2,6c0,1.3 1.7,2 4.8,2z",
            "M12,8c1.4,-3.4 4.8,-4.1 4.8,-2c0,1.3 -1.7,2 -4.8,2z",
        )
    }
    val Food: ImageVector by lazy {
        glyph("food", "M5,3.8v4.4a2.7,2.7 0 0,0 5.4,0V3.8", "M7.7,3.8v16.4", "M16.6,20.2V3.8c2.2,1.4 3.1,4.4 3.1,8.4h-3.1")
    }
    val Sport: ImageVector by lazy {
        glyph("sport", "M3,10v4", "M6.2,7.2v9.6", "M17.8,7.2v9.6", "M21,10v4", "M6.2,12h11.6")
    }
    val Moon: ImageVector by lazy {
        glyph("moon", "M20,14.4A8.3,8.3 0 1,1 9.8,4.2a6.6,6.6 0 0,0 10.2,10.2z", "M17,3.6v3.8", "M15.1,5.5h3.8")
    }
    val Flag: ImageVector by lazy {
        glyph("flag", "M5.4,20.6V4", "M5.4,4.8c2.2,-1.1 4.4,-1.1 6.6,0s4.4,1.1 6.6,0v8.6c-2.2,1.1 -4.4,1.1 -6.6,0s-4.4,-1.1 -6.6,0")
    }
    /** A folded map: where somebody is from. */
    val Map: ImageVector by lazy {
        glyph("map", "M9,5L3.8,7.2v11.8L9,16.8l6,2.2l5.2,-2.2V5L15,7.2L9,5z", "M9,5v11.8", "M15,7.2V19")
    }
    val Languages: ImageVector by lazy {
        glyph("languages", "M3.6,5.8h9.2", "M8.2,3.6v2.2", "M10.8,5.8c-0.8,3.2 -3,5.7 -6.6,7.1", "M5.8,8.6c1,1.9 2.7,3.4 4.8,4.2", "M11.8,20.4l4.4,-9.8l4.4,9.8", "M13.4,17.2h5.6")
    }

    /** A name somewhere else: «@…». */
    val Handle: ImageVector by lazy {
        glyph("handle", "M8.2,12a3.8,3.8 0 1,0 7.6,0a3.8,3.8 0 1,0 -7.6,0z", "M15.8,8.4v4.9a2.4,2.4 0 0,0 4.8,0V12a8.6,8.6 0 1,0 -3.4,6.9")
    }
    val Note: ImageVector by lazy {
        glyph("note", "M9.2,17.4V6.6l9.6,-2.2v10.8", "M4.4,17.4a2.4,2.4 0 1,0 4.8,0a2.4,2.4 0 1,0 -4.8,0z", "M14,15.2a2.4,2.4 0 1,0 4.8,0a2.4,2.4 0 1,0 -4.8,0z")
    }

    /** A cake with its candle lit. */
    val Cake: ImageVector by lazy {
        glyph(
            "cake",
            "M4.6,19.6v-5.9a2.6,2.6 0 0,1 2.6,-2.6h9.6a2.6,2.6 0 0,1 2.6,2.6v5.9",
            "M4.6,15c1.23,1.4 2.47,1.4 3.7,0s2.47,-1.4 3.7,0 2.47,1.4 3.7,0 2.47,-1.4 3.7,0",
            "M3,19.6h18",
            "M12,11.1V7.9",
            "M12,2.9c1,1 1.4,1.6 1.4,2.2a1.4,1.4 0 1,1 -2.8,0c0,-0.6 0.4,-1.2 1.4,-2.2z",
        )
    }

    /** A line without an end: someone to stay with. */
    val Endless: ImageVector by lazy {
        glyph("endless", "M12,12c-1.9,-2.6 -3.5,-3.9 -5.4,-3.9a3.9,3.9 0 0,0 0,7.8c1.9,0 3.5,-1.3 5.4,-3.9s3.5,-3.9 5.4,-3.9a3.9,3.9 0 0,1 0,7.8c-1.9,0 -3.5,-1.3 -5.4,-3.9z")
    }

    private fun glyph(name: String, vararg lines: String): ImageVector {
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

    private const val LINE = 1.8f
}

/** The icon of a catalogue field by its [key]; the panel's own fields, whose keys the app does not know, share one. */
internal fun fieldIcon(key: String): ImageVector = when (key) {
    HEIGHT_KEY -> AppIcons.Height
    "education" -> AppIcons.Education
    "workplace" -> ProfileIcons.Job
    "smoking" -> ProfileIcons.Smoke
    "drinking" -> ProfileIcons.Drink
    "kids" -> ProfileIcons.Child
    "family_plans" -> ProfileIcons.House
    "personality" -> ProfileIcons.Smile
    "style" -> ProfileIcons.Shirt
    "love_language" -> ProfileIcons.Gift
    "food" -> ProfileIcons.Food
    "sports" -> ProfileIcons.Sport
    "pets" -> AppIcons.Paw
    "languages" -> ProfileIcons.Languages
    "birth_country" -> ProfileIcons.Flag
    ORIGIN_KEY -> ProfileIcons.Map
    "birth_month" -> ProfileIcons.Moon
    "religion" -> AppIcons.Book
    else -> AppIcons.Sparkle
}

/** The icon of what someone looks for. */
internal fun intentionIcon(intention: Intention): ImageVector = when (intention) {
    Intention.Serious -> ProfileIcons.Endless
    Intention.Marriage -> AppIcons.Rings
    Intention.Friendship -> AppIcons.Wave
    Intention.NotSure, Intention.Unknown -> AppIcons.Compass
}

/** The catalogue's key for where somebody is from. */
internal const val ORIGIN_KEY = "origin"

/** The catalogue's key for a height, also of one written before fields had units. */
internal const val HEIGHT_KEY = "height"
