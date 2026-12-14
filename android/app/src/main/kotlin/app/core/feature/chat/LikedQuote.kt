package app.core.feature.chat

import app.core.model.ItemKind
import app.core.model.Message
import app.core.model.MessageKind
import app.core.model.OwnProfile
import app.core.model.Photo
import app.core.model.PhotoStatus
import app.core.model.PublicUid
import app.core.model.TextState
import app.core.sync.ChatMessage

/** What a like note of the peer's points at, when it is one of the reader's own items. */
sealed interface LikedQuote {
    /** Which kind of item it is, for the words that name it. */
    val kind: ItemKind

    /** A written answer, by its prompt, as it reads on the profile now. */
    data class Answer(val promptId: Int, val text: String) : LikedQuote {
        override val kind: ItemKind get() = ItemKind.Prompt
    }

    /** A photo of the reader's. */
    data class Picture(val photo: Photo) : LikedQuote {
        override val kind: ItemKind get() = ItemKind.Photo
    }

    /**
     * An item that is named but not shown: a voice answer, an answer being
     * checked or turned down (its words may not be the ones that were liked),
     * a photo turned down or still without a link.
     */
    data class Named(override val kind: ItemKind) : LikedQuote
}

/**
 * The reader's own item the peer's like note points at ([ChatMessage.refId]):
 * a photo by its id, an answer by its prompt. Null for a note of one's own, a
 * note with no item, an item removed since, or when the profile is not known.
 */
internal fun likedQuote(message: ChatMessage, own: OwnProfile?): LikedQuote? {
    if (message.kind != MessageKind.LikeNote || message.mine) return null
    val ref = message.refId ?: return null
    own ?: return null
    own.photos.firstOrNull { it.id == ref.toString() }?.let { photo ->
        val url = photo.url?.takeIf { photo.status != PhotoStatus.Rejected } ?: return LikedQuote.Named(ItemKind.Photo)
        return LikedQuote.Picture(Photo(id = photo.id, w = photo.w, h = photo.h, blurhash = photo.blurhash, url = url))
    }
    val prompt = own.prompts.firstOrNull { it.promptId.toLong() == ref } ?: return null
    val text = prompt.answer?.takeIf { it.isNotBlank() && prompt.status != TextState.Checking && prompt.status != TextState.Rejected }
    return if (text != null) LikedQuote.Answer(prompt.promptId, text) else LikedQuote.Named(ItemKind.Prompt)
}

/**
 * Which of the reader's own items the peer's like note [message] points at, for
 * the list's line: a photo, or an answer (a voice one too). Null otherwise.
 */
internal fun likedKindOf(message: Message?, me: PublicUid?, own: OwnProfile?): ItemKind? {
    if (message == null || own == null || message.kind != MessageKind.LikeNote || message.senderId == me) return null
    val ref = message.refId ?: return null
    return when {
        own.photos.any { it.id == ref } -> ItemKind.Photo
        own.prompts.any { it.promptId.toString() == ref } -> ItemKind.Prompt
        else -> null
    }
}

/** [items] with each of the peer's like notes given the item it quotes ([likedQuote]); the same list when none does. */
internal fun withLikedQuotes(items: List<ChatItem>, own: OwnProfile?): List<ChatItem> {
    if (own == null || items.none { it is ChatItem.Bubble && it.message.kind == MessageKind.LikeNote }) return items
    return items.map { item ->
        if (item is ChatItem.Bubble) likedQuote(item.message, own)?.let { item.copy(liked = it) } ?: item else item
    }
}
