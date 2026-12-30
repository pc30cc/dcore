package app.core.screens

import android.app.ActivityManager
import android.app.Application
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.Window
import androidx.activity.ComponentActivity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.test.core.app.ApplicationProvider
import app.core.BuildConfig
import app.core.media.LocalRemoteImages
import app.core.ui.components.LocalPhotoOrigins
import app.core.ui.components.LocalTabBarSpace
import app.core.ui.components.PhotoOrigins
import app.core.ui.theme.AppTheme
import app.core.ui.theme.Templates
import org.junit.After
import org.junit.Rule
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowWindowManagerImpl
import java.io.File
import java.util.Locale

/**
 * A screen on its own, looked at stop by stop: the screen in the theme the
 * night qualifier (or `SCREENS_TEMPLATE`) asks for, on a phone that blurs
 * glass, and what the window shows with every dialog over it. With
 * `SCREENS_DIR` set each stop is written there, as [ScreenTourTest] does.
 */
abstract class PictureTour {

    @get:Rule(order = 0) val fontScale = TourFontScale()
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

    protected val app: Application get() = ApplicationProvider.getApplicationContext()
    private val outDir: File? = System.getenv("SCREENS_DIR")?.takeIf { it.isNotBlank() }?.let(::File)
    private var shot = 0

    /** What the pictures of a test are called after, where one class looks at several things. */
    protected open val part: String get() = ""

    @After
    fun forgetPhotos() {
        TourPhotos.photoAliases = emptyMap()
    }

    /** Shows [content], with [photos] (files under `GALLERY_PHOTOS`) for the photo ids it names. */
    protected fun show(photos: Map<String, String>, content: @Composable () -> Unit) {
        // Robolectric reports no RAM, which the theme reads as a phone too small for glass.
        shadowOf(app.getSystemService(ActivityManager::class.java)).setMemoryInfo(ActivityManager.MemoryInfo().apply { totalMem = 8L shl 30 })
        TourPhotos.photoAliases = photos
        TourPhotos.install(app)
        compose.setContent {
            AppTheme(template = TourPhotos.template ?: Templates.of(if (isSystemInDarkTheme()) Templates.NEON else Templates.WHITE)) {
                CompositionLocalProvider(
                    LocalRemoteImages provides TourPhotos.enabled,
                    LocalPhotoOrigins provides remember { PhotoOrigins() },
                    LocalTabBarSpace provides 92.dp,
                    content = content,
                )
            }
        }
        compose.waitForIdle()
    }

    protected fun write(name: String) = save(name, screen())

    /** The activity with the windows over it. */
    protected fun screen(): Bitmap {
        val screen = copy(compose.activity.window)
        val views = Shadow.extract<ShadowWindowManagerImpl>(compose.activity.windowManager).views
        views.mapNotNull { windowOf(it) }.distinct().forEach { Canvas(screen).drawBitmap(copy(it), 0f, 0f, null) }
        return screen
    }

    private fun windowOf(view: View): Window? = when (view) {
        is DialogWindowProvider -> view.window
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { windowOf(view.getChildAt(it)) }
        else -> null
    }

    private fun copy(window: Window): Bitmap {
        val decor = window.decorView
        val bitmap = Bitmap.createBitmap(decor.width.coerceAtLeast(1), decor.height.coerceAtLeast(1), Bitmap.Config.ARGB_8888)
        PixelCopy.request(window, bitmap, { }, Handler(Looper.getMainLooper()))
        shadowOf(Looper.getMainLooper()).idle()
        return bitmap
    }

    protected fun save(name: String, bitmap: Bitmap) {
        val dir = outDir ?: return
        dir.mkdirs()
        val configuration = app.resources.configuration
        val dark = configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        val look = (TourPhotos.template?.id ?: if (dark) "dark" else "light") +
            (if (configuration.fontScale > 1f) String.format(Locale.ROOT, "-text%.1f", configuration.fontScale) else "") +
            if (bitmap.width < 800) "-small" else ""
        File(dir, String.format(Locale.ROOT, "%s-%s-%s%02d-%s.png", BuildConfig.STORE, look, part, ++shot, name))
            .outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
