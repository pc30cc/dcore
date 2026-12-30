package app.core.feature.paywall

import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.ComposeTestRule
import app.core.BuildConfig
import java.io.File

/**
 * The pictures of the offers' own pieces, for looking at: with
 * `SCREENS_DIR` set, what is on screen is written there as
 * `<store>-offer-<name>.png`; without it nothing is. Never committed.
 */
internal object OfferShots {
    private val dir: File? = System.getenv("SCREENS_DIR")?.takeIf { it.isNotBlank() }?.let(::File)

    fun take(compose: ComposeTestRule, name: String) {
        val dir = dir ?: return
        dir.mkdirs()
        val bitmap = compose.onAllNodes(isRoot())[0].captureToImage().asAndroidBitmap()
        File(dir, "${BuildConfig.STORE}-offer-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
