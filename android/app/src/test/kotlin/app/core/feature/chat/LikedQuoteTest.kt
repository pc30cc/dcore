package app.core.feature.chat

import app.core.feature.chat.ChatTestData.CONVERSATION
import app.core.feature.chat.ChatTestData.ME
import app.core.feature.chat.ChatTestData.NEGAR
import app.core.feature.chat.ChatTestData.conversation
import app.core.feature.chat.ChatTestData.row
import app.core.feature.chat.ChatTestData.wire
import app.core.model.ItemKind
import app.core.model.MessageKind
import app.core.model.OwnPhoto
import app.core.model.OwnProfile
import app.core.model.OwnPrompt
import app.core.model.PhotoStatus
import app.core.model.TextState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

class LikedQuoteTest {

    private val own = OwnProfile(
        id = ME,
        photos = listOf(
            OwnPhoto(id = "7001", position = 0, w = 1080, h = 1350, blurhash = "LEHV6nWB2yk8", url = "https://media.test/p/7001/1/320.webp"),
            // Still being processed: no link yet.
            OwnPhoto(id = "7002", position = 1),
        ),
        prompts = listOf(
            OwnPrompt(promptId = 12, position = 0, answer = "Sunday hikes and long breakfasts"),
            // A voice answer: nothing to quote.
            OwnPrompt(promptId = 14, position = 1, audioMs = 9_000, audioUrl = "https://media.test/a/14.m4a"),
            // Edited since: the new words are being checked, so they may not be the ones that were liked.
            OwnPrompt(promptId = 15, position = 2, answer = "New words", status = TextState.Checking),
            OwnPrompt(promptId = 16, position = 3, answer = "Turned down", status = TextState.Rejected),
            OwnPrompt(promptId = 17, position = 4, answer = "Approved words", status = TextState.Approved),
        ),
    )

    private fun note(refId: Long?, mine: Boolean = false) =
        row(1, mine = mine, body = "Love this", kind = MessageKind.LikeNote, refId = refId)

    @Test
    fun thePeersNoteOnYourAnswerQuotesTheAnswer() {
        assertEquals(LikedQuote.Answer(12, "Sunday hikes and long breakfasts"), likedQuote(note(12), own))
    }

    @Test
    fun thePeersNoteOnYourPhotoShowsThePhoto() {
        val quote = likedQuote(note(7001), own) as LikedQuote.Picture
        assertEquals("7001", quote.photo.id)
        assertEquals("https://media.test/p/7001/1/320.webp", quote.photo.url)
        assertEquals(1080, quote.photo.w)
    }

    @Test
    fun anItemThatCannotBeShownIsNamedOnly() {
        assertEquals(LikedQuote.Named(ItemKind.Prompt), likedQuote(note(14), own))
        assertEquals(LikedQuote.Named(ItemKind.Prompt), likedQuote(note(15), own))
        assertEquals(LikedQuote.Named(ItemKind.Prompt), likedQuote(note(16), own))
        assertEquals(LikedQuote.Answer(17, "Approved words"), likedQuote(note(17), own))
        assertEquals(LikedQuote.Named(ItemKind.Photo), likedQuote(note(7002), own))
        val rejected = own.copy(photos = own.photos.map { it.copy(status = PhotoStatus.Rejected) })
        assertEquals(LikedQuote.Named(ItemKind.Photo), likedQuote(note(7001), rejected))
    }

    @Test
    fun nothingIsQuotedThatIsNotYours() {
        // Your own note points at the peer's item, which this profile does not hold.
        assertNull(likedQuote(note(12, mine = true), own))
        assertNull(likedQuote(note(null), own))
        assertNull(likedQuote(note(99), own))
        assertNull(likedQuote(note(12), null))
        assertNull(likedQuote(row(2, mine = false, body = "Hi", refId = 12), own))
    }

    @Test
    fun onlyThePeersLikeNotesAreGivenAQuote() {
        val items = buildTranscript(
            listOf(note(12), row(2, mine = false, body = "Hello")),
            emptyList(),
            conversation(),
            readReceipts = true,
            atTop = true,
            me = ME,
            zone = ChatTestData.zone,
        )
        val quoted = withLikedQuotes(items, own).filterIsInstance<ChatItem.Bubble>()
        assertEquals(LikedQuote.Answer(12, "Sunday hikes and long breakfasts"), quoted.single { it.message.kind == MessageKind.LikeNote }.liked)
        assertNull(quoted.single { it.message.kind == MessageKind.Text }.liked)
        // Without the profile the list is left as it is.
        assertSame(items, withLikedQuotes(items, null))
    }

    @Test
    fun theListLineKnowsAnAnswerOrAPhotoOfYours() {
        fun last(ref: String?, from: String = NEGAR) =
            wire(10, from, "Love this", kind = MessageKind.LikeNote, conversation = CONVERSATION).copy(refId = ref)
        assertEquals(ItemKind.Prompt, likedKindOf(last("12"), ME, own))
        // A voice answer is an answer too: the line names it without quoting.
        assertEquals(ItemKind.Prompt, likedKindOf(last("14"), ME, own))
        assertEquals(ItemKind.Photo, likedKindOf(last("7002"), ME, own))
        assertNull(likedKindOf(last("12", from = ME), ME, own))
        assertNull(likedKindOf(last("99"), ME, own))
        assertNull(likedKindOf(last(null), ME, own))
        assertNull(likedKindOf(last("12"), ME, null))
        assertNull(likedKindOf(wire(11, NEGAR, "Hi").copy(refId = "12"), ME, own))
    }
}
