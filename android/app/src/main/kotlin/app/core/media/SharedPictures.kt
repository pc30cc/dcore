package app.core.media

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import androidx.core.content.FileProvider
import app.core.R
import app.core.common.runCatchingUnlessCancelled
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/** Lends another app the one picture it was sent (res/xml/shared_picture_paths.xml: [SharedPictures]' folder only). */
class SharedPictureProvider : FileProvider(R.xml.shared_picture_paths)

/**
 * Pictures the app draws for somebody to send with another app. They lie in
 * a folder of the cache and leave it a day later ([sweep]), long after the
 * other app has read its copy, or with the account they were made for
 * ([forget]).
 */
object SharedPictures {
    private const val FOLDER = "shared-pictures"
    private const val KEEP_MS = 24 * 60 * 60_000L
    private const val QUALITY = 93

    /** Writes [picture] as [name].jpg and opens the system's share sheet on it, titled [title], with [text] to go under it; false when either failed. */
    suspend fun send(context: Context, picture: Bitmap, name: String, title: String, text: String? = null): Boolean {
        val uri = runCatchingUnlessCancelled { withContext(Dispatchers.IO) { write(context, picture, name) } }.getOrNull() ?: return false
        val send = Intent(Intent.ACTION_SEND)
            .setType("image/jpeg")
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        if (text != null) send.putExtra(Intent.EXTRA_TEXT, text)
        // The share sheet draws the picture from here.
        send.clipData = ClipData.newRawUri(null, uri)
        return runCatching { context.startActivity(Intent.createChooser(send, title)) }.isSuccess
    }

    /** Deletes those of yesterday and before: at a start of the app, for whoever never sends another. */
    suspend fun sweep(context: Context) = withContext(Dispatchers.IO) { clear(context, System.currentTimeMillis() - KEEP_MS) }

    /** Signed out: none of them stays, for a name and a code may stand on it. */
    suspend fun forget(context: Context) = withContext(Dispatchers.IO) { clear(context, before = Long.MAX_VALUE) }

    private fun clear(context: Context, before: Long) {
        folder(context).listFiles()?.forEach { if (it.lastModified() < before) it.delete() }
    }

    private fun folder(context: Context) = File(context.cacheDir, FOLDER)

    private fun write(context: Context, picture: Bitmap, name: String): Uri {
        clear(context, System.currentTimeMillis() - KEEP_MS)
        val file = File(folder(context).apply { mkdirs() }, "$name.jpg")
        file.outputStream().use { check(picture.compress(Bitmap.CompressFormat.JPEG, QUALITY, it)) }
        return FileProvider.getUriForFile(context, "${context.packageName}.pictures", file)
    }
}
