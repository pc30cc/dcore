package app.core.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import androidx.work.Constraints
import androidx.work.NetworkType
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow

/**
 * Whether the phone has a network that reaches the internet, as it changes:
 * also true again when the network became another one (from the home's to the
 * mobile one, a VPN switched on), because whatever failed on the old one may
 * work on the new. Only a hint for "try again by itself when the network is
 * back": a request is still the only proof that the server can be reached.
 */
fun Context.internetAvailability(): Flow<Boolean> = callbackFlow {
    val manager = getSystemService(ConnectivityManager::class.java)
    if (manager == null) {
        trySend(true)
        awaitClose { }
        return@callbackFlow
    }
    fun current(): Network? = manager.activeNetwork?.takeIf { network ->
        manager.getNetworkCapabilities(network)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
    }

    val news = NetworkNews<Network>()
    fun now(network: Network?) {
        news.now(network)?.let { trySend(it) }
    }
    val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = now(network)

        override fun onLost(network: Network) = now(current())
    }
    now(current())
    runCatching { manager.registerDefaultNetworkCallback(callback) }
    awaitClose { runCatching { manager.unregisterNetworkCallback(callback) } }
}

/** What is worth saying about the phone's network: the first word, then only a network that went, came or became another. */
internal class NetworkNews<N : Any> {
    private var said = false
    private var last: N? = null

    /** The network is [network] now. Whether there is one, or null when that is no news. */
    @Synchronized
    fun now(network: N?): Boolean? {
        if (said && network == last) return null
        said = true
        last = network
        return network != null
    }
}

/**
 * The network a background job waits for: one that leads to the internet,
 * also where Android could not prove that it does.
 *
 * What WorkManager calls connected is a network Android has "validated": an
 * address of Google's has answered over it. Where Google is out of reach none
 * ever is. The phone is online all day, and a job that waits for that never
 * runs. From Android 9 on a job says itself what it needs; [before] is what
 * an older phone is asked for.
 */
fun anyNetwork(before: NetworkType = NetworkType.CONNECTED): Constraints = Constraints.Builder()
    .setRequiredNetworkRequest(
        NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            // Asked for unless it is said: a VPN leads there as well.
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .build(),
        before,
    )
    .build()
