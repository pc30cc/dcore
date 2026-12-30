package app.core.crash

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.CoreApp
import app.core.ui.nav.ChatKey
import app.core.ui.nav.FirstChatKey
import app.core.ui.nav.MainKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** The app's own start: a crash is written down before anything of the app stands, and says nothing of anybody. */
@RunWith(AndroidJUnit4::class)
class CrashStartTest {

    private val app = ApplicationProvider.getApplicationContext<CoreApp>()
    private val folder = File(app.noBackupFilesDir, CrashShelf.FOLDER)

    /** The whole of the app hangs on this one; a crash report must not need it. */
    private val theAppStands: Boolean
        get() = CoreApp::class.java.getDeclaredField("graph\$delegate").apply { isAccessible = true }.let { (it.get(app) as Lazy<*>).isInitialized() }

    @Test
    fun aCrashBeforeTheAppStandsIsWrittenDown() {
        val handler = Thread.getDefaultUncaughtExceptionHandler() as CrashHandler
        val written = "Salam, write to somebody@example.org or call 0912 345 6789"
        // What ends the app in the end is not this test's business.
        CrashHandler(next = null, write = { error -> handler.write(error) })
            .uncaughtException(Thread.currentThread(), IllegalStateException(written, NumberFormatException("For input string: \"$written\"")))

        val files = folder.walk().filter { it.isFile }.toList()
        assertEquals("$files", 1, files.count { it.name.endsWith(".json") })
        for (file in files) {
            val text = file.readText()
            for (part in listOf("Salam", "somebody", "example", "@", "0912", "345 6789", "input string")) assertFalse("$part in ${file.name}", part in text)
        }
        assertTrue("java.lang.NumberFormatException" in files.single { it.name.endsWith(".json") }.readText())
        assertFalse(theAppStands)
    }

    @Test
    fun aScreenIsCalledByItsKindAndNeverByWhatIsOnIt() {
        assertEquals(Crashes.TABS, nameOf(MainKey))
        assertEquals("Chat", nameOf(ChatKey("01JD3K8Z7Q9VW4X2M6N5B1C0AE")))
        assertEquals("FirstChat", nameOf(FirstChatKey(peerId = "912345678")))
        assertNull(nameOf(null))
        assertNull("a name of no class", nameOf(object {}))
        assertNull(nameOf(7..9).takeIf { it != "IntRange" })
    }
}
