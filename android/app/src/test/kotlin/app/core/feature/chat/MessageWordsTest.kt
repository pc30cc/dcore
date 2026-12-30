package app.core.feature.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a message's words hold: links as people type them, and emoji with nothing beside them. */
class MessageWordsTest {

    private fun urls(text: String) = linksIn(text).map { it.url }

    @Test
    fun aLinkIsFoundWithItsSchemeOrFromWwwOn() {
        assertEquals(listOf("https://example.com/menu"), urls("Look: https://example.com/menu"))
        assertEquals(listOf("https://www.example.com"), urls("www.example.com چطوره؟"))
        assertEquals(listOf("http://example.com", "https://www.example.org/a?b=1"), urls("http://example.com و www.example.org/a?b=1"))
    }

    @Test
    fun aSiteIsKnownByItsEndingToo() {
        assertEquals(listOf("https://example.ir/menu"), urls("منوش اینجاست: example.ir/menu"))
        assertEquals(listOf("https://my-shop.example.com.tr"), urls("my-shop.example.com.tr!"))
        assertEquals(listOf("https://Example.COM?a=1"), urls("(Example.COM?a=1)"))
        // An ending that is also a word needs a page after it.
        assertEquals(listOf("https://t.me/example"), urls("t.me/example"))
        for (text in listOf("call.me", "tamam.be", "me@example.com", "first.last@example.com", "salam.khoobi", "3.5", "a.com.b", "example.comه")) assertTrue(text, linksIn(text).isEmpty())
    }

    @Test
    fun whatEndsTheSentenceIsNotPartOfTheLink() {
        val text = "منوش اینجاست (https://example.com/menu)، دیدی؟"
        val link = linksIn(text).single()
        assertEquals("https://example.com/menu", link.url)
        assertEquals("https://example.com/menu", text.substring(link.start, link.end))
        assertEquals(listOf("https://example.com"), urls("https://example.com؟"))
    }

    @Test
    fun wordsWithADotAreNoLinks() {
        for (text in listOf("ساعت ۷.۳۰ خوبه", "me@www.example.com", "https://", "www.", "خوبم.مرسی", "")) assertTrue(text, linksIn(text).isEmpty())
    }

    @Test
    fun upToThreeEmojiByThemselvesAreCounted() {
        assertEquals(1, emojiAlone("❤️"))
        assertEquals(1, emojiAlone("❤"))
        assertEquals(2, emojiAlone("😍😍"))
        assertEquals(3, emojiAlone(" 😂 😂 😂 "))
        assertEquals("a longer row of them is a message like any other", 0, emojiAlone("😂😂😂😂"))
    }

    @Test
    fun aFamilyAFlagAndASkinToneAreOneEachTime() {
        assertEquals(1, emojiAlone("👨‍👩‍👧‍👦"))
        assertEquals(1, emojiAlone("👍🏽"))
        assertEquals(1, emojiAlone("🇮🇷"))
        assertEquals(2, emojiAlone("🇮🇷🇹🇷"))
        assertEquals(1, emojiAlone("❤️‍🔥"))
    }

    @Test
    fun wordsBesideAnEmojiKeepTheirBubble() {
        for (text in listOf("سلام 😍", "😍 a", "7", "©", "؟", "", "   ")) assertEquals(text, 0, emojiAlone(text))
    }
}
