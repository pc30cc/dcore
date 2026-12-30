package app.core.feature.hints

import app.core.common.runCatchingUnlessCancelled
import app.core.model.Id
import app.core.storage.SecretStore
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json

/**
 * Matches nobody has written in yet, as this phone keeps them: the first
 * words each was offered, and whether it was offered them again.
 *
 * The words are made from the other's profile, which the app forgets when it
 * is closed and does not read again by itself (a profile read is a visit the
 * other person hears about). So the sentences themselves wait here, sealed
 * like a credential, until somebody writes or the account leaves the phone:
 * the thread opened in the evening still knows what the two have in common.
 */
class QuietMatches(private val store: SecretStore) {
    @Serializable
    private data class Quiet(val id: Id, val words: List<String> = emptyList(), val again: Boolean = false)

    private val lock = Mutex()

    /** [words] were offered in [conversation]. */
    suspend fun keep(conversation: Id, words: List<String>) {
        if (words.isEmpty()) return
        change(conversation) { it.copy(words = words) }
    }

    /** What [conversation] was offered before; empty when nothing is known of it. */
    suspend fun words(conversation: Id): List<String> = lock.withLock { read().firstOrNull { it.id == conversation }?.words.orEmpty() }

    /** Whether a silent [conversation] is offered the best of them once more: true the first time it is asked, and never again. */
    suspend fun again(conversation: Id): Boolean {
        var first = false
        change(conversation) { quiet ->
            first = !quiet.again
            quiet.copy(again = true)
        }
        return first
    }

    /** Somebody wrote in [conversation]. */
    suspend fun forget(conversation: Id) = forget(setOf(conversation))

    /** [conversations] are quiet no more, or not on this phone any more: what they were offered goes. */
    suspend fun forget(conversations: Set<Id>) = lock.withLock {
        val all = read()
        val left = all.filter { it.id !in conversations }
        if (left.size != all.size) write(left)
    }

    suspend fun clear() = lock.withLock { write(emptyList()) }

    private suspend fun change(conversation: Id, change: (Quiet) -> Quiet) = lock.withLock {
        val all = read()
        val known = all.firstOrNull { it.id == conversation } ?: Quiet(conversation)
        val changed = change(known)
        if (changed != all.lastOrNull()) write((all.filter { it.id != conversation } + changed).takeLast(MOST))
    }

    private suspend fun read(): List<Quiet> =
        store.readSecret(NAME)?.let { text -> runCatchingUnlessCancelled { json.decodeFromString(list, text) }.getOrNull() }.orEmpty()

    /** On a phone with no room left they are lost, and nothing else is: who asked goes on with their chat. */
    private suspend fun write(all: List<Quiet>) {
        runCatchingUnlessCancelled { store.writeSecret(NAME, if (all.isEmpty()) null else json.encodeToString(list, all)) }
    }

    companion object {
        private const val NAME = "hints.quiet"
        private val json = Json { ignoreUnknownKeys = true }
        private val list = ListSerializer(Quiet.serializer())

        /** Matches kept at most, the latest offered. */
        const val MOST = 30
    }
}

