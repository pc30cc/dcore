package app.core.feature.verify

import app.core.common.Diag
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.UUID
import kotlin.coroutines.CoroutineContext

/**
 * The film of the person's face while it is on the phone: one at a time, in
 * the app's own cache, where no other app looks and no backup goes. It is
 * deleted the moment the server has it, when its page is left, when another
 * one is filmed, and whatever an ended process left behind at the next
 * start of the app ([sweep]).
 */
class FaceClips(
    private val dir: File,
    private val scope: CoroutineScope,
    private val diag: Diag,
    private val io: CoroutineContext = Dispatchers.IO,
) {
    /** The name of the one that stays; everything else in the folder goes. */
    @Volatile private var held: String? = null

    /** Where the next film goes; the one before it is deleted. */
    suspend fun fresh(): File = withContext(io) {
        val file = File(dir, "${UUID.randomUUID()}$KIND")
        held = file.name
        dir.mkdirs()
        clear()
        file
    }

    /** The film a page that came back still knows by its [name], if it is there. */
    suspend fun kept(name: String): File? = withContext(io) {
        // A name of this folder and nothing else.
        val file = File(dir, File(name).name)
        file.takeIf { it.isFile && it.length() > 0 }?.also { held = it.name }
    }

    /** There is no film any more. */
    fun forget() {
        held = null
        scope.launch(io) { clear() }
    }

    /**
     * What an ended process left. After a start of its own ([restored]
     * false) no page can still ask for a film, and all of it goes at once;
     * a page that is being brought back gets [RETURN_MS] to name its own.
     */
    suspend fun sweep(restored: Boolean) {
        if (restored) delay(RETURN_MS)
        withContext(io) { clear() }
    }

    private fun clear() {
        val gone = dir.listFiles()?.count { it.name != held && it.delete() } ?: 0
        if (gone > 0) diag.info(AREA, "deleted $gone")
    }

    companion object {
        private const val AREA = "FaceClips"
        private const val KIND = ".mp4"
        const val RETURN_MS = 30_000L

        /** Its folder in the app's cache. */
        const val FOLDER = "face-check"
    }
}
