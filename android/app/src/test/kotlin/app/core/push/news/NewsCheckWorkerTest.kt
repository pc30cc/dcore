package app.core.push.news

import android.net.NetworkCapabilities
import android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET
import android.net.NetworkCapabilities.NET_CAPABILITY_NOT_VPN
import android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED
import android.net.NetworkRequest
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.work.WorkInfo
import androidx.work.WorkManager
import app.core.CoreApp
import app.core.testing.MemoryPreferences
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowNetworkCapabilities

/** The question from the background as the phone's scheduler has it: over which network, how often, and when there is none. */
@RunWith(AndroidJUnit4::class)
class NewsCheckWorkerTest {

    private val app = ApplicationProvider.getApplicationContext<CoreApp>()
    private val work get() = WorkManager.getInstance(app)
    private val memory = NewsMemory(MemoryPreferences())
    private val scope = CoroutineScope(Job() + Dispatchers.Default)

    /** The app as each of its starts has it: what the scheduler was told before is only in the memory. */
    private fun start() = PhoneNewsRunners(app, memory, scope)

    private val standing: WorkInfo?
        get() = work.getWorkInfosForUniqueWork(NewsCheckWorker.NAME).get().firstOrNull { !it.state.isFinished }

    private fun eventually(what: String, holds: () -> Boolean) {
        val end = System.nanoTime() + 5_000_000_000
        while (!holds()) {
            assertTrue(what, System.nanoTime() < end)
            Thread.sleep(20)
            shadowOf(Looper.getMainLooper()).idle()
        }
    }

    private fun network(can: List<Int>): NetworkCapabilities = ShadowNetworkCapabilities.newInstance().also { network ->
        for (capability in network.capabilities) shadowOf(network).removeCapability(capability)
        for (capability in can) shadowOf(network).addCapability(capability)
    }

    @After
    fun leaveNothing() {
        scope.cancel()
        work.cancelUniqueWork(NewsCheckWorker.NAME).result.get()
    }

    /**
     * Android calls a network "validated" once an address of Google's has
     * answered over it, and a job that wants to be connected waits for that.
     * Where Google is out of reach no network ever is, and those are the very
     * phones this question is for.
     */
    @Test
    fun aNetworkOverWhichGoogleDoesNotAnswerIsEnough() {
        start().checkEvery(900)
        eventually("it stands") { standing != null }
        val wants = standing!!.constraints.requiredNetworkRequest
        // What every usual network is, and every request asks for unless it says otherwise.
        val usual = NetworkRequest.Builder().build().capabilities.toList()
        fun enough(network: List<Int>) = wants?.canBeSatisfiedBy(network(network))
        assertEquals("one over which it does", true, enough(usual + NET_CAPABILITY_INTERNET + NET_CAPABILITY_VALIDATED))
        assertEquals("one over which it does not", true, enough(usual + NET_CAPABILITY_INTERNET))
        assertEquals("one behind a VPN", true, enough(usual + NET_CAPABILITY_INTERNET - NET_CAPABILITY_NOT_VPN))
        assertEquals("one that leads nowhere", false, enough(usual))
        assertEquals("none", false, wants?.canBeSatisfiedBy(null))
    }

    @Test
    fun itComesAtTheServersPaceAndFirstAfterOne() {
        start().checkEvery(1_800)
        eventually("it stands") { standing != null }
        assertEquals(1_800_000L, standing!!.periodicityInfo?.repeatIntervalMillis)
        assertEquals(1_800_000L, standing!!.initialDelayMillis)
    }

    /** Each start of the app tells the scheduler again, which must not push the next question away; another pace does. */
    @Test
    fun anotherStartLeavesItAsItIsAndAnotherPaceMovesIt() {
        start().checkEvery(900)
        eventually("it stands") { standing != null }
        val first = standing!!
        Thread.sleep(50)

        start().checkEvery(900)
        Thread.sleep(300)
        assertEquals(first.id, standing!!.id)
        assertEquals("not a moment later than before", first.nextScheduleTimeMillis, standing!!.nextScheduleTimeMillis)

        start().checkEvery(3_600)
        eventually("every hour from now on") { standing?.periodicityInfo?.repeatIntervalMillis == 3_600_000L }
        assertEquals("one job, not two", 1, work.getWorkInfosForUniqueWork(NewsCheckWorker.NAME).get().size)
    }

    @Test
    fun stoppedThereIsNoneAndStartedAgainThereIs() {
        val runners = start()
        runners.checkEvery(900)
        eventually("it stands") { standing != null }
        runners.stopChecking()
        eventually("gone") { standing == null }
        runners.checkEvery(900)
        eventually("back") { standing != null }
        assertFalse(standing!!.state.isFinished)
    }
}
