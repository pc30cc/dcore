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
 * a folder of the cache and leave it a day later, long after the other app
 * has read its copy.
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

    private fun write(context: Context, picture: Bitmap, name: String): Uri {
        val folder = File(context.cacheDir, FOLDER).apply { mkdirs() }
        val old = System.currentTimeMillis() - KEEP_MS
        folder.listFiles()?.forEach { if (it.lastModified() < old) it.delete() }
        val file = File(folder, "$name.jpg")
        file.outputStream().use { check(picture.compress(Bitmap.CompressFormat.JPEG, QUALITY, it)) }
        return FileProvider.getUriForFile(context, "${context.packageName}.pictures", file)
    }
}
