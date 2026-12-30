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
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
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

    /** Null when the person came back without choosing. */
    override fun parseResult(resultCode: Int, intent: Intent?): Uri? = intent?.data.takeIf { resultCode == Activity.RESULT_OK }
}

/** What opens the contacts: [onPicked] hears what was chosen, [onMissing] that this phone has nothing to choose from. */
@Composable
internal fun rememberContactPick(onPicked: (Uri) -> Unit, onMissing: () -> Unit): () -> Unit {
    val picked by rememberUpdatedState(onPicked)
    val missing by rememberUpdatedState(onMissing)
    val contacts = rememberLauncherForActivityResult(PickContact()) { uri -> if (uri != null) picked(uri) }
    return remember(contacts) {
        {
            try {
                contacts.launch(Unit)
            } catch (_: ActivityNotFoundException) {
                missing()
            } catch (_: SecurityException) {
                // A contacts app that guards its door: the number can still be written.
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
