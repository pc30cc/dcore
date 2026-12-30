package app.core.net

import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.common.Diag
import app.core.storage.MemorySecretStore
import app.core.storage.SessionStore
import io.ktor.client.HttpClient
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.Serializable
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.Protocol
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.io.InputStream
import java.io.OutputStream
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import kotlin.time.measureTime

/**
 * What becomes of a connection that dies without a word: a real HTTP/2 server
 * behind a [Relay] that can stop passing anything on while the connection
 * stays open, as a filter or a VPN does.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [35])
class LinesTest {

    @Serializable
    data class Doc(val n: Int)

    private val server = MockWebServer().apply { protocols = listOf(Protocol.H2_PRIOR_KNOWLEDGE) }
    private lateinit var relay: Relay

    @Before
    fun start() {
        server.start()
        relay = Relay(server.port)
    }

    @After
    fun stop() {
        relay.close()
        server.close()
    }

    private fun lines(pingMillis: Long = NEVER, inFront: () -> Boolean = { true }) =
        Lines(pingMillis, inFront, opening = { protocols(listOf(Protocol.H2_PRIOR_KNOWLEDGE)) })

    private fun answer(n: Int) = server.enqueue(MockResponse.Builder().addHeader("Content-Type", "application/json").body("""{"n":$n}""").build())

    private fun http(lines: Lines, requestMs: Long = 20_000) = HttpClient(lines.api()) {
        install(HttpTimeout) { requestTimeoutMillis = requestMs }
    }

    private suspend fun HttpClient.read(): String = get("http://127.0.0.1:${relay.port}/v1/me").bodyAsText()

    @Test
    fun aDeadLineIsFoundByItsPingAndTheReadGoesOverANewOne() = runBlocking {
        val http = http(lines(pingMillis = 300))
        answer(1)
        assertEquals("""{"n":1}""", http.read())
        assertEquals(1, relay.opened)

        relay.swallow()
        answer(2)
        val took = measureTime { assertEquals("""{"n":2}""", http.read()) }

        assertEquals(2, relay.opened)
        assertTrue("$took", took.inWholeMilliseconds < 5_000)
    }

    @Test
    fun aWriteOnALineThatDiesIsNeverSentASecondTimeByItself() = runBlocking {
        val http = http(lines(pingMillis = 300))
        answer(1)
        http.read()

        // The server gets it, and its answer is lost on the way.
        relay.swallow(answersOnly = true)
        answer(2)
        answer(3)
        val failed = runCatching { http.post("http://127.0.0.1:${relay.port}/v1/swipes") { setBody("{}") } }

        assertTrue("$failed", failed.isFailure)
        assertEquals("one connection only", 1, relay.opened)
        assertEquals("the read and one write", 2, server.requestCount)
    }

    @Test
    fun theFunnelAsksASilentLineOnceAndThenANewOne() = runBlocking {
        val lines = lines()
        val api = ApiClient(
            baseUrl = "http://127.0.0.1:${relay.port}/",
            tokens = SessionStore(MemorySecretStore(), app.core.common.Clock.System, Diag.Silent),
            cache = MemoryResponseCache(),
            engine = lines.api(),
            clientHeader = "bazaar/1",
            language = { "fa" },
            diag = Diag.Silent,
        )
        answer(1)
        assertEquals(1, api.get("config", "v1/config", Doc.serializer(), authenticated = false).value.n)

        relay.swallow()
        answer(2)
        val took = measureTime { assertEquals(2, api.get("config", "v1/config", Doc.serializer(), authenticated = false).value.n) }

        assertEquals(2, relay.opened)
        // Seven seconds of silence, one for the line to answer, and the new line.
        assertTrue("$took", took.inWholeMilliseconds in ApiClient.SILENCE_MS..ApiClient.SILENCE_MS + 4_000)
    }

    @Test
    fun aNewNetworkGetsItsOwnLine() = runBlocking {
        val lines = lines()
        val http = http(lines)
        answer(1)
        http.read()
        answer(2)
        http.read()
        assertEquals("the line is used again", 1, relay.opened)

        lines.renew()
        answer(3)
        http.read()
        assertEquals(2, relay.opened)
    }

    @Test
    fun outOfSightNoLineIsKept() = runBlocking {
        var inFront = true
        val http = http(lines(inFront = { inFront }))
        answer(1)
        http.read()
        inFront = false
        repeat(2) {
            answer(2 + it)
            http.read()
            relay.eventually("open lines") { open == 0 }
        }
        // The line from before was still there for the first of them; the second opened its own.
        assertEquals(2, relay.opened)
    }

    /** Passes everything on between a client and the server, until it is told to swallow: the connections stay open, and nothing comes through. */
    private class Relay(private val to: Int) : AutoCloseable {
        private val socket = ServerSocket(0, 50, java.net.InetAddress.getByName("127.0.0.1"))
        private val pairs = CopyOnWriteArrayList<Pair>()
        val port: Int get() = socket.localPort

        @Volatile var opened = 0
            private set

        val open: Int get() = pairs.count { !it.client.isClosed }

        init {
            thread(isDaemon = true) {
                while (!socket.isClosed) {
                    val client = runCatching { socket.accept() }.getOrNull() ?: break
                    opened++
                    pairs += Pair(client, Socket("127.0.0.1", to))
                }
            }
        }

        fun swallow(answersOnly: Boolean = false) = pairs.forEach {
            it.answers = false
            if (!answersOnly) it.questions = false
        }

        fun eventually(what: String, done: Relay.() -> Boolean) {
            val until = System.nanoTime() + 5_000_000_000
            while (!done()) {
                check(System.nanoTime() < until) { "$what: $open of $opened" }
                Thread.sleep(10)
            }
        }

        override fun close() {
            socket.close()
            pairs.forEach { it.close() }
        }

        private class Pair(val client: Socket, val server: Socket) : AutoCloseable {
            @Volatile var questions = true

            @Volatile var answers = true

            init {
                thread(isDaemon = true) { pass(client.getInputStream(), server.getOutputStream()) { questions } }
                thread(isDaemon = true) { pass(server.getInputStream(), client.getOutputStream()) { answers } }
            }

            private fun pass(from: InputStream, to: OutputStream, through: () -> Boolean) {
                runCatching {
                    val some = ByteArray(8_192)
                    while (true) {
                        val n = from.read(some)
                        if (n < 0) break
                        if (through()) {
                            to.write(some, 0, n)
                            to.flush()
                        }
                    }
                }
                close()
            }

            override fun close() {
                client.close()
                server.close()
            }
        }
    }

    private companion object {
        /** Long enough that no ping comes into a test. */
        const val NEVER = 600_000L
    }
}
