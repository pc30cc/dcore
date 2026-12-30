package app.core.feature.referral

import android.content.Context
import android.content.res.Configuration
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.R
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The code is found in whatever a person has of it: alone, in the link, in
 * the whole message it came in, as any keyboard or messenger hands it over;
 * and an ordinary word, a number or another address is not taken for one.
 */
@RunWith(AndroidJUnit4::class)
class CodeTextTest {

    private val app = ApplicationProvider.getApplicationContext<Context>()
    private val code = "K7M2Q9TX"
    private val link = "https://link.example.com/i/$code"

    /** What goes out with a ticket, sentence by sentence, in each language. */
    private fun messages(): List<String> = listOf("en", "fa", "tr").flatMap { language ->
        val texts = app.createConfigurationContext(Configuration().apply { setLocale(Locale.forLanguageTag(language)) }).resources
        listOf(R.string.invite_words_1, R.string.invite_words_2, R.string.invite_words_3).map { "${texts.getString(it)}\n${texts.getString(R.string.invite_share_text, link, code)}" }
    }

    @Test
    fun theCodeSurvivesACopyOfTheWholeMessage() {
        val messages = messages()
        assertEquals(9, messages.toSet().size)
        for (message in messages) {
            assertEquals(message, code, CodeText.find(message))
            // Put in from the keyboard's own menu: into an empty field, and behind a letter that stood there.
            assertEquals(CodeRead.Holds(code), CodeText.read("", message))
            assertEquals(CodeRead.Holds(code), CodeText.read("H4", "H4$message"))
            // As messengers hand it over: with who said it and when in front, and marks around what runs the other way.
            assertEquals(code, CodeText.find("[۱۰:۲۴، ۱۴۰۵/۱۰/۹] ✨: \u200F${message.replace(code, "\u2068$code\u2069")}"))
            // Only the line with the code, or only the one with the link.
            for (line in message.lines().drop(1)) assertEquals(line, code, CodeText.find(line))
            assertNull(CodeText.find(message.lines().first()))
        }
    }

    @Test
    fun itIsReadHoweverSomebodyWritesIt() {
        for (written in listOf(
            "K7M2Q9TX", " k7m2q9tx ", "K7M2-Q9TX", "k7m2 q9tx", "K7M2\u2013Q9TX", "K7M2\u00A0Q9TX", "\u200EK7M2Q9TX\u200E",
            // Persian digits, as a Persian keyboard writes them.
            "K۷M۲Q۹TX",
            "link.example.com/i/k7m2q9tx", "$link/", "$link?a=1#b", "ref_K7M2Q9TX",
            "کدم اینه: K7M2Q9TX.", "my code is k7m2 q9tx!", "«K7M2Q9TX»",
        )) assertEquals(written, code, CodeText.find(written))
        // The link says it surely, whatever else is in the text.
        assertEquals(code, CodeText.find("H4WJ8NRB\n$link"))
        // Eight capitals without a digit are one too.
        assertEquals("ABCDEFGH", CodeText.find("My invite code: ABCDEFGH"))
    }

    @Test
    fun whatIsNoCodeIsNotTakenForOne() {
        for (text in listOf(
            "", "   ", "سلام، خوبی؟", "a perfect sentence today", "0912 123 4567", "call me 23456789 now", "https://example.com/watch/abcd2345",
            // A letter no code has, one too few, one too many.
            "K7M2Q9T0", "my code: K7M2Q9T", "my code: K7M2Q9TXH",
        )) assertNull(text, CodeText.find(text))
        // A book that was copied is not searched to its end.
        assertNull(CodeText.find("یک دو سه ".repeat(2_000) + link))
        assertEquals(CodeRead.NoCode, CodeText.read("", "یک دو سه ".repeat(2_000) + link))
    }

    @Test
    fun lettersComeAndGoOneByOne() {
        assertEquals(CodeRead.Holds("K"), CodeText.read("", "k"))
        assertEquals(CodeRead.Holds("K7"), CodeText.read("K", "K7"))
        assertEquals(CodeRead.Holds("K7M2"), CodeText.read("K7M", "K7M۲"))
        assertEquals(CodeRead.Holds("K7M"), CodeText.read("K7M2", "K7M"))
        assertEquals(CodeRead.Holds(""), CodeText.read("K", ""))
        // A space or a dash on the way is let pass, a key no code has is not.
        assertEquals(CodeRead.Holds("K7M2"), CodeText.read("K7M2", "K7M2 "))
        for (key in listOf("0", "1", "I", "l", "O", "u", "ک", ".")) assertEquals(key, CodeRead.WrongKey, CodeText.read("K7M2", "K7M2$key"))
        // More than fits is not taken, the second half put in behind the first is.
        assertEquals(CodeRead.Holds(code), CodeText.read(code, "${code}H"))
        assertEquals(CodeRead.Holds(code), CodeText.read("K7M2", "K7M2Q9TX"))
        // Another whole code put in behind one that is there takes its place.
        assertEquals(CodeRead.Holds("H4WJ8NRB"), CodeText.read(code, "${code}H4WJ8NRB"))
        assertEquals(CodeRead.NoCode, CodeText.read("K7", "K7 hello there"))
    }
}
