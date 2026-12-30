package app.core.testing

import android.view.View
import android.view.WindowManager
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowWindowManagerImpl

/** The bars of a phone and a keyboard [dp] tall, for the [page] and for the window of a sheet that is over it. */
internal fun ComposeContentTestRule.keyboard(page: View, dp: Int) {
    runOnUiThread {
        val windows = Shadow.extract<ShadowWindowManagerImpl>(page.context.getSystemService(WindowManager::class.java)).views
        fun px(dp: Int) = (dp * density.density).toInt()
        val insets = WindowInsetsCompat.Builder()
            .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, px(24), 0, 0))
            .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, px(24)))
            .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, px(dp)))
            .setVisible(WindowInsetsCompat.Type.ime(), dp > 0)
            .build()
        (listOf(page) + windows).distinct().forEach { ViewCompat.dispatchApplyWindowInsets(it, insets) }
    }
    waitForIdle()
}
