package app.core.feature.deck

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The filters' sliders: finer where most people choose, and what is chosen is what the thumb stands on. */
class FilterTrackTest {

    @Test
    fun theTrackEndsWhereTheRangeEnds() {
        for ((track, low, high) in listOf(Triple(Track.Distance, Widening.MIN_DISTANCE_KM, Widening.MAX_DISTANCE_KM), Triple(Track.Age, Widening.MIN_AGE, Widening.MAX_AGE))) {
            assertEquals(0f, track.at(low.toFloat()), 0f)
            assertEquals(1f, track.at(high.toFloat()), 0f)
            assertEquals(low.toFloat(), track.value(0f), 0.001f)
            assertEquals(high.toFloat(), track.value(1f), 0.001f)
            // A stored value outside the range stands at its end.
            assertEquals(1f, track.at(high + 40f), 0f)
            assertEquals(0f, track.at(low - 1f), 0f)
        }
    }

    @Test
    fun aValueComesBackFromItsPlaceUnchanged() {
        for (age in Widening.MIN_AGE..Widening.MAX_AGE) assertEquals(age.toFloat(), Track.Age.value(Track.Age.at(age.toFloat())), 0.01f)
        for (km in Widening.MIN_DISTANCE_KM..Widening.MAX_DISTANCE_KM) assertEquals(km.toFloat(), Track.Distance.value(Track.Distance.at(km.toFloat())), 0.01f)
    }

    @Test
    fun aYearAmongTheYoungerIsWiderThanAmongTheOlder() {
        val young = Track.Age.at(30f) - Track.Age.at(29f)
        val old = Track.Age.at(80f) - Track.Age.at(79f)
        assertTrue("$young vs $old", young > 4 * old)
    }
}
