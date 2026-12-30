package app.core.feature.announce

import app.core.common.Clock
import app.core.common.Diag
import app.core.model.Announcement
import app.core.model.AnnouncementKind
import app.core.model.AnnouncementPlace
import app.core.model.AnnouncementPlans
import app.core.model.Config
import app.core.net.ApiError
import app.core.net.ServerApi
import app.core.storage.MemorySecretStore
import app.core.testing.unsupportedApi
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

/**
 * What the phone shows of the panel's announcements: the window, the
 * version and the plan; the newest banner not closed here; one dialog per
 * launch and never twice on a phone; each event counted once.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class AnnouncementsTest {

    private val now: Instant = Instant.parse("2026-12-11T12:00:00Z")

    private fun item(
        id: Long,
        kind: AnnouncementKind = AnnouncementKind.Banner,
        starts: String? = "2026-12-10T00:00:00Z",
        ends: String? = "2026-12-20T00:00:00Z",
        plans: AnnouncementPlans = AnnouncementPlans.Any,
        minVersion: Int? = null,
        maxVersion: Int? = null,
        title: String = "Title $id",
        places: List<AnnouncementPlace>? = null,
    ) = Announcement(
        id = id,
        kind = kind,
        title = title,
        body = "Body $id",
        startsAt = starts?.let(Instant::parse),
        endsAt = ends?.let(Instant::parse),
        plans = plans,
        minVersion = minVersion,
        maxVersion = maxVersion,
        places = places,
    )

    @Test
    fun theWindowStartsIncludedAndEndsExcluded() {
        val a = item(1, starts = "2026-12-11T12:00:00Z", ends = "2026-12-11T13:00:00Z")
        assertTrue(AnnouncementPicker.eligible(a, now, 50, null))
        assertFalse(AnnouncementPicker.eligible(a, now.minusMillis(1), 50, null))
        assertFalse(AnnouncementPicker.eligible(a, Instant.parse("2026-12-11T13:00:00Z"), 50, null))
        // Without both ends it is never shown.
        assertFalse(AnnouncementPicker.eligible(item(2, starts = null), now, 50, null))
        assertFalse(AnnouncementPicker.eligible(item(3, ends = null), now, 50, null))
        // Nor without a title or a text, or with an id the server never makes.
        assertFalse(AnnouncementPicker.eligible(item(4, title = " "), now, 50, null))
        assertFalse(AnnouncementPicker.eligible(item(0), now, 50, null))
    }

    @Test
    fun theVersionBoundsAreInclusive() {
        val a = item(1, minVersion = 40, maxVersion = 45)
        assertFalse(AnnouncementPicker.eligible(a, now, 39, null))
        assertTrue(AnnouncementPicker.eligible(a, now, 40, null))
        assertTrue(AnnouncementPicker.eligible(a, now, 45, null))
        assertFalse(AnnouncementPicker.eligible(a, now, 46, null))
        assertTrue(AnnouncementPicker.eligible(item(2, maxVersion = 45), now, 1, null))
    }

    @Test
    fun aPlanRuleShowsOnlyOnceThePlanIsKnown() {
        val free = item(1, plans = AnnouncementPlans.Free)
        val paid = item(2, plans = AnnouncementPlans.Paid)
        assertTrue(AnnouncementPicker.eligible(free, now, 50, false))
        assertFalse(AnnouncementPicker.eligible(free, now, 50, true))
        assertFalse(AnnouncementPicker.eligible(free, now, 50, null))
        assertTrue(AnnouncementPicker.eligible(paid, now, 50, true))
        assertFalse(AnnouncementPicker.eligible(paid, now, 50, false))
        assertFalse(AnnouncementPicker.eligible(paid, now, 50, null))
        assertTrue(AnnouncementPicker.eligible(item(3), now, 50, null))
        // A rule this build does not know shows nothing.
        assertFalse(AnnouncementPicker.eligible(item(4, plans = AnnouncementPlans.Unknown), now, 50, true))
    }

    @Test
    fun theNewestStartWinsAndAClosedBannerOrAShownDialogIsSkipped() {
        val older = item(1, starts = "2026-12-09T00:00:00Z")
        val newer = item(2, starts = "2026-12-10T00:00:00Z")
        val sameStartHigherId = item(3, starts = "2026-12-10T00:00:00Z")
        val dialog = item(4, kind = AnnouncementKind.Dialog, starts = "2026-12-11T00:00:00Z")
        val unknown = item(5, kind = AnnouncementKind.Unknown, starts = "2026-12-11T06:00:00Z")
        val all = listOf(older, newer, sameStartHigherId, dialog, unknown)
        assertEquals(3L, AnnouncementPicker.banner(all, AnnouncementPlace.Discover, now, 50, null, emptySet())?.id)
        assertEquals(2L, AnnouncementPicker.banner(all, AnnouncementPlace.Discover, now, 50, null, setOf(3))?.id)
        assertNull(AnnouncementPicker.banner(all, AnnouncementPlace.Discover, now, 50, null, setOf(1, 2, 3)))
        assertEquals(4L, AnnouncementPicker.dialog(all, now, 50, null, emptySet())?.id)
        assertNull(AnnouncementPicker.dialog(all, now, 50, null, setOf(4)))
    }

    @Test
    fun aBannerStandsOnThePagesItNamesAndClosedOnOneItIsClosedOnAll() {
        val discover = item(1, starts = "2026-12-09T00:00:00Z")
        val twoPages = item(2, places = listOf(AnnouncementPlace.Home, AnnouncementPlace.Likes))
        // A page a newer panel knows is no page here, and never the one this build falls back on.
        val elsewhere = item(3, starts = "2026-12-11T00:00:00Z", places = listOf(AnnouncementPlace.Unknown))
        val dialog = item(4, kind = AnnouncementKind.Dialog, starts = "2026-12-11T00:00:00Z", places = listOf(AnnouncementPlace.Home))
        val all = listOf(discover, twoPages, elsewhere, dialog)
        fun at(place: AnnouncementPlace, dismissed: Set<Long> = emptySet()) = AnnouncementPicker.banner(all, place, now, 50, null, dismissed)?.id
        assertEquals("one that names none", 1L, at(AnnouncementPlace.Discover))
        assertEquals(2L, at(AnnouncementPlace.Home))
        assertEquals(2L, at(AnnouncementPlace.Likes))
        assertNull(at(AnnouncementPlace.Chats))
        assertNull(at(AnnouncementPlace.Home, setOf(2)))
        assertNull(at(AnnouncementPlace.Likes, setOf(2)))
        assertEquals(1L, at(AnnouncementPlace.Discover, setOf(2)))
    }

    @Test
    fun marksKeepOnlyTheIdsTheConfigurationStillNamesAndAreCapped() = runTest {
        val store = MemorySecretStore()
        val marks = AnnouncementMarks(store)
        marks.markShown(4)
        marks.markShown(4)
        marks.markDismissed(1)
        marks.markDismissed(2)
        assertEquals(setOf(4L), marks.shown())
        assertEquals(setOf(1L, 2L), marks.dismissed())
        marks.prune(setOf(2, 4))
        assertEquals(setOf(4L), marks.shown())
        assertEquals(setOf(2L), marks.dismissed())
        marks.prune(emptySet())
        assertTrue(marks.shown().isEmpty())
        assertNull("an empty list leaves nothing behind", store.read("announce.dismissed"))
        for (id in 1L..(AnnouncementMarks.MAX_IDS + 5)) marks.markDismissed(id)
        val kept = marks.dismissed()
        assertEquals(AnnouncementMarks.MAX_IDS, kept.size)
        assertTrue("the newest are kept", (AnnouncementMarks.MAX_IDS + 5).toLong() in kept)
        // Whatever else is in the store reads as nothing.
        store.write("announce.shown", "x,,-3, 9 ,0")
        assertEquals(setOf(9L), marks.shown())
    }

    private class EventsApi : ServerApi by unsupportedApi() {
        val sent = mutableListOf<Pair<Long, String>>()
        var failing = false

        override suspend fun announcementEvent(id: Long, event: String) {
            sent += id to event
            if (failing) throw ApiError.Network(java.io.IOException("offline"))
        }
    }

    private fun config(vararg items: Announcement) = Config(announcements = items.toList())

    @Test
    fun oneDialogPerLaunchAndNeverTwiceOnAPhone() = runTest {
        val store = MemorySecretStore()
        val api = EventsApi()
        val clock = Clock { now.toEpochMilli() }
        val first = Announcements(AnnouncementMarks(store), api, backgroundScope, clock, Diag.Silent, 50)
        val both = config(item(7, kind = AnnouncementKind.Dialog), item(8, kind = AnnouncementKind.Dialog, starts = "2026-12-11T00:00:00Z"))
        assertEquals(8L, first.takeDialog(both, paid = false)?.id)
        // The same launch shows no second one, even when another is due.
        assertNull(first.takeDialog(both, paid = false))
        // The next launch shows the one not shown yet, then nothing.
        val second = Announcements(AnnouncementMarks(store), api, backgroundScope, clock, Diag.Silent, 50)
        assertEquals(7L, second.takeDialog(both, paid = false)?.id)
        val third = Announcements(AnnouncementMarks(store), api, backgroundScope, clock, Diag.Silent, 50)
        assertNull(third.takeDialog(both, paid = false))
        runCurrent()
        assertEquals(listOf(8L to "shown", 7L to "shown"), api.sent)
    }

    @Test
    fun aLaunchWithNothingDueKeepsItsDialogForLater() = runTest {
        val api = EventsApi()
        val announcements = Announcements(AnnouncementMarks(MemorySecretStore()), api, backgroundScope, { now.toEpochMilli() }, Diag.Silent, 50)
        val paidOnly = config(item(7, kind = AnnouncementKind.Dialog, plans = AnnouncementPlans.Paid))
        assertNull(announcements.takeDialog(paidOnly, paid = false))
        assertEquals(7L, announcements.takeDialog(paidOnly, paid = true)?.id)
    }

    @Test
    fun aClosedBannerStaysClosedAndEachEventIsCountedOnce() = runTest {
        val store = MemorySecretStore()
        val api = EventsApi()
        val diag = Diag.Recording()
        val announcements = Announcements(AnnouncementMarks(store), api, backgroundScope, { now.toEpochMilli() }, diag, 50)
        val doc = config(item(1), item(2, starts = "2026-12-11T00:00:00Z"))
        assertNull("nothing until the closed ones are read", announcements.banner(doc, AnnouncementPlace.Discover, null, announcements.dismissed.value))
        announcements.load(doc)
        assertEquals(2L, announcements.banner(doc, AnnouncementPlace.Discover, null, announcements.dismissed.value)?.id)
        announcements.bannerShown(2)
        announcements.bannerShown(2)
        announcements.tapped(2)
        announcements.closed(2, banner = true)
        assertEquals(1L, announcements.banner(doc, AnnouncementPlace.Discover, null, announcements.dismissed.value)?.id)
        runCurrent()
        assertEquals(listOf(2L to "shown", 2L to "tapped", 2L to "dismissed"), api.sent)
        // The next launch remembers the close.
        val next = Announcements(AnnouncementMarks(store), api, backgroundScope, { now.toEpochMilli() }, diag, 50)
        next.load(doc)
        assertEquals(1L, next.banner(doc, AnnouncementPlace.Discover, null, next.dismissed.value)?.id)
        // An announcement the panel ended is forgotten; a failed count is noted, never retried.
        next.load(config(item(1)))
        assertTrue(next.dismissed.value!!.isEmpty())
        api.failing = true
        next.tapped(1)
        runCurrent()
        assertEquals(1, api.sent.count { it == 1L to "tapped" })
        assertEquals("I/Announce: announcement tapped not counted (Network)", diag.lines.single())
    }
}
