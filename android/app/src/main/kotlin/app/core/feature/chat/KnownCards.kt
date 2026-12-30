package app.core.feature.chat

import app.core.model.ProfileCard
import app.core.model.PublicUid

/**
 * Profiles this phone was shown while the app runs, for what an empty
 * thread can say about the two people in it. It never asks the server for
 * one: a profile read is a visit, which the other person hears about, so
 * only what the reader opened themselves is here. Kept by the account it was
 * shown to, the [most] looked at last.
 */
class KnownCards(private val most: Int = MOST) {
    private data class Key(val me: PublicUid, val peer: PublicUid)

    private val cards = object : LinkedHashMap<Key, ProfileCard>(MOST, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Key, ProfileCard>?): Boolean = size > most
    }

    @Synchronized
    fun keep(me: PublicUid, card: ProfileCard) {
        cards[Key(me, card.id)] = card
    }

    @Synchronized
    fun of(me: PublicUid, peer: PublicUid): ProfileCard? = cards[Key(me, peer)]

    companion object {
        private const val MOST = 24

        /** The app's own. */
        val shared = KnownCards()
    }
}
