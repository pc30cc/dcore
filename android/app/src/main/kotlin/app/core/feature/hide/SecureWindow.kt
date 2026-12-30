package app.core.feature.hide

import android.view.WindowManager.LayoutParams.FLAG_SECURE
import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect

/**
 * While this is composed the app's window is this person's alone: not in a
 * screenshot, not in a recording and not among the recent apps. Whoever
 * takes the phone after them does not find the names there.
 */
@Composable
internal fun SecureWindow() {
    val window = LocalActivity.current?.window ?: return
    DisposableEffect(window) {
        // Somebody else's to take away, where it is there already.
        val mine = window.attributes.flags and FLAG_SECURE == 0
        if (mine) window.addFlags(FLAG_SECURE)
        onDispose { if (mine) window.clearFlags(FLAG_SECURE) }
    }
}
