package app.core.net

import org.junit.Assert.assertEquals
import org.junit.Test

class NetworkNewsTest {

    private val news = NetworkNews<String>()

    @Test
    fun whetherThereIsANetworkIsSaidOnceAtFirst() {
        assertEquals(true, news.now("home"))
        // The system names the network again when the app registers.
        assertEquals(null, news.now("home"))
    }

    @Test
    fun aPhoneWithoutANetworkSaysSoAtOnce() {
        assertEquals(false, news.now(null))
        assertEquals(null, news.now(null))
        assertEquals(true, news.now("mobile"))
    }

    @Test
    fun anotherNetworkIsNewsThoughThePhoneWasNeverWithoutOne() {
        news.now("home")
        assertEquals(true, news.now("mobile"))
        assertEquals("a VPN switched on", true, news.now("vpn"))
        assertEquals(false, news.now(null))
    }
}
