package app.core.brand

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The countries of brand.json as the app reads them: one country asks nobody for one. */
class MarketTest {

    @Test
    fun oneCountryIsTheOnlyOne() {
        assertEquals("IR", Market.parse("IR").only)
        assertTrue(Market.parse(" IR ").iran)
        assertEquals("TR", Market.parse("TR").only)
        assertFalse("another country has no list of its own in the app", Market.parse("TR").iran)
    }

    @Test
    fun severalOrNoLimitLeaveTheChoice() {
        for (codes in listOf("", " ", "IR,TR")) {
            assertNull(codes, Market.parse(codes).only)
            assertFalse(codes, Market.parse(codes).iran)
        }
        assertEquals(listOf("IR", "TR"), Market.parse("IR, TR").countries)
    }
}
