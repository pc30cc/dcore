package app.core.store

import android.content.Context
import app.core.common.Diag
import com.android.installreferrer.api.InstallReferrerClient
import com.android.installreferrer.api.InstallReferrerStateListener
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume

/**
 * Play's install referrer: one connection to the Play Store app, its answer,
 * then closed. Null when Play is missing, the connection fails or takes more
 * than a few seconds; never an error.
 */
internal class PlayInstallReferrer(private val context: Context, private val diag: Diag) : InstallReferrer {
    override suspend fun read(): String? = withTimeoutOrNull(TIMEOUT_MS) {
        val client = InstallReferrerClient.newBuilder(context.applicationContext).build()
        try {
            suspendCancellableCoroutine { continuation ->
                runCatching {
                    client.startConnection(object : InstallReferrerStateListener {
                        override fun onInstallReferrerSetupFinished(responseCode: Int) {
                            val referrer = if (responseCode == InstallReferrerClient.InstallReferrerResponse.OK) {
                                runCatching { client.installReferrer.installReferrer }.getOrNull()
                            } else {
                                diag.info(AREA, "install referrer unavailable ($responseCode)")
                                null
                            }
                            if (continuation.isActive) continuation.resume(referrer)
                        }

                        override fun onInstallReferrerServiceDisconnected() {
                            if (continuation.isActive) continuation.resume(null)
                        }
                    })
                }.onFailure { if (continuation.isActive) continuation.resume(null) }
            }
        } finally {
            runCatching { client.endConnection() }
        }
    }

    private companion object {
        const val TIMEOUT_MS = 5_000L
        const val AREA = "Store"
    }
}
