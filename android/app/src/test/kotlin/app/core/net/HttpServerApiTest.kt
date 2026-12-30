package app.core.net

import app.core.common.Diag
import app.core.common.FakeClock
import app.core.model.AccountStatus
import app.core.model.AppEvent
import app.core.model.ConsentKind
import app.core.model.ConsentVersions
import app.core.model.AuthResult
import app.core.model.SocialProfileBody
import app.core.model.NewPlanBody
import app.core.model.AuthUser
import app.core.model.BazaarPurchaseRequest
import app.core.model.BoostKind
import app.core.model.CallKind
import app.core.model.ChatMediaUploadRequest
import app.core.model.ConversationPatch
import app.core.model.CrashKind
import app.core.model.CrashReport
import app.core.model.DeviceInfo
import app.core.model.DeviceUpdate
import app.core.model.DistanceUnit
import app.core.model.Gender
import app.core.model.LocationSource
import app.core.model.LocationUpdate
import app.core.model.MessageKind
import app.core.model.NotificationPrefsPatch
import app.core.model.OtpStartRequest
import app.core.model.PhoneStartRequest
import app.core.model.PhotoMime
import app.core.model.PlayPurchaseRequest
import app.core.model.PreferencesPatch
import app.core.model.ProfilePatch
import app.core.model.ProfileVideoUpload
import app.core.model.PurchaseKind
import app.core.model.ReceiptsRequest
import app.core.model.ReportContext
import app.core.model.ReportReason
import app.core.model.ReportRequest
import app.core.model.RequestBox
import app.core.model.RestorePurchase
import app.core.model.SendMessageRequest
import app.core.model.Settings
import app.core.model.SettingsPatch
import app.core.model.Swipe
import app.core.model.SwipeAction
import app.core.model.TravelUpdate
import app.core.model.VoicePromptUpload
import app.core.storage.MemorySecretStore
import app.core.storage.SessionStore
import app.core.testing.Fixtures
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException
import java.time.Instant
import java.time.LocalDate

class HttpServerApiTest {

    private val clock = FakeClock()
    private val secrets = MemorySecretStore()
    private val session = SessionStore(secrets, clock, Diag.Silent)
    private val cache = MemoryResponseCache()
    private val requests = mutableListOf<HttpRequestData>()

    /** What the mock server answers next: status, body and extra headers. */
    private var answer: Triple<HttpStatusCode, String, Map<String, String>> = Triple(HttpStatusCode.OK, "{}", emptyMap())

    private val device = object : DeviceIdentity {
        override suspend fun installId() = "8b0e7f3c-0000-4000-8000-000000000001"
        override fun deviceKey() = "ab".repeat(32)
    }

    private val engine = MockEngine { request ->
        requests += request
        val (status, body, extra) = answer
        val headers = mapOf(HttpHeaders.ContentType to "application/json") + extra
        respond(body, status, headersOf(*headers.map { it.key to listOf(it.value) }.toTypedArray()))
    }

    private val client = ApiClient(
        baseUrl = "https://api.test",
        tokens = session,
        cache = cache,
        engine = engine,
        clientHeader = "play/12030",
        language = { "en" },
        diag = Diag.Silent,
        clock = clock,
        retry = RetryPolicy.NONE,
        pause = {},
    )

    private val api = HttpServerApi(client, session, device, store = "play", clock = clock)

    private suspend fun signIn(id: String = "aaaaaaaaaaaaa") {
        session.signIn(
            AuthResult("at-1", clock.now().plusSeconds(900), "rt-1", null, AuthUser(id, AccountStatus.Active, 0)),
            receivedAtMillis = clock.nowMillis(),
        )
    }

    private fun HttpRequestData.bodyText(): String? = (body as? TextContent)?.text

    private class Case(
        val method: String,
        val verb: HttpMethod,
        val path: String,
        val fixture: String?,
        val status: HttpStatusCode = HttpStatusCode.OK,
        val authenticated: Boolean = true,
        val query: Map<String, String> = emptyMap(),
        val call: suspend ServerApi.() -> Unit,
    )

    private val conv = "1287390234923400001"
    private val check = "1287390234923412345"
    private val callId = "1287390234923499001"
    private val photo = "1287390234923410099"
    private val video = "1287390234923420017"
    private val uid = "bnegar2kq7xm4"

    private val cases = listOf(
        Case("config", HttpMethod.Get, "/v1/config", "config", authenticated = false, query = mapOf("store" to "play", "locale" to "fa")) { config("fa") },
        Case("help", HttpMethod.Get, "/v1/help", "help", authenticated = false, query = mapOf("store" to "play", "locale" to "tr")) { help("tr") },
        Case("startOtp", HttpMethod.Post, "/v1/auth/otp/start", "otp-start", authenticated = false) { startOtp(OtpStartRequest("+989121234567", "fa")) },
        Case("googleNonce", HttpMethod.Post, "/v1/auth/google/nonce", "google-nonce", authenticated = false) { googleNonce() },
        Case("startPhoneChange", HttpMethod.Post, "/v1/me/phone/start", "otp-start") { startPhoneChange(PhoneStartRequest("+905321234567", "tr")) },
        Case("verifyPhoneChange", HttpMethod.Post, "/v1/me/phone/verify", null, HttpStatusCode.NoContent) { verifyPhoneChange("ch_1", "123456") },
        Case("signInMethods", HttpMethod.Get, "/v1/me/sign-in", "sign-in-methods") { signInMethods() },
        Case("signedInDevices", HttpMethod.Get, "/v1/me/sessions", "signed-in-devices") { signedInDevices() },
        Case("signOutDevice", HttpMethod.Delete, "/v1/me/sessions/131020253617455201", null, HttpStatusCode.NoContent) { signOutDevice("131020253617455201") },
        Case("linkGoogle", HttpMethod.Post, "/v1/me/google", null, HttpStatusCode.NoContent) { linkGoogle("id-token", "gn_1") },
        Case("unlinkGoogle", HttpMethod.Delete, "/v1/me/google", null, HttpStatusCode.NoContent) { unlinkGoogle() },
        Case("me", HttpMethod.Get, "/v1/me", "me") { me() },
        Case("setBasics", HttpMethod.Put, "/v1/me/basics", "own-profile") { setBasics(LocalDate.of(1995, 4, 2), Gender.Woman, ConsentVersions(1, 1)) },
        Case("consents", HttpMethod.Get, "/v1/me/consents", "consents") { consents() },
        Case("setConsent", HttpMethod.Put, "/v1/me/consents/marketing_push", "consents") { setConsent(ConsentKind.MarketingPush, 1, accepted = true) },
        Case("updateProfile", HttpMethod.Patch, "/v1/me/profile", "own-profile") { updateProfile(ProfilePatch(about = "Hi")) },
        // The ticket has the chat recording's shape: an id and the presigned PUT.
        Case("startVoicePrompt", HttpMethod.Post, "/v1/me/prompts/voice", "chat-media", HttpStatusCode.Created) {
            startVoicePrompt(VoicePromptUpload(mime = "audio/mp4", bytes = 30_120, durationMs = 7_420))
        },
        Case("updatePreferences", HttpMethod.Patch, "/v1/me/preferences", "preferences") { updatePreferences(PreferencesPatch(ageMax = 40)) },
        Case("updateSettings", HttpMethod.Patch, "/v1/me/settings", "settings") { updateSettings(SettingsPatch(hideAge = true)) },
        Case("updateNotifications", HttpMethod.Patch, "/v1/me/notifications", "notifications") { updateNotifications(NotificationPrefsPatch(previews = false)) },
        Case("updateLocation", HttpMethod.Put, "/v1/me/location", "location") { updateLocation(LocationUpdate(35.7, 51.4, LocationSource.Gps)) },
        Case("startTravel", HttpMethod.Put, "/v1/me/travel", "location") { startTravel(TravelUpdate(745044, 7)) },
        Case("endTravel", HttpMethod.Delete, "/v1/me/travel", "location") { endTravel() },
        Case("cities", HttpMethod.Get, "/v1/cities", "cities", query = mapOf("q" to "teh", "country" to "IR")) { cities("teh", "IR") },
        Case("startPhotoUpload", HttpMethod.Post, "/v1/me/photos", "photo-upload", HttpStatusCode.Created) { startPhotoUpload(3, PhotoMime.Jpeg, 2_000_000) },
        Case("completePhotoUpload", HttpMethod.Post, "/v1/me/photos/$photo/complete", "photo-complete", HttpStatusCode.Accepted) { completePhotoUpload(photo) },
        Case("reorderPhotos", HttpMethod.Put, "/v1/me/photos/order", "own-profile") { reorderPhotos(listOf(photo)) },
        Case("deletePhoto", HttpMethod.Delete, "/v1/me/photos/$photo", null, HttpStatusCode.NoContent) { deletePhoto(photo) },
        Case("startProfileVideo", HttpMethod.Post, "/v1/me/video", "profile-video-upload", HttpStatusCode.Created) {
            startProfileVideo(ProfileVideoUpload(ProfileVideoUpload.MIME, 4_200_000, 12_480))
        },
        Case("completeProfileVideo", HttpMethod.Post, "/v1/me/video/$video/complete", "profile-video-complete", HttpStatusCode.Accepted) { completeProfileVideo(video) },
        Case("deleteProfileVideo", HttpMethod.Delete, "/v1/me/video", null, HttpStatusCode.NoContent) { deleteProfileVideo() },
        Case("profile", HttpMethod.Get, "/v1/profiles/$uid", "profile-card") { profile(uid) },
        Case("verification", HttpMethod.Get, "/v1/me/verification", "verification") { verification() },
        Case("startVerification", HttpMethod.Post, "/v1/me/verification", "verification-start", HttpStatusCode.Created) { startVerification() },
        Case("verificationUpload", HttpMethod.Post, "/v1/me/verification/$check/upload", "verification-upload") { verificationUpload(check, 1_712_345) },
        Case("submitVerification", HttpMethod.Post, "/v1/me/verification/$check/submit", "verification") { submitVerification(check) },
        Case("hiddenContacts", HttpMethod.Get, "/v1/me/hidden-contacts", "hidden-contacts") { hiddenContacts() },
        Case("hideContact", HttpMethod.Post, "/v1/me/hidden-contacts", "hidden-contact", HttpStatusCode.Created) { hideContact("+989120000000") },
        Case("unhideContact", HttpMethod.Delete, "/v1/me/hidden-contacts/123714058321932289", null, HttpStatusCode.NoContent) { unhideContact("123714058321932289") },
        Case("unhideAllContacts", HttpMethod.Delete, "/v1/me/hidden-contacts", null, HttpStatusCode.NoContent) { unhideAllContacts() },
        Case("ownOpener", HttpMethod.Get, "/v1/me/opener", "own-opener") { ownOpener() },
        Case("setOpener", HttpMethod.Put, "/v1/me/opener", "own-opener") { setOpener("Where was the best tea of your life?") },
        Case("deleteOpener", HttpMethod.Delete, "/v1/me/opener", null, HttpStatusCode.NoContent) { deleteOpener() },
        Case("openerOf", HttpMethod.Get, "/v1/profiles/$uid/opener", "profile-opener") { openerOf(uid) },
        Case("news", HttpMethod.Get, "/v1/devices/current/news", "news", query = mapOf("after" to "1290064226123804672")) { news("1290064226123804672") },
        Case("newsToken", HttpMethod.Post, "/v1/devices/current/news/token", "news-token") { newsToken() },
        // Without the session: a report names nobody.
        Case("sendCrash", HttpMethod.Post, "/v1/events/crash", null, HttpStatusCode.NoContent, authenticated = false) { sendCrash(CrashReport(CrashKind.Crash, build = 42, store = "bazaar", stack = "java.lang.IllegalStateException\n\tat a.b.c(SourceFile:12)")) },
        Case("updateDevice", HttpMethod.Put, "/v1/devices/current", null, HttpStatusCode.NoContent) { updateDevice(DeviceUpdate("fcm-token", true, "1.0.0", "en")) },
        Case("deck", HttpMethod.Get, "/v1/deck", "deck", query = mapOf("limit" to "10")) { deck(10) },
        Case("swipe", HttpMethod.Post, "/v1/swipes", "swipes") { swipe(listOf(Swipe(uid, SwipeAction.Like))) },
        Case("likes", HttpMethod.Get, "/v1/likes", "likes", query = mapOf("limit" to "20")) { likes() },
        Case("secondLook", HttpMethod.Get, "/v1/likes/second-look", "likes", query = mapOf("limit" to "20")) { secondLook() },
        Case("quickPasses", HttpMethod.Get, "/v1/likes/second-look", "quick-passes", query = mapOf("kind" to "quick", "limit" to "20")) { quickPasses() },
        Case("views", HttpMethod.Get, "/v1/views", "views", query = mapOf("limit" to "20")) { views() },
        Case("exploreTabs", HttpMethod.Get, "/v1/explore", "explore-tabs") { exploreTabs() },
        Case("explore", HttpMethod.Get, "/v1/explore/marriage", "explore", query = mapOf("cursor" to "c20", "limit" to "20")) { explore("marriage", "c20") },
        Case("conversations", HttpMethod.Get, "/v1/conversations", "conversations", query = mapOf("limit" to "50")) { conversations() },
        Case("messagesBefore", HttpMethod.Get, "/v1/conversations/$conv/messages", "messages", query = mapOf("before" to "1287390234923417605", "limit" to "50")) {
            messagesBefore(conv, "1287390234923417605")
        },
        Case("messagesAfter", HttpMethod.Get, "/v1/conversations/$conv/messages", "messages", query = mapOf("after" to "1287390234923417600", "limit" to "200")) {
            messagesAfter(conv, "1287390234923417600")
        },
        Case("sendMessage", HttpMethod.Post, "/v1/conversations/$conv/messages", "message-sent", HttpStatusCode.Created) {
            sendMessage(conv, SendMessageRequest("7d1c5b8e-3f2a-4c55-9a51-6e2f9d3c1b21", MessageKind.Text, "Hi"))
        },
        Case("startChatMedia", HttpMethod.Post, "/v1/conversations/$conv/media", "chat-media", HttpStatusCode.Created) {
            startChatMedia(conv, ChatMediaUploadRequest(kind = ChatMediaUploadRequest.VOICE, mime = "audio/mp4", bytes = 30_120, durationMs = 7_420))
        },
        Case("chatMediaLink", HttpMethod.Get, "/v1/conversations/$conv/media/1287390234923417850", "chat-media-link") { chatMediaLink(conv, "1287390234923417850") },
        Case("openViewOnce", HttpMethod.Post, "/v1/conversations/$conv/media/1287390234923417942/open", "chat-media-link") { openViewOnce(conv, "1287390234923417942") },
        Case("sendReceipts", HttpMethod.Post, "/v1/conversations/$conv/receipts", null, HttpStatusCode.NoContent) { sendReceipts(conv, ReceiptsRequest(readUpTo = "1")) },
        Case("sendTyping", HttpMethod.Post, "/v1/conversations/$conv/typing", null, HttpStatusCode.NoContent) { sendTyping(conv) },
        Case("conversationPresence", HttpMethod.Get, "/v1/conversations/$conv/presence", "conversation-presence") { conversationPresence(conv) },
        Case("updateConversation", HttpMethod.Patch, "/v1/conversations/$conv", "conversation") { updateConversation(conv, ConversationPatch(muted = true)) },
        Case("unmatch", HttpMethod.Delete, "/v1/conversations/$conv", null, HttpStatusCode.NoContent) { unmatch(conv) },
        Case("sendMessageRequest", HttpMethod.Post, "/v1/message-requests", "request-sent", HttpStatusCode.Created) { sendMessageRequest(uid, "Hello", "c-1") },
        Case("addRequestText", HttpMethod.Post, "/v1/message-requests/1287390234923433001/messages", "request-sent", HttpStatusCode.Created) {
            addRequestText("1287390234923433001", "One more", "c-2")
        },
        Case("messageRequests", HttpMethod.Get, "/v1/message-requests", "requests", query = mapOf("box" to "sent")) { messageRequests(RequestBox.Sent) },
        Case("acceptMessageRequest", HttpMethod.Post, "/v1/message-requests/1287390234923433002/accept", "conversation-body", HttpStatusCode.Created) {
            acceptMessageRequest("1287390234923433002")
        },
        Case("declineMessageRequest", HttpMethod.Post, "/v1/message-requests/1287390234923433002/decline", null, HttpStatusCode.NoContent) {
            declineMessageRequest("1287390234923433002")
        },
        Case("withdrawMessageRequest", HttpMethod.Delete, "/v1/message-requests/1287390234923433001", null, HttpStatusCode.NoContent) {
            withdrawMessageRequest("1287390234923433001")
        },
        Case("placeCall", HttpMethod.Post, "/v1/calls", "call", HttpStatusCode.Created) { placeCall(conv, CallKind.Video) },
        Case("call", HttpMethod.Get, "/v1/calls/$callId", "call") { call(callId) },
        Case("callRang", HttpMethod.Post, "/v1/calls/$callId/rang", null, HttpStatusCode.NoContent) { callRang(callId) },
        Case("acceptCall", HttpMethod.Post, "/v1/calls/$callId/accept", "call-accept") { acceptCall(callId) },
        Case("declineCall", HttpMethod.Post, "/v1/calls/$callId/decline", "call-ended") { declineCall(callId) },
        Case("cancelCall", HttpMethod.Post, "/v1/calls/$callId/cancel", "call-ended") { cancelCall(callId) },
        Case("endCall", HttpMethod.Post, "/v1/calls/$callId/end", "call-ended") { endCall(callId) },
        Case("callToken", HttpMethod.Post, "/v1/calls/$callId/token", "call-token") { callToken(callId) },
        Case("report", HttpMethod.Post, "/v1/reports", "report", HttpStatusCode.Accepted) {
            report(ReportRequest(uid, ReportContext.Profile, ReportReason.Fake))
        },
        Case("block", HttpMethod.Post, "/v1/blocks", null, HttpStatusCode.NoContent) { block(uid) },
        Case("blocks", HttpMethod.Get, "/v1/blocks", "blocks") { blocks() },
        Case("unblock", HttpMethod.Delete, "/v1/blocks/$uid", null, HttpStatusCode.NoContent) { unblock(uid) },
        Case("moderation", HttpMethod.Get, "/v1/me/moderation", "moderation") { moderation() },
        Case("myReports", HttpMethod.Get, "/v1/me/reports", "my-reports", query = mapOf("limit" to "20")) { myReports(20) },
        Case("appeal", HttpMethod.Post, "/v1/appeals", "appeal", HttpStatusCode.Created) { appeal("1287390234923455001", "This was a mistake.") },
        Case("products", HttpMethod.Get, "/v1/store/products", "products-play") { products() },
        Case("verifyPlayPurchase", HttpMethod.Post, "/v1/store/play/purchases", "purchase") {
            verifyPlayPurchase(PlayPurchaseRequest("sub.plus", "tok-1", PurchaseKind.Subscription))
        },
        Case("verifyBazaarPurchase", HttpMethod.Post, "/v1/store/bazaar/purchases", "purchase-pending", HttpStatusCode.Accepted) {
            verifyBazaarPurchase(BazaarPurchaseRequest("sub.plus.1m", "tok-2", "{}", "sig", PurchaseKind.Subscription))
        },
        Case("restorePurchases", HttpMethod.Post, "/v1/store/restore", "restore") { restorePurchases(listOf(RestorePurchase("sub.plus", "tok-1", PurchaseKind.Subscription))) },
        Case("entitlements", HttpMethod.Get, "/v1/me/entitlements", "entitlements") { entitlements() },
        Case("boost", HttpMethod.Post, "/v1/boosts", "boost", HttpStatusCode.Created) { boost(BoostKind.Boost) },
        Case("realtimeToken", HttpMethod.Post, "/v1/realtime/token", "realtime-token") { realtimeToken() },
        Case("deletionPreflight", HttpMethod.Get, "/v1/me/deletion/preflight", "deletion-preflight") { deletionPreflight() },
        Case("deleteAccount", HttpMethod.Post, "/v1/me/deletion", "deletion", HttpStatusCode.Accepted) { deleteAccount("break") },
        Case("restoreAccount", HttpMethod.Post, "/v1/me/restore", "restore-account") { restoreAccount() },
        Case("resubmitReview", HttpMethod.Post, "/v1/me/review/resubmit", "review-resubmit") { resubmitReview() },
        Case("publicDeletionStart", HttpMethod.Post, "/v1/public/account-deletion/start", "public-deletion-start", HttpStatusCode.Accepted, authenticated = false) {
            publicDeletionStart("+989121234567", "fa")
        },
        Case("publicDeletionConfirm", HttpMethod.Post, "/v1/public/account-deletion/confirm", "deletion", HttpStatusCode.Accepted, authenticated = false) {
            publicDeletionConfirm("dr_9c1f", "123456")
        },
        Case("publicDeletionGoogle", HttpMethod.Post, "/v1/public/account-deletion/google", "deletion", HttpStatusCode.Accepted, authenticated = false) {
            publicDeletionGoogle("id-token")
        },
        Case("supportTickets", HttpMethod.Get, "/v1/support/tickets", "support-tickets") { supportTickets() },
        Case("openSupportTicket", HttpMethod.Post, "/v1/support/tickets", "support-ticket", HttpStatusCode.Created) { openSupportTicket("safety", "Help") },
        Case("supportMessages", HttpMethod.Get, "/v1/support/tickets/1287390234923488001/messages", "support-messages") { supportMessages("1287390234923488001") },
        Case("sendSupportMessage", HttpMethod.Post, "/v1/support/tickets/1287390234923488001/messages", "support-message", HttpStatusCode.Created) {
            sendSupportMessage("1287390234923488001", "Thanks")
        },
        Case("closeSupportTicket", HttpMethod.Post, "/v1/support/tickets/1287390234923488001/close", "support-ticket") {
            closeSupportTicket("1287390234923488001")
        },
        Case("requestExport", HttpMethod.Post, "/v1/me/export", "export", HttpStatusCode.Accepted) { requestExport() },
        Case("exportStatus", HttpMethod.Get, "/v1/me/export", "export-status") { exportStatus() },
        Case("sendEvents", HttpMethod.Post, "/v1/events", null, HttpStatusCode.NoContent) {
            sendEvents(listOf(AppEvent("app_open", Instant.parse("2026-11-06T09:14:03.120Z"))))
        },
        Case("campaignOpened", HttpMethod.Post, "/v1/campaigns/42/opened", null, HttpStatusCode.NoContent) { campaignOpened("42", "Jx3fQ0mZtR8bWk-2") },
        Case("announcementEvent", HttpMethod.Post, "/v1/announcements/7/events", null, HttpStatusCode.NoContent) { announcementEvent(7, "tapped") },
        Case("referral", HttpMethod.Get, "/v1/me/referral", "referral") { referral() },
        Case("claimReferral", HttpMethod.Post, "/v1/me/referral/claim", null, HttpStatusCode.NoContent) { claimReferral("H4WJ8NRB") },
        Case("socialProfile", HttpMethod.Get, "/v1/me/social", "social-profile") { socialProfile() },
        Case("updateSocialProfile", HttpMethod.Put, "/v1/me/social", "social-profile") {
            updateSocialProfile(SocialProfileBody(on = true, purposes = listOf(1, 4), line = "Weekend hikes and good coffee.", onMap = true))
        },
        Case("socialMap", HttpMethod.Get, "/v1/social/map", "social-map", query = mapOf("bbox" to "51.20000,35.50000,51.60000,35.90000")) {
            socialMap(51.2, 35.5, 51.6, 35.9)
        },
        Case("socialPeople", HttpMethod.Get, "/v1/social/people", "social-people-page", query = mapOf("cell" to "872cf3016ffffff", "purpose" to "4", "limit" to "20")) {
            socialPeople("872cf3016ffffff", 4, null)
        },
        Case("wave", HttpMethod.Post, "/v1/social/waves", "social-wave-result") { wave("cn5wy6l3naf5b") },
        Case("socialWaves", HttpMethod.Get, "/v1/social/waves", "social-waves-page", query = mapOf("limit" to "20")) { socialWaves(null) },
        Case("hideWave", HttpMethod.Delete, "/v1/social/waves/cn5wy6l3naf5b", null, HttpStatusCode.NoContent) { hideWave("cn5wy6l3naf5b") },
        Case("socialPlans", HttpMethod.Get, "/v1/social/plans", "social-plans-page", query = mapOf("purpose" to "1", "limit" to "20")) {
            socialPlans(1, null)
        },
        Case("myPlans", HttpMethod.Get, "/v1/social/plans/mine", "social-plans-mine") { myPlans() },
        Case("createPlan", HttpMethod.Post, "/v1/social/plans", "social-plan") {
            createPlan(NewPlanBody(1, "Friday hike in Darband", "An easy trail, about three hours.", Instant.parse("2026-11-13T05:30:00Z"), 4))
        },
        Case("cancelPlan", HttpMethod.Delete, "/v1/social/plans/1287390234923430001", null, HttpStatusCode.NoContent) {
            cancelPlan("1287390234923430001")
        },
        Case("requestPlan", HttpMethod.Post, "/v1/social/plans/1287390234923430001/requests", "social-plan-request-result") {
            requestPlan("1287390234923430001", "I’d love to come.")
        },
        Case("withdrawPlanRequest", HttpMethod.Delete, "/v1/social/plans/1287390234923430001/requests", null, HttpStatusCode.NoContent) {
            withdrawPlanRequest("1287390234923430001")
        },
        Case("planRequests", HttpMethod.Get, "/v1/social/plans/1287390234923430001/requests", "social-plan-requests") {
            planRequests("1287390234923430001")
        },
        Case("decidePlanRequest", HttpMethod.Post, "/v1/social/plans/1287390234923430001/requests/q3zt7mbkdawzx", "social-plan-decision") {
            decidePlanRequest("1287390234923430001", "q3zt7mbkdawzx", accept = true)
        },
        Case("gifs", HttpMethod.Get, "/v1/gifs", "gifs-page", query = mapOf("q" to "hello", "limit" to "24")) { gifs("hello", null) },
    )

    /** Sign-in and sign-out change the session, so they have tests of their own below. */
    private val testedApart = setOf("verifyOtp", "signInWithGoogle", "logout")

    /** Members that are not routes. */
    private val notRoutes = setOf("getEvents", "hasSession", "sessionUser", "discardSession", "cachedConfig", "cachedHelp", "cachedMe")

    @Test
    fun everyRouteOfTheInterfaceHasACase() {
        // Default arguments compile to static `name$default` helpers: not routes.
        val methods = ServerApi::class.java.methods
            .filterNot { java.lang.reflect.Modifier.isStatic(it.modifiers) || '$' in it.name }
            .map { it.name }.toSet() - notRoutes
        val covered = cases.map { it.method }.toSet() + testedApart
        assertEquals("ServerApi methods without a route case", emptySet<String>(), methods - covered)
        assertEquals("cases for methods ServerApi does not have", emptySet<String>(), covered - methods)
    }

    @Test
    fun everyRouteSendsItsMethodAndPathAndDecodesItsAnswer() = runTest {
        signIn()
        for (case in cases) {
            requests.clear()
            answer = Triple(case.status, case.fixture?.let(Fixtures::text) ?: "", emptyMap())
            try {
                case.call(api)
            } catch (e: Exception) {
                fail("${case.method}: ${e.javaClass.simpleName}: ${e.message}")
            }
            val request = requests.singleOrNull() ?: fail("${case.method}: expected one request, saw ${requests.size}")
            request as HttpRequestData
            assertEquals("${case.method}: method", case.verb, request.method)
            assertEquals("${case.method}: path", case.path, request.url.encodedPath)
            for ((name, value) in case.query) {
                assertEquals("${case.method}: query $name", value, request.url.parameters[name])
            }
            assertEquals("${case.method}: X-Client", "play/12030", request.headers[ApiClient.CLIENT_HEADER])
            if (case.authenticated) {
                assertEquals("${case.method}: bearer", "Bearer at-1", request.headers[HttpHeaders.Authorization])
            } else {
                assertNull("${case.method}: a public route sent the session", request.headers[HttpHeaders.Authorization])
            }
        }
    }

    /** A [SettingsTap] that writes down each call, its token and how many requests had left by then. */
    private class RecordingTap(private val requests: List<HttpRequestData>) : SettingsTap {
        private var next = 100L
        val events = mutableListOf<String>()

        override fun begin(): Long = next++.also { events += "begin $it with ${requests.size} sent" }

        override fun received(begun: Long, settings: Settings) {
            events += "received $begun with ${requests.size} sent"
        }
    }

    @Test
    fun everyAnswerCarryingTheSettingsReachesTheTapWithTheTokenTakenBeforeItsRequest() = runTest {
        signIn()
        val tap = RecordingTap(requests)
        val tapped = HttpServerApi(client, session, device, store = "play", clock = clock, settingsTap = tap)
        val calls: List<Triple<String, String, suspend ServerApi.() -> Unit>> = listOf(
            Triple("me", "me") { me() },
            Triple("setBasics", "own-profile") { setBasics(LocalDate.of(1995, 4, 2), Gender.Woman, ConsentVersions(1, 1)) },
            Triple("updateProfile", "own-profile") { updateProfile(ProfilePatch(about = "Hi")) },
            Triple("updateSettings", "settings") { updateSettings(SettingsPatch(hideAge = true)) },
        )
        var token = 100L
        for ((name, fixture, call) in calls) {
            requests.clear()
            tap.events.clear()
            cache.forgetAccount()
            answer = Triple(HttpStatusCode.OK, Fixtures.text(fixture), emptyMap())
            tapped.call()
            assertEquals(name, listOf("begin $token with 0 sent", "received $token with 1 sent"), tap.events)
            token++
        }
    }

    @Test
    fun theAccountsDistanceUnitReachesTheTapFromEachAnswerOfMe() = runTest {
        signIn()
        val units = mutableListOf<DistanceUnit>()
        val tap = object : SettingsTap {
            override fun begin(): Long = 0

            override fun received(begun: Long, settings: Settings) = Unit

            override fun distanceUnit(unit: DistanceUnit) {
                units += unit
            }
        }
        val tapped = HttpServerApi(client, session, device, store = "play", clock = clock, settingsTap = tap)
        // A server that does not send it yet: kilometres.
        answer = Triple(HttpStatusCode.OK, Fixtures.text("me"), emptyMap())
        tapped.me()
        cache.forgetAccount()
        val miles = Fixtures.text("me").trimEnd().removeSuffix("}") + ",\"distanceUnit\":\"mi\"}"
        answer = Triple(HttpStatusCode.OK, miles, emptyMap())
        assertEquals(DistanceUnit.Mi, tapped.me().value.distanceUnit)
        assertEquals(listOf(DistanceUnit.Km, DistanceUnit.Mi), units)
    }

    @Test
    fun signingInKeepsTheSessionAndNamesTheDevice() = runTest {
        cache.write("u:someone-else:me", CachedResponse(null, "{}", 0))
        answer = Triple(HttpStatusCode.OK, Fixtures.text("auth-result"), mapOf(HttpHeaders.Date to "Fri, 06 Nov 2026 09:14:03 GMT"))
        val result = api.verifyOtp("ch_8f2a", "123456", DeviceInfo("Pixel 8", "16", "1.0.0", "fa"))

        assertTrue(result.isNew)
        val body = requests.single().bodyText()!!
        assertTrue(body.contains("\"installId\":\"8b0e7f3c-0000-4000-8000-000000000001\""))
        assertTrue(body.contains("\"deviceKey\":\"${"ab".repeat(32)}\""))
        assertTrue(api.hasSession())
        assertEquals(AuthUser("aaaaaaaaaaaaa", AccountStatus.Onboarding, 2), api.sessionUser())
        assertEquals("rt1.1287390234923401.Zm9v", session.tokens()?.refresh)
        assertNull("nothing stored for an earlier account survives a sign-in", cache.read("u:someone-else:me"))
    }

    @Test
    fun googleSignInSendsTheTokenAndTheNonce() = runTest {
        answer = Triple(HttpStatusCode.OK, Fixtures.text("auth-result"), emptyMap())
        api.signInWithGoogle("google-id-token", "gn_1", DeviceInfo("Pixel 8", "16", "1.0.0", "en"))
        val request = requests.single()
        assertEquals("/v1/auth/google", request.url.encodedPath)
        assertNull(request.headers[HttpHeaders.Authorization])
        assertTrue(request.bodyText()!!.contains("\"nonceId\":\"gn_1\""))
        assertTrue(api.hasSession())
    }

    @Test
    fun personalAnswersAreKeptPerAccount() = runTest {
        signIn("aaaaaaaaaaaaa")
        answer = Triple(HttpStatusCode.OK, Fixtures.text("me"), mapOf(HttpHeaders.ETag to "\"m1\""))
        api.me()
        assertNotNull(cache.read("u:aaaaaaaaaaaaa:me"))

        api.discardSession()
        signIn("bbbbbbbbbbbbb")
        requests.clear()
        api.me()
        assertNull("another account never revalidates the first one's copy", requests.single().headers[HttpHeaders.IfNoneMatch])
    }

    @Test
    fun theConfigurationOutlivesTheAccount() = runTest {
        answer = Triple(HttpStatusCode.OK, Fixtures.text("config"), mapOf(HttpHeaders.ETag to "\"c1\""))
        api.config("fa")
        answer = Triple(HttpStatusCode.OK, Fixtures.text("auth-result"), emptyMap())
        api.verifyOtp("ch_8f2a", "123456", DeviceInfo("Pixel 8", "16", "1.0.0", "fa"))
        assertNotNull("after a sign-in", api.cachedConfig("fa"))
        api.discardSession()
        assertNotNull("after a sign-out", api.cachedConfig("fa"))
    }

    @Test
    fun theWriteLagComesFromItsHeader() = runTest {
        signIn()
        answer = Triple(HttpStatusCode.OK, Fixtures.text("messages"), mapOf(ApiClient.WRITE_LAG_HEADER to "2500"))
        val page = api.messagesAfter(conv, "1287390234923417600")
        assertEquals(2_500L, page.writeLagMs)
        assertTrue(page.lagging)
    }

    @Test
    fun aResentMessageIsReportedAsAReplay() = runTest {
        signIn()
        val send = SendMessageRequest("7d1c5b8e-3f2a-4c55-9a51-6e2f9d3c1b21", MessageKind.Text, "Hi")
        answer = Triple(HttpStatusCode.Created, Fixtures.text("message-sent"), emptyMap())
        assertFalse(api.sendMessage(conv, send).replayed)
        answer = Triple(HttpStatusCode.OK, Fixtures.text("message-sent"), emptyMap())
        assertTrue(api.sendMessage(conv, send).replayed)
    }

    @Test
    fun logoutForgetsTheSessionEvenWhenTheServerAlreadyHas() = runTest {
        signIn()
        answer = Triple(HttpStatusCode.Unauthorized, """{"code":"unauthorized"}""", emptyMap())
        // The 401 is answered by a refresh attempt first; that is refused too.
        api.logout()
        assertFalse(api.hasSession())
        assertTrue(secrets.storedSecrets.isEmpty())
    }

    @Test
    fun logoutWithoutANetworkKeepsTheSessionToTryAgain() = runTest {
        signIn()
        val offline = ApiClient(
            "https://api.test", session, cache, MockEngine { throw IOException("offline") }, "play/1", { "en" },
            Diag.Silent, clock = clock, retry = RetryPolicy.NONE, pause = {},
        )
        val api = HttpServerApi(offline, session, device, "play", clock)
        try {
            api.logout()
            fail("expected Network")
        } catch (expected: ApiError.Network) {
        }
        assertTrue(api.hasSession())
    }

    /**
     * The marketing consent's answer is every consent as it stands (the
     * switch shows it); a campaign open goes out once, its id in the path and
     * the push's open proof as its whole JSON body, and the funnel never sends
     * it again: one more try is [app.core.push.CampaignOpens]'s to make.
     */
    @Test
    fun theConsentAnswerIsReadAndACampaignOpenIsSentOnce() = runTest {
        signIn()
        answer = Triple(HttpStatusCode.OK, Fixtures.text("consents"), emptyMap())
        val consents = api.setConsent(ConsentKind.MarketingPush, 1, accepted = false)
        assertEquals("""{"version":1,"accepted":false}""", requests.single().bodyText())
        assertTrue(consents.any { it.kind == ConsentKind.Terms })

        val sent = mutableListOf<HttpRequestData>()
        val down = MockEngine { request ->
            sent += request
            respond("", HttpStatusCode.BadGateway)
        }
        val retrying = ApiClient(
            "https://api.test", session, cache, down, "play/1", { "en" },
            Diag.Silent, clock = clock, retry = RetryPolicy(), pause = {},
        )
        try {
            HttpServerApi(retrying, session, device, "play", clock).campaignOpened("42", "Jx3fQ0mZtR8bWk-2")
            fail("expected the gateway failure")
        } catch (expected: ApiError.Http) {
            assertEquals(502, expected.status)
        }
        assertEquals(1, sent.size)
        assertEquals("/v1/campaigns/42/opened", sent.single().url.encodedPath)
        assertEquals("""{"openSig":"Jx3fQ0mZtR8bWk-2"}""", sent.single().bodyText())
        assertEquals(ContentType.Application.Json, (sent.single().body as TextContent).contentType.withoutParameters())
    }

    /**
     * A support request or message sent with its client id may be sent
     * again after a gateway failure, with the same body (the server answers
     * the first one); without one it is never sent twice. Closing is a POST
     * without a body that may be repeated.
     */
    @Test
    fun supportWritesCarryTheirClientIdAndARetrySendsTheSameBody() = runTest {
        signIn()
        val sent = mutableListOf<HttpRequestData>()
        var failures = 0
        val flaky = MockEngine { request ->
            sent += request
            if (failures > 0) {
                failures--
                respond("", HttpStatusCode.BadGateway)
            } else {
                val fixture = if (request.url.encodedPath.endsWith("/messages")) "support-message" else "support-ticket"
                respond(Fixtures.text(fixture), HttpStatusCode.Created, headersOf(HttpHeaders.ContentType, "application/json"))
            }
        }
        val retrying = ApiClient(
            "https://api.test", session, cache, flaky, "play/1", { "en" },
            Diag.Silent, clock = clock, retry = RetryPolicy(), pause = {},
        )
        val api = HttpServerApi(retrying, session, device, "play", clock)

        failures = 1
        val ticket = api.openSupportTicket("billing", "I paid but the plan still shows free.", subject = "Plan", clientId = "c0a8012e-0000-4000-8000-000000000001")
        assertEquals("1287390234923488002", ticket.id)
        assertEquals(2, sent.size)
        assertEquals(sent[0].bodyText(), sent[1].bodyText())
        assertEquals(
            """{"category":"billing","body":"I paid but the plan still shows free.","subject":"Plan","clientId":"c0a8012e-0000-4000-8000-000000000001"}""",
            sent[0].bodyText(),
        )

        sent.clear()
        failures = 1
        val reply = api.sendSupportMessage("1287390234923488001", "Thanks", clientId = "c0a8012e-0000-4000-8000-000000000002")
        assertEquals(2, sent.size)
        assertEquals("""{"body":"Thanks","clientId":"c0a8012e-0000-4000-8000-000000000002"}""", sent[1].bodyText())
        assertEquals("the answer carries the request after it", app.core.model.TicketStatus.Open, reply.ticket?.status)

        // No client id: a lost answer is not sent again, so nothing is filed twice.
        sent.clear()
        failures = 1
        try {
            api.openSupportTicket("billing", "Again")
            fail("expected the gateway failure")
        } catch (expected: ApiError.Http) {
            assertEquals(502, expected.status)
        }
        assertEquals(1, sent.size)
        assertEquals("""{"category":"billing","body":"Again"}""", sent[0].bodyText())

        // Closing has no body and may be repeated.
        sent.clear()
        failures = 1
        api.closeSupportTicket("1287390234923488001")
        assertEquals(2, sent.size)
        assertEquals(HttpMethod.Post, sent[1].method)
        assertEquals("/v1/support/tickets/1287390234923488001/close", sent[1].url.encodedPath)
        assertNull(sent[1].bodyText())
    }

    @Test
    fun oversizedBatchesAreRefusedBeforeAnyRequest() = runTest {
        signIn()
        try {
            api.swipe(List(21) { Swipe(uid, SwipeAction.Pass) })
            fail("expected a refusal")
        } catch (expected: IllegalArgumentException) {
        }
        api.sendEvents(emptyList())
        assertTrue(requests.isEmpty())
    }
}
