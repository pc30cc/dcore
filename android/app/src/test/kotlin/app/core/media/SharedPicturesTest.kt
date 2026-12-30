package app.core.media

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Starts the provider of shared pictures as a phone does with the app, from
 * what the manifest says of it. The library remembers its folder for as long
 * as the process lives, and Robolectric gives each test in it another.
 */
internal fun Application.startPictureProvider() {
    val info = packageManager.resolveContentProvider("$packageName.pictures", PackageManager.GET_META_DATA)
    Robolectric.buildContentProvider(SharedPictureProvider::class.java).create(info)
}

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class SharedPicturesTest {
    private val app: Application = ApplicationProvider.getApplicationContext()

    /** A share sheet is opened from a page, never from the app itself. */
    private val page: Activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    private val picture = Bitmap.createBitmap(12, 15, Bitmap.Config.ARGB_8888)

    @Before
    fun start() = app.startPictureProvider()

    /** What the share sheet was opened on. */
    private fun sent(): Intent {
        val chooser = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_CHOOSER, chooser.action)
        return chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)!!
    }

    @Test
    fun `another app is lent the picture and gets the words with it`() = runBlocking {
        assertTrue(SharedPictures.send(page, picture, "ticket", "To a friend", "Come along"))

        val sent = sent()
        assertEquals("image/jpeg", sent.type)
        assertEquals("Come along", sent.getStringExtra(Intent.EXTRA_TEXT))
        assertTrue(sent.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
        val lent = sent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)!!
        assertEquals(lent, sent.clipData!!.getItemAt(0).uri)
        // Read as the other app reads it, through the provider of the manifest.
        val read = app.contentResolver.openInputStream(lent)!!.use { BitmapFactory.decodeStream(it) }
        assertEquals(12 to 15, read.width to read.height)
    }

    @Test
    fun `a picture without words is sent as nothing but a picture`() = runBlocking {
        assertTrue(SharedPictures.send(page, picture, "couplet", "To a friend"))
        assertNull(sent().getStringExtra(Intent.EXTRA_TEXT))
    }

    @Test
    fun `yesterday's pictures are gone with the next one`() = runBlocking {
        val folder = File(app.cacheDir, "shared-pictures").apply { mkdirs() }
        val old = File(folder, "old.jpg").apply { writeText("old") }
        old.setLastModified(System.currentTimeMillis() - TimeUnit.HOURS.toMillis(25))
        val fresh = File(folder, "fresh.jpg").apply { writeText("fresh") }
        assertTrue(SharedPictures.send(page, picture, "ticket", "To a friend"))
        assertFalse(old.exists())
        assertTrue(fresh.exists())
    }

    @Test
    fun `yesterday's go with a start of the app and all of them with the account`() = runBlocking {
        val folder = File(app.cacheDir, "shared-pictures").apply { mkdirs() }
        val old = File(folder, "old.jpg").apply { writeText("old") }
        old.setLastModified(System.currentTimeMillis() - TimeUnit.HOURS.toMillis(25))
        val fresh = File(folder, "fresh.jpg").apply { writeText("fresh") }
        SharedPictures.sweep(app)
        assertFalse(old.exists())
        assertTrue(fresh.exists())
        SharedPictures.forget(app)
        assertFalse(fresh.exists())
    }
}
