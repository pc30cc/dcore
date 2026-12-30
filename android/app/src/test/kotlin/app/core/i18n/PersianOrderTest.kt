package app.core.i18n

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** A Persian word list in the order a Persian reader looks through it, the same on every phone. */
class PersianOrderTest {

    private fun sorted(vararg words: String) = words.toList().shuffled(kotlin.random.Random(7)).sortedWith(PersianOrder)

    @Test
    fun theAlphabetAndNotTheCodesOfItsLetters() {
        assertEquals(listOf("آمل", "ابهر", "بم", "پاوه", "تهران", "چالوس", "ژاورود", "ساوه", "کرج", "گرگان", "لار", "نور", "همدان", "یزد"), sorted("یزد", "گرگان", "کرج", "چالوس", "آمل", "ابهر", "پاوه", "بم", "تهران", "ژاورود", "ساوه", "همدان", "لار", "نور"))
    }

    @Test
    fun aShortWordBeforeTheLongerOneItBegins() {
        assertEquals(listOf("قم", "قمصر"), sorted("قمصر", "قم"))
        assertEquals(listOf("خراسان جنوبی", "خراسان رضوی", "خراسان شمالی"), sorted("خراسان شمالی", "خراسان رضوی", "خراسان جنوبی"))
    }

    @Test
    fun aHamzaReadsAsItsLetter() {
        assertEquals(listOf("ارومیه", "أهر", "بافق"), sorted("بافق", "أهر", "ارومیه"))
        assertTrue(PersianOrder.compare("مؤمن", "مومنه") < 0)
    }

    @Test
    fun oneOrderForAll() {
        val words = listOf("آ", "ا", "اب", "ا ب", "ا\u200cب", "ب", "x", "۱")
        for (a in words) for (b in words) {
            assertEquals("$a $b", Integer.signum(PersianOrder.compare(a, b)), -Integer.signum(PersianOrder.compare(b, a)))
            for (c in words) if (PersianOrder.compare(a, b) <= 0 && PersianOrder.compare(b, c) <= 0) assertTrue("$a $b $c", PersianOrder.compare(a, c) <= 0)
        }
    }
}
