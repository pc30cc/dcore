package app.core.feature.hide

import app.core.feature.auth.PhoneNumbers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The number of a person to hide from, however people write it down. */
class HideNumbersTest {

    private val iran = PhoneNumbers.country("IR")!!
    private val turkey = PhoneNumbers.country("TR")!!

    private fun inIran(text: String) = HideNumbers.read(text, iran, oneCountry = true)
    private fun HideNumber.e164(): String? = (this as? HideNumber.Whole)?.e164

    /** [text] with what cannot be seen in it said by its code. */
    private fun shown(text: String) = text.map { if (it.isLetterOrDigit() || it in " +-().") it.toString() else "<%04x>".format(it.code) }.joinToString("")

    @Test
    fun oneNumberInEveryWayItIsWritten() {
        val spellings = listOf(
            "09123456789",
            "0912 345 6789",
            "0912-345-6789",
            "0912.345.67.89",
            "(0912) 345 6789",
            "9123456789",
            "912 345 67 89",
            "+989123456789",
            "+98 912 345 6789",
            "+98-912-345-6789",
            "+98 (912) 345.67.89",
            "+98 (0)912 345 6789",
            "+98 0912 345 6789",
            "(+98) 912 345 6789",
            "00989123456789",
            "0098 912 345 6789",
            "0098 0912 345 6789",
            "989123456789",
            "98 912 345 6789",
            "98 0912 345 6789",
            "۰۹۱۲۳۴۵۶۷۸۹",
            "۰۹۱۲ ۳۴۵ ۶۷۸۹",
            "۰۹۱۲\u200c۳۴۵\u200c۶۷۸۹",
            "٠٩١٢٣٤٥٦٧٨٩",
            "+۹۸۹۱۲۳۴۵۶۷۸۹",
            "۰۰۹۸ ۹۱۲ ۳۴۵ ۶۷۸۹",
            "\u202a+98 912 345 6789\u202c",
            "\u200e+98\u00a0912\u2011345\u20116789",
            "  0912 345 6789\n",
            "0912\u0640345\u06406789",
        )
        for (written in spellings) assertEquals(shown(written), "+989123456789", inIran(written).e164())
        assertTrue("the task asks for a table of 25", spellings.distinct().size >= 25)
    }

    @Test
    fun theBeginningOfOneWaitsForTheRest() {
        for (begun in listOf("", "0", "09", "0912", "912", "0912 345 678", "+", "+9", "+98", "+98 9", "00", "009", "0098 912", "98912345678")) {
            assertEquals(begun, HideNumber.Short, inIran(begun))
        }
    }

    @Test
    fun whatIsNoMobileNumberIsRefusedBeforeAnythingIsAsked() {
        val wrong = listOf(
            // The phone at home, with and without the code.
            "021 8800 0000", "+98 21 8800 0000", "2188000000",
            // Another country's, as soon as its code stands there.
            "+90 532 000 00 00", "+90", "0044 7700 900000", "+1 202 555 0143",
            // Too long, or no number at all.
            "0912 345 67890", "0912 345 6789 0912", "0912 345 6789 #2", "0912x3456789", "مامان", "*780#", "+0989123456789",
        )
        for (written in wrong) assertEquals(written, HideNumber.Wrong, inIran(written))
    }

    @Test
    fun whereTheAppIsForSeveralCountriesTheChosenOneIsOnlyWhereItBegins() {
        fun read(text: String) = HideNumbers.read(text, turkey, oneCountry = false)
        assertEquals("+905321234567", read("0532 123 45 67").e164())
        assertEquals("+905321234567", read("905321234567").e164())
        assertEquals("+989123456789", read("+98 912 345 6789").e164())
        assertEquals("+989123456789", read("0098 912 345 6789").e164())
        assertEquals("an Iranian number is a mobile one here too", HideNumber.Wrong, read("+98 21 8800 0000"))
        assertEquals("a code nobody listed goes to the server as it is", "+998901234567", read("+998 90 123 45 67").e164())
        assertEquals(HideNumber.Wrong, read("+0 532 123 45 67"))
    }

    @Test
    fun theFieldKeepsDigitsAndNeverACountrysCodeInAnAppForOne() {
        fun field(text: String) = HideNumbers.field(text, iran, oneCountry = true)
        assertEquals("0912345", field("۰۹۱۲ ۳۴۵"))
        assertEquals("a name pasted with it is left out", "09123456789", field("مامان: 0912-345-6789"))
        assertEquals("09123456789", field("\u202a+98 912 345 6789\u202c"))
        assertEquals("09123456789", field("0098 912 345 6789"))
        assertEquals("09123456789", field("989123456789"))
        // Ten digits that begin with 98 are a number at home until two more follow: nothing jumps under the finger.
        assertEquals("9891234567", field("9891234567"))
        assertEquals("98912345678", field("98912345678"))
        assertEquals("+905321234567", HideNumbers.field("+90 532 123 45 67", turkey, oneCountry = false))
        assertEquals("no more than any number needs", 20, field("1".repeat(60)).length)
    }

    @Test
    fun aContactNobodyNamedIsNotCalledByItsNumber() {
        for (number in listOf("0912 345 6789", "+98 912 345 6789", "۰۹۱۲۳۴۵۶۷۸۹", "22334", "  ", "")) assertNull(number, HideNumbers.nameIn(number))
        for (name in listOf("مامان", "عمو ۲", "118", "Ali 0912", "(مامان)", "می\u200cنا", "کلاس ۱۴۰۴")) assertEquals(name, HideNumbers.nameIn(name))
        assertEquals("مامان", HideNumbers.nameIn(" مامان "))
    }

    @Test
    fun aNumberBesideANameIsNoPartOfIt() {
        for (written in listOf(
            "داداش 0912 345 6789",
            "داداش: ۰۹۱۲-۳۴۵-۶۷۸۹",
            "داداش (+98 912 345 6789)",
            "داداش [09123456789]",
            "09123456789، داداش",
            "+98 912 345 6789 (داداش)",
            "داداش \u202a+98 912 345 6789\u202c",
            "داداش 0912345",
        )) assertEquals(shown(written), "داداش", HideNumbers.nameIn(written))
        assertEquals("داداش خونه", HideNumbers.nameIn("داداش 0912 345 6789 خونه"))
        assertNull("two of them and nothing else", HideNumbers.nameIn("0912 345 6789 / 021 8800 0000"))
    }

    @Test
    fun aWholeNumberDoesNotSayItself() {
        assertFalse(inIran("09123456789").toString().contains("912"))
    }
}
