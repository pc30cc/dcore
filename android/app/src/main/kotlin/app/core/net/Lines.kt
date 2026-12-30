package app.core.net

import io.ktor.client.engine.HttpClientEngine
import io.ktor.client.engine.okhttp.OkHttp
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.EventListener
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * The connections the app holds open, and when it gives them up.
 *
 * One HTTP/2 connection carries every call to the API. A mobile network, a
 * filter on it, or a VPN app that changes its server behind the same tunnel
 * can swallow that connection without a word: it still looks open, and
 * whatever goes over it is lost, the next try and the session's renewal with
 * it, for the minutes the system needs to notice. So:
 *
 * - While it is open the API's line is asked with a ping every [pingMillis].
 *   No answer before the next one closes it: what waited on it fails at once
 *   and is asked again over a new line. (A read that hears nothing gives up
 *   sooner, [ApiClient].)
 * - When the phone changes its network, and when the app leaves the screen,
 *   the lines nobody uses are closed ([renew]): none is trusted after a night
 *   in a pocket.
 * - Out of sight the API's line goes with the call it was opened for, so
 *   that no ping keeps the radio awake.
 *
 * Pictures and uploads have lines of their own, without pings: behind a photo
 * on a slow network the answer to a ping comes late, and a line that works
 * would be closed.
 */
class Lines(
    private val pingMillis: Long = PING_MS,
    /** Whether somebody looks at the app. */
    private val inFront: () -> Boolean = { true },
    private val io: CoroutineDispatcher = Dispatchers.IO,
    /** For tests: how a line is opened there. */
    private val opening: OkHttpClient.Builder.() -> Unit = {},
) {
    private val api = ConnectionPool(MOST_UNUSED, KEEP_SECONDS, TimeUnit.SECONDS)
    private val heavy = ConnectionPool(MOST_UNUSED, KEEP_SECONDS, TimeUnit.SECONDS)

    /** For the API: small questions, small answers. */
    fun api(): HttpClientEngine = OkHttp.create {
        config {
            connectionPool(api)
            pingInterval(pingMillis, TimeUnit.MILLISECONDS)
            addInterceptor(PostedOnce)
            eventListener(OutOfSight())
            opening()
        }
    }

    /** For everything else that is asked with Ktor: uploads, the copies of the origins list. */
    fun other(): HttpClientEngine = OkHttp.create {
        config {
            connectionPool(heavy)
            opening()
        }
    }

    /** For the pictures (Coil brings its own calls). */
    fun pictures(): OkHttpClient = OkHttpClient.Builder().connectionPool(heavy).apply(opening).build()

    /** Closes the lines nobody uses. Away from the caller's thread: saying goodbye on a line is a write. */
    suspend fun renew() = withContext(io) {
        api.evictAll()
        heavy.evictAll()
    }

    private inner class OutOfSight : EventListener() {
        override fun callEnd(call: Call) = over()

        override fun callFailed(call: Call, ioe: IOException) = over()

        private fun over() {
            if (!inFront()) api.evictAll()
        }
    }

    /**
     * A POST goes out once. OkHttp sends a request again by itself when its
     * line breaks before the answer; the server may have had the first one,
     * and only the funnel knows which calls bear that ([Idempotency]).
     */
    private object PostedOnce : Interceptor {
        override fun intercept(chain: Interceptor.Chain) = chain.proceed(chain.request().let { if (it.method == "POST") it.once() else it })

        private fun Request.once(): Request = body?.let { newBuilder().method(method, Once(it)).build() } ?: this

        private class Once(private val body: RequestBody) : RequestBody() {
            override fun contentType() = body.contentType()

            override fun contentLength() = body.contentLength()

            override fun isOneShot() = true

            override fun writeTo(sink: BufferedSink) = body.writeTo(sink)
        }
    }

    private companion object {
        /** Two of these are the longest a dead line goes unnoticed. */
        const val PING_MS = 8_000L

        /** How long an unused line waits for the next call. */
        const val KEEP_SECONDS = 120L
        const val MOST_UNUSED = 5
    }
}
