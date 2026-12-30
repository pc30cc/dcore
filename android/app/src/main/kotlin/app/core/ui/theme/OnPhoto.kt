package app.core.ui.theme

import androidx.compose.ui.graphics.Color

/**
 * Colours that lie on somebody's photograph. They are the same in both
 * templates, because what is under them does not change with the template.
 */
object OnPhoto {
    /** What is rare: a super like, a boost that runs. */
    val gold = Color(0xFFFFD166)

    /** Somebody online: brighter than the pages' green, so it is seen on any photo. */
    val online = Color(0xFF2FD07A)

    /** The pale one of the hearts that fly over a photo or the festive ground. */
    val blush = Color(0xFFFFB9D2)

    /** Words and icons on something white that lies on a photo. */
    val ink = Color(0xFF17131F)
}
