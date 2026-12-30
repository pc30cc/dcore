package app.core.feature.likes

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

/** How many likes the list had when it was last looked at, on the phone. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(AndroidJUnit4::class)
class LikesSeenTest {

    private val context = ApplicationProvider.getApplicationContext<Context>()

    @Test
    fun aListNeverLookedAtHasNothingNew() {
        assertNull(LikesSeen(context).total("me00000000000"))
    }

    @Test
    fun theLastLookIsKeptForTheAccountInUseOnly() {
        LikesSeen(context).looked("me00000000000", 9)
        assertEquals("after the app was closed too", 9, LikesSeen(context).total("me00000000000"))
        LikesSeen(context).looked("other00000000", 2)
        assertEquals(2, LikesSeen(context).total("other00000000"))
        assertNull(LikesSeen(context).total("me00000000000"))
    }

    @Test
    fun anotherTabHearsThatTheListWasLookedAt() = runTest(UnconfinedTestDispatcher()) {
        val heard = mutableListOf<Int?>()
        val listening = launch { LikesSeen(context).totals("me00000000000").toList(heard) }
        LikesSeen(context).looked("me00000000000", 9)
        LikesSeen(context).looked("me00000000000", 9)
        LikesSeen(context).looked("me00000000000", 12)
        assertEquals(listOf(null, 9, 12), heard)
        listening.cancel()
    }
}
