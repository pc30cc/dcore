package app.core.feature.likes

import app.core.common.FakeClock
import app.core.model.LikeEvent
import app.core.model.RealtimeEvent
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Likes reaching the phone whatever screen is open: the tab's count, and when the last one came. */
@OptIn(ExperimentalCoroutinesApi::class)
class LikesFeedTest {

    @Test
    fun aLikeEventSetsTheCountAndTheTimeWhateverIsOnScreen() = runTest {
        val clock = FakeClock()
        val feed = LikesFeed(clock)
        val events = MutableSharedFlow<RealtimeEvent>()
        feed.follow(events, backgroundScope)
        // A second follow (the graph used again) does not count a like twice.
        feed.follow(events, backgroundScope)
        runCurrent()
        assertNull(feed.total.value)
        assertEquals(0L, feed.arrivedAt.value)
        events.emit(RealtimeEvent.LikeReceived("e1", null, LikeEvent(total = 3)))
        runCurrent()
        assertEquals(LikesTotal(3), feed.total.value)
        assertEquals(clock.millis, feed.arrivedAt.value)
    }

    @Test
    fun twoLikesInTheSameMillisecondAreTwoArrivals() {
        val clock = FakeClock()
        val feed = LikesFeed(clock)
        feed.arrived(1)
        val first = feed.arrivedAt.value
        feed.arrived(2)
        assertTrue(feed.arrivedAt.value > first)
        assertEquals(LikesTotal(2), feed.total.value)
    }

    @Test
    fun aPushWithoutACountKeepsTheCountAndTheListSetsIt() {
        val feed = LikesFeed(FakeClock())
        feed.listed(LikesTotal(120, capped = true))
        feed.arrived(null)
        assertEquals(LikesTotal(120, capped = true), feed.total.value)
        assertTrue(feed.arrivedAt.value > 0)
    }
}
