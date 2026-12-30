package app.core.feature.hide

import app.core.common.Diag
import app.core.common.FakeClock
import app.core.model.AccountStatus
import app.core.model.AuthResult
import app.core.model.AuthUser
import app.core.net.ApiClient
import app.core.net.DeviceIdentity
import app.core.net.HttpServerApi
import app.core.net.MemoryResponseCache
import app.core.net.RetryPolicy
import app.core.storage.MemorySecretStore
import app.core.storage.SessionStore
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The whole way of a number through the real client, with the log a debug
 * build keeps: whatever the server says, neither the number nor what the
 * person calls its owner stands in a line of it, and the name never leaves
 * the phone.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class HideLogTest {

    private val clock = FakeClock()
    private val session = SessionStore(MemorySecretStore(), clock, Diag.Silent)
    private val diag = Diag.Recording()
    private val requestLog = mutableListOf<String>()
    private val bodies = mutableListOf<String>()
    private val answers = ArrayDeque<Pair<HttpStatusCode, String>?>()

    private val engine = MockEngine { request ->
        (request.body as? TextContent)?.let { bodies += it.text }
        if (request.method == HttpMethod.Get) return@MockEngine respond("""{"items":[]}""", HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json"))
        val (status, body) = answers.removeFirst() ?: throw IOException("unreachable")
        respond(body, status, headersOf(HttpHeaders.ContentType, if (status.value < 400) "application/json" else "application/problem+json"))
    }

    private val client = ApiClient(
        baseUrl = "https://api.test/",
        tokens = session,
        cache = MemoryResponseCache(),
        engine = engine,
        clientHeader = ApiClient.clientHeader("bazaar", 1),
        language = { "fa" },
        diag = diag,
        debugLog = { requestLog += it },
        clock = clock,
        retry = RetryPolicy.NONE,
        pause = {},
    )

    private val device = object : DeviceIdentity {
        override suspend fun installId() = "8b0e7f3c-0000-4000-8000-000000000001"
        override fun deviceKey() = "ab".repeat(32)
    }

    @Test
    fun neitherTheNumberNorTheNameIsInAnyLogAndTheNameIsInNoRequest() = runTest {
        session.signIn(AuthResult("at-1", clock.now().plusSeconds(900), "rt-1", null, AuthUser("aaaaaaaaaaaaa", AccountStatus.Active, 0)), receivedAtMillis = clock.nowMillis())
        val api = HttpServerApi(client, session, device, store = "bazaar", clock = clock)
        val people = HiddenPeople(api, HiddenNotes(MemorySecretStore()), clock, CoroutineScope(UnconfinedTestDispatcher(testScheduler)), account = { "aaaaaaaaaaaaa" })
        fun problem(status: Int, code: String) = HttpStatusCode.fromValue(status) to """{"status":$status,"code":"$code"}"""
        answers += listOf(
            HttpStatusCode.OK to """{"id":"131707781072814080","createdAt":"2026-12-30T10:39:42.021Z"}""",
            problem(400, "phone_invalid"),
            problem(422, "phone_own"),
            problem(429, "quota_exceeded"),
            problem(403, "hidden_contacts_off"),
            null,
        )
        repeat(6) { people.hide("+98912345676$it", "نگار $it") }
        answers += HttpStatusCode.NoContent to ""
        advanceUntilIdle()
        // The client works on its own threads.
        repeat(200) {
            if (people.list.value.coming.isEmpty()) return@repeat
            Thread.sleep(10)
            advanceUntilIdle()
        }
        assertEquals("every one of them was answered", 6, people.list.value.words.size)
        assertEquals((0..5).map { """{"phone":"+98912345676$it"}""" }, bodies)
        assertTrue("refusals are in the app's own log, by route and code", diag.lines.any { "phone_own" in it })
        for (line in diag.lines + requestLog) {
            assertFalse(line, "912345" in line)
            assertFalse(line, "نگار" in line)
        }
        assertEquals("nothing of these requests is in the request log at all", emptyList<String>(), requestLog.filter { "hidden-contacts" in it })
    }
}
