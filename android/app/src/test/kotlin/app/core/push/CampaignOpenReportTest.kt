package app.core.push

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import app.core.common.Diag
import app.core.common.FakeClock
import app.core.model.AccountStatus
import app.core.model.AuthResult
import app.core.model.AuthUser
import app.core.model.Wire
import app.core.net.ApiClient
import app.core.net.DeviceIdentity
import app.core.net.HttpServerApi
import app.core.net.MemoryResponseCache
import app.core.net.RetryPolicy
import app.core.storage.MemorySecretStore
import app.core.storage.SessionStore
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * A campaign tap, from the activity's intent to the request: the report
 * carries the push's open proof as its whole body, and a tap without a proof
 * sends nothing at all. The proof never reaches a log line.
 */
@RunWith(AndroidJUnit4::class)
class CampaignOpenReportTest {

    private val fixtures: File = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
        .map { File(it, "server/packages/shared/fixtures") }
        .first { it.isDirectory }

    private val clock = FakeClock()
    private val session = SessionStore(MemorySecretStore(), clock, Diag.Silent)
    private val sent = mutableListOf<HttpRequestData>()

    /** What the server answers, in order; 204 once the list is used up. */
    private val answers = ArrayDeque<HttpStatusCode>()

    private val engine = MockEngine { request ->
        sent += request
        respond("", answers.removeFirstOrNull() ?: HttpStatusCode.NoContent)
    }

    private val device = object : DeviceIdentity {
        override suspend fun installId() = "8b0e7f3c-0000-4000-8000-000000000001"
        override fun deviceKey() = "ab".repeat(32)
    }

    private val diag = Diag.Recording()
    private val api = HttpServerApi(
        ApiClient(
            "https://api.test", session, MemoryResponseCache(), engine, "play/1", { "en" },
            Diag.Silent, clock = clock, retry = RetryPolicy.NONE, pause = {},
        ),
        session, device, "play", clock,
    )

    private suspend fun signIn() = session.signIn(
        AuthResult("at-1", clock.now().plusSeconds(900), "rt-1", null, AuthUser("aaaaaaaaaaaaa", AccountStatus.Active, 0)),
        receivedAtMillis = clock.nowMillis(),
    )

    /** The tap on the server's offer push, as the system hands it to the activity. */
    private fun tapOnTheFixture(): Pair<Map<String, String>, OpenTarget.Offer> {
        val data = Wire.json.decodeFromString(MapSerializer(String.serializer(), String.serializer()), File(fixtures, "push/offer.json").readText())
        val intent = Intent(Intent.ACTION_MAIN).apply { for ((key, value) in data) putExtra(key, value) }
        return data to OpenTargets.fromIntent(intent) as OpenTarget.Offer
    }

    private fun HttpRequestData.bodyText(): String? = (body as? TextContent)?.text

    @Test
    fun theReportSendsThePushsProofAsItsWholeBody() = runTest {
        signIn()
        val (data, target) = tapOnTheFixture()
        CampaignOpens(api, this, diag).opened(target.campaignId, target.openSig)!!.join()

        val request = sent.single()
        assertEquals(HttpMethod.Post, request.method)
        assertEquals("/v1/campaigns/${data["campaignId"]}/opened", request.url.encodedPath)
        assertTrue((request.body as TextContent).contentType.match(ContentType.Application.Json))
        // The body the server's schema reads: exactly the shared request fixture.
        val body = Wire.json.parseToJsonElement(request.bodyText()!!)
        assertEquals(Wire.json.parseToJsonElement(File(fixtures, "requests/campaign-opened.json").readText()), body)
        assertEquals(data["openSig"], target.openSig)
        assertTrue(diag.lines.isEmpty())
    }

    @Test
    fun aRetryCarriesTheSameProofAndNoLineNamesIt() = runTest {
        signIn()
        val (_, target) = tapOnTheFixture()
        answers += HttpStatusCode.BadGateway
        answers += HttpStatusCode.BadGateway
        CampaignOpens(api, this, diag, retryDelayMs = 10).opened(target.campaignId, target.openSig)!!.join()

        assertEquals("the first try and one more", 2, sent.size)
        assertEquals(sent[0].bodyText(), sent[1].bodyText())
        assertEquals(1, diag.lines.size)
        assertTrue(diag.lines.none { target.openSig!! in it || target.campaignId in it })
    }

    @Test
    fun aTapWithoutAProofSendsNothing() = runTest {
        signIn()
        val (data, _) = tapOnTheFixture()
        val opens = CampaignOpens(api, this, diag)
        for (push in listOf(
            data + ("campaignId" to "0") - "openSig", // a test push
            data - "openSig", // a push from a server that makes no proof
            data + ("openSig" to "short"), // a malformed proof
        )) {
            val target = OpenTargets.fromIntent(Intent(Intent.ACTION_MAIN).apply { for ((key, value) in push) putExtra(key, value) }) as OpenTarget.Offer
            assertNull(target.openSig)
            assertNull("$push", opens.opened(target.campaignId, target.openSig))
        }
        assertTrue(sent.isEmpty())
        assertTrue(diag.lines.isEmpty())
    }
}
