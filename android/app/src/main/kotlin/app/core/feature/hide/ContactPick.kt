package app.core.feature.hide

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.ContactsContract.CommonDataKinds.Phone
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import app.core.common.runCatchingUnlessCancelled
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

/** The number somebody chose in their contacts, as it is written there, and what they call its owner. Neither says itself. */
class PickedNumber(val number: String, val name: String?) {
    override fun toString(): String = "PickedNumber(…)"
}

/**
 * The phone's own contacts, opened for one number. It needs no permission:
 * the app sees nobody there, and may read the one row the person chose
 * because they chose it.
 */
internal class PickContact : ActivityResultContract<Unit, Uri?>() {
    override fun createIntent(context: Context, input: Unit): Intent = Intent(Intent.ACTION_PICK, Phone.CONTENT_URI)

    /** Null when the person came back without choosing; a row nobody can read where something was chosen and did not arrive. */
    override fun parseResult(resultCode: Int, intent: Intent?): Uri? = if (resultCode == Activity.RESULT_OK) intent?.data ?: Uri.EMPTY else null
}

/**
 * What opens the contacts: [onPicked] hears what was chosen, [onMissing] that
 * this phone has nothing to choose from. They take a moment to come up, and a
 * second press in it does not open them twice.
 */
@Composable
internal fun rememberContactPick(onPicked: (Uri) -> Unit, onMissing: () -> Unit): () -> Unit {
    val picked by rememberUpdatedState(onPicked)
    val missing by rememberUpdatedState(onMissing)
    var away by remember { mutableStateOf(false) }
    val contacts = rememberLauncherForActivityResult(PickContact()) { uri ->
        away = false
        if (uri != null) picked(uri)
    }
    return remember(contacts) {
        fun() {
            if (away) return
            away = true
            try {
                contacts.launch(Unit)
            } catch (_: ActivityNotFoundException) {
                away = false
                missing()
            } catch (_: SecurityException) {
                // A contacts app that guards its door: the number can still be written.
                away = false
                missing()
            }
        }
    }
}

/** The number behind a chosen row; null where it cannot be read. */
internal suspend fun ContentResolver.pickedNumber(row: Uri, io: CoroutineDispatcher): PickedNumber? = withContext(io) {
    runCatchingUnlessCancelled {
        query(row, arrayOf(Phone.NUMBER, Phone.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0)?.let { PickedNumber(it, cursor.getString(1)) } else null
        }
    }.getOrNull()
}
