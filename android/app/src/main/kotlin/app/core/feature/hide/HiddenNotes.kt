package app.core.feature.hide

import app.core.model.Id
import app.core.model.Wire
import app.core.storage.SecretStore
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable

/**
 * What this phone knows the hidden people by. The server has no number and
 * no name, only a row and its day, so who a row is stands here and nowhere
 * else: the name the person gave it, and the last two digits of its number,
 * never more of it (the phone may be in the wrong hands). With them the list
 * as it was last read, so that it is there at once and without a connection.
 *
 * Sealed like a credential under a neutral name. It belongs to one account
 * and is gone once the session ends or somebody else signs in.
 */
class HiddenNotes(private val store: SecretStore) {
    @Serializable
    data class Row(val id: Id, val at: Long, val name: String? = null, val tail: String? = null) {
        override fun toString(): String = "Row(…)"
    }

    /** The list of [account], and how many numbers were new on the last [day] one was (since 1970, UTC, as the server counts them). */
    @Serializable
    data class Page(val account: Id, val rows: List<Row> = emptyList(), val day: Long = 0, val spent: Int = 0)

    /** One at a time: a write that is under way ends before it all is forgotten. */
    private val turn = Mutex()

    /** Whose list it is; nobody's once it was forgotten, so that an answer that comes late writes nothing. */
    private var whose: Id? = null

    /** What was kept for [account], or null; what was somebody else's is thrown away. */
    suspend fun of(account: Id): Page? = turn.withLock {
        whose = account
        val raw = store.readSecret(KEY) ?: return null
        val page = runCatching { Wire.json.decodeFromString(Page.serializer(), raw) }.getOrNull()
        if (page?.account == account) return page
        store.writeSecret(KEY, null)
        return null
    }

    suspend fun keep(page: Page) = turn.withLock {
        if (page.account == whose) store.writeSecret(KEY, Wire.json.encodeToString(Page.serializer(), page))
    }

    suspend fun forget() = turn.withLock {
        whose = null
        store.writeSecret(KEY, null)
    }

    private companion object {
        const val KEY = "hide.list"
    }
}
