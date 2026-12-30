package app.core.feature.deck

import app.core.model.Photo
import app.core.model.ProfileCard
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

/** What the deck fetches before it is looked at: little, in the order it is needed, each photo once. */
@OptIn(ExperimentalCoroutinesApi::class)
class PhotosAheadTest {

    private fun photo(card: Int, index: Int, signature: String = "a") = Photo(id = "$card$index", url = "https://media.test/p/$card/$index/640.webp?X-Amz-Signature=$signature")
    private fun card(n: Int, photos: Int = 3) = ProfileCard(id = "card$n", v = 1, name = "N", photos = List(photos) { photo(n, it) })

    private fun List<WantedPhoto>.paths(ready: Boolean) = filter { it.ready == ready }.map { it.photo.id }

    @Test
    fun onMobileDataItIsTheNextThreeFacesAndTheTopCardsSecondPhoto() {
        val ahead = photosAhead((1..6).map(::card), unmetered = false)
        assertEquals(listOf("20", "30", "40", "11"), ahead.paths(ready = true))
        assertEquals(emptyList<String>(), ahead.paths(ready = false))
    }

    @Test
    fun onWifiTheRestOfTheseCardsFollowsToTheDiskOnly() {
        val ahead = photosAhead((1..6).map(::card), unmetered = true)
        assertEquals(listOf("20", "30", "40", "11"), ahead.paths(ready = true))
        assertEquals(listOf("12", "21", "22", "31", "32", "41", "42"), ahead.paths(ready = false))
    }

    @Test
    fun aCardWithoutPhotosIsPassedOver() {
        assertEquals(listOf("30"), photosAhead(listOf(card(1, photos = 1), card(2, photos = 0), card(3)), unmetered = false).paths(ready = true))
        assertEquals(emptyList<WantedPhoto>(), photosAhead(emptyList(), unmetered = true))
    }

    @Test
    fun twoAreFetchedAtATimeInTheirOrderAndEachOnce() = runTest {
        val asked = ArrayList<String>()
        val arrives = HashMap<String, CompletableDeferred<Unit>>()
        val ahead = PhotosAhead { photo, _ ->
            asked += photo.id
            arrives.getOrPut(photo.id) { CompletableDeferred() }.await()
        }
        backgroundScope.launchRun(ahead)
        ahead.want((1..4).map { WantedPhoto(photo(it, 0), ready = true) })
        runCurrent()
        assertEquals(listOf("10", "20"), asked)
        arrives.getValue("10").complete(Unit)
        runCurrent()
        assertEquals(listOf("10", "20", "30"), asked)
        // The deck was read again: the same photos under fresh signatures are not asked for again, a new one goes ahead of the rest.
        ahead.want(listOf(WantedPhoto(photo(2, 0, "b"), ready = true), WantedPhoto(photo(9, 0), ready = true), WantedPhoto(photo(4, 0), ready = true)))
        arrives.values.forEach { it.complete(Unit) }
        runCurrent()
        assertEquals(listOf("10", "20", "30", "90", "40"), asked)
    }

    @Test
    fun aPhotoOnTheDiskIsStillMadeReadyWhenItsTurnComes() = runTest {
        val asked = ArrayList<Pair<String, Boolean>>()
        val ahead = PhotosAhead { photo, ready -> asked += photo.id to ready }
        backgroundScope.launchRun(ahead)
        ahead.want(listOf(WantedPhoto(photo(1, 1), ready = false)))
        runCurrent()
        ahead.want(listOf(WantedPhoto(photo(1, 1), ready = true)))
        runCurrent()
        assertEquals(listOf("11" to false, "11" to true), asked)
    }

    private fun CoroutineScope.launchRun(ahead: PhotosAhead) {
        launch { ahead.run() }
    }
}
