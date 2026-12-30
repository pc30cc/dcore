package app.core.push.news

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.launch

/** [NewsRunners] on a real phone: its scheduler, and the build's service for the quiet connection. */
class PhoneNewsRunners(
    private val context: Context,
    private val memory: NewsMemory,
    private val scope: CoroutineScope,
) : NewsRunners {

    /** The scheduler has a database of its own to open: beside the main thread, one order after another. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private val beside = Dispatchers.Default.limitedParallelism(1)

    /** What the scheduler was told in this process; it is told once at each start, which also brings back what a "force stop" took away. */
    private var told: Long? = null

    override fun checkEvery(seconds: Long) {
        if (told == seconds) return
        told = seconds
        val changed = memory.scheduled != seconds
        memory.scheduled = seconds
        scope.launch(beside) { NewsCheckWorker.schedule(context, seconds, changed) }
    }

    override fun stopChecking() {
        told = 0
        if (memory.scheduled == 0L) return
        memory.scheduled = 0
        scope.launch(beside) { NewsCheckWorker.cancel(context) }
    }

    override fun connect() = LiveNews.start(context)

    override fun disconnect() = LiveNews.stop(context)
}

/**
 * The network the phone gives this app, as it changes: a number that stands
 * for it, null without one or while the phone keeps the app from using it.
 */
fun Context.network(): Flow<Long?> = callbackFlow {
    val manager = getSystemService(ConnectivityManager::class.java)
    val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            trySend(network.networkHandle)
        }

        override fun onLost(network: Network) {
            trySend(null)
        }

        override fun onBlockedStatusChanged(network: Network, blocked: Boolean) {
            trySend(if (blocked) null else network.networkHandle)
        }
    }
    if (runCatching { manager.registerDefaultNetworkCallback(callback) }.isFailure) trySend(UNKNOWN_NETWORK)
    awaitClose { runCatching { manager.unregisterNetworkCallback(callback) } }
}.conflate()

/** A phone that cannot say which network it uses is taken to have one. */
private const val UNKNOWN_NETWORK = 0L
