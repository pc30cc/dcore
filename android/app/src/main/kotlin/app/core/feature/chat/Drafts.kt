package app.core.feature.chat

import app.core.model.Id
import app.core.model.PublicUid
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.update

/**
 * What was typed in a thread and not sent, while the app runs: it is in the
 * composer again when the thread is opened again, and the chat's row says
 * that it waits there. By account and by conversation; it is stored and sent
 * nowhere.
 */
class Drafts {
    private data class Key(val me: PublicUid, val conversation: Id)

    private val kept = MutableStateFlow<Map<Key, String>>(emptyMap())

    /** The thread was left with [text] in its composer; without words nothing waits. */
    fun keep(me: PublicUid, conversation: Id, text: String) {
        val key = Key(me, conversation)
        kept.update { if (text.isBlank()) it - key else it + (key to text) }
    }

    fun of(me: PublicUid, conversation: Id): String = kept.value[Key(me, conversation)].orEmpty()

    /** [me]'s, by conversation. */
    fun of(me: PublicUid): Flow<Map<Id, String>> =
        kept.map { all -> all.entries.filter { it.key.me == me }.associate { it.key.conversation to it.value } }.distinctUntilChanged()

    companion object {
        /** The app's own. */
        val shared = Drafts()
    }
}
