package app.core.feature.verify

import app.core.common.runCatchingUnlessCancelled
import app.core.storage.SecretStore

/**
 * What this phone keeps of the face check between two visits, as plain
 * values under fixed neutral names: when to be quiet about it, and what to
 * celebrate once. Never the film, never an answer's words, and nothing of it
 * is sent anywhere. Gone with the sign-out. One that cannot be written (a
 * phone without room) is forgotten: the face check goes on, and is offered or
 * asked about once more than it had to be.
 */
class FaceMarks(private val store: SecretStore) {
    /** When the film that waits for its answer was sent; null when none waits. */
    suspend fun sentAt(): Long? = store.read(SENT)?.toLongOrNull()

    suspend fun setSentAt(at: Long?) = put(SENT, at?.toString())

    /** When the person put it off («بعداً»); null when they never did. */
    suspend fun laterAt(): Long? = store.read(LATER)?.toLongOrNull()

    suspend fun setLaterAt(at: Long?) = put(LATER, at?.toString())

    /** Whether the last answer before the yes promised a super like with it. */
    suspend fun gift(): Boolean = store.read(GIFT) != null

    suspend fun setGift(promised: Boolean) = put(GIFT, if (promised) "1" else null)

    /** The yes that was already celebrated, by its time. */
    suspend fun celebrated(): Long? = store.read(CELEBRATED)?.toLongOrNull()

    suspend fun setCelebrated(at: Long) = put(CELEBRATED, at.toString())

    suspend fun clear() = listOf(SENT, LATER, GIFT, CELEBRATED).forEach { put(it, null) }

    private suspend fun put(name: String, value: String?) {
        runCatchingUnlessCancelled { if (value == null) store.remove(name) else store.write(name, value) }
    }

    private companion object {
        const val SENT = "face.sent"
        const val LATER = "face.later"
        const val GIFT = "face.gift"
        const val CELEBRATED = "face.celebrated"
    }
}
