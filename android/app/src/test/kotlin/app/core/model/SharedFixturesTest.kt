package app.core.model

import app.core.model.SignedInDevices
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.time.Instant
import java.time.LocalDate

/**
 * The server's contract fixtures (`server/packages/shared/fixtures`), decoded
 * with the app's models. The server validates every one of these files
 * strictly against its schemas, so a file that decodes here, with no field
 * falling back to `Unknown`, is a shape both sides agree on. The files are
 * read from the repository: unit tests run inside `android/app`.
 *
 * The app's own examples in `src/test/resources/fixtures/v1` stay: they mix
 * in unknown keys and values on purpose, to prove the models degrade.
 */
class SharedFixturesTest {

    private val root: File = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
        .map { File(it, "server/packages/shared/fixtures") }
        .firstOrNull { it.isDirectory }
        ?: error("server/packages/shared/fixtures not found above ${System.getProperty("user.dir")}")

    private fun names(dir: String): List<String> =
        File(root, dir).listFiles().orEmpty().filter { it.name.endsWith(".json") }.map { it.name.removeSuffix(".json") }.sorted()

    private fun text(dir: String, name: String): String = File(root, "$dir/$name.json").readText()

    /** Which model reads each response fixture. A fixture with no entry fails [everyResponseDecodes]. */
    private val responses: Map<String, KSerializer<*>> = mapOf(
        "appeal" to AppealBody.serializer(),
        "auth-result" to AuthResult.serializer(),
        "blocks" to BlockList.serializer(),
        "call-acceptance" to CallAcceptance.serializer(),
        "call-body" to CallBody.serializer(),
        "call-token" to CallToken.serializer(),
        "cities" to CityList.serializer(),
        "config" to Config.serializer(),
        "consents" to ConsentList.serializer(),
        "conversation" to Conversation.serializer(),
        "conversation-body" to ConversationBody.serializer(),
        "conversation-presence" to PeerPresence.serializer(),
        "conversations-page" to ConversationsPage.serializer(),
        "message-request-sent" to SentRequestBody.serializer(),
        "message-requests-page" to MessageRequestsPage.serializer(),
        "messages-page" to MessagesPage.serializer(),
        "sent-message" to SentMessageBody.serializer(),
        "sent-view-once" to SentMessageBody.serializer(),
        "chat-media-upload" to ChatMediaTicket.serializer(),
        "chat-media-link" to ChatMediaLink.serializer(),
        "deck-page" to DeckPage.serializer(),
        "likes-page" to LikesPage.serializer(),
        "quick-passes" to QuickPassesPage.serializer(),
        "swipes-result" to SwipesResult.serializer(),
        "deletion" to DeletionScheduled.serializer(),
        "deletion-preflight" to DeletionPreflight.serializer(),
        "google-nonce" to GoogleNonce.serializer(),
        "sign-in-methods" to SignInMethods.serializer(),
        "signed-in-devices" to SignedInDevices.serializer(),
        "location" to LocationResult.serializer(),
        "me" to Me.serializer(),
        "me-deleted" to Me.serializer(),
        "me-onboarding" to Me.serializer(),
        "moderation" to ModerationHistory.serializer(),
        "my-reports" to MyReports.serializer(),
        "notifications" to NotificationPrefs.serializer(),
        "otp-start" to OtpChallenge.serializer(),
        "own-profile" to OwnProfile.serializer(),
        "own-profile-video" to OwnProfile.serializer(),
        "photo-complete" to PhotoCompleted.serializer(),
        "photo-upload" to PhotoUploadTicket.serializer(),
        "video-upload" to ProfileVideoTicket.serializer(),
        "preferences" to DiscoveryPreferences.serializer(),
        "profile-card" to ProfileCard.serializer(),
        "profile-card-links" to ProfileCard.serializer(),
        "profile-card-video" to ProfileCard.serializer(),
        "public-deletion-start" to PublicDeletionChallenge.serializer(),
        "realtime-token" to RealtimeToken.serializer(),
        "report" to ReportReceipt.serializer(),
        "restore-account" to RestoredAccount.serializer(),
        "settings" to Settings.serializer(),
        "token-pair" to TokenPair.serializer(),
        "travel" to AccountLocation.serializer(),
        "views-page" to ViewsPage.serializer(),
        "explore-tabs" to ExploreTabs.serializer(),
        "explore-page" to ExplorePage.serializer(),
        "export-started" to ExportStarted.serializer(),
        "export-status" to ExportStatus.serializer(),
        "store-products" to StoreProducts.serializer(),
        "store-preview" to StoreProducts.serializer(),
        "purchase-result" to PurchaseResult.serializer(),
        "purchase-pending" to PurchaseResult.serializer(),
        "restore-result" to RestoreResult.serializer(),
        "entitlements" to Entitlements.serializer(),
        "boost-started" to BoostStarted.serializer(),
        "gifs-page" to GifPage.serializer(),
        "help" to HelpDocument.serializer(),
        "referral" to ReferralInfo.serializer(),
        "social-profile" to SocialProfile.serializer(),
        "social-map" to SocialMap.serializer(),
        "social-people-page" to SocialPeoplePage.serializer(),
        "social-waves-page" to SocialPeoplePage.serializer(),
        "social-wave-result" to SocialWaveResult.serializer(),
        "social-plans-page" to SocialPlansPage.serializer(),
        "social-plans-mine" to MyPlans.serializer(),
        "social-plan" to PlanAnswer.serializer(),
        "social-plan-request-result" to PlanRequestResult.serializer(),
        "social-plan-requests" to PlanRequests.serializer(),
        "social-plan-decision" to SocialWaveResult.serializer(),

        // content

        // growth

        // face check, hidden numbers, opening questions, news without Google
        "verification" to Verification.serializer(),
        "verification-start" to VerificationTicket.serializer(),
        "verification-upload" to VerificationLink.serializer(),
        "hidden-contact" to HiddenContact.serializer(),
        "hidden-contacts" to HiddenContacts.serializer(),
        "own-opener" to OwnOpenerAnswer.serializer(),
        "profile-opener" to OpenerAnswer.serializer(),
        "news" to NewsPage.serializer(),
        "news-token" to NewsToken.serializer(),

        // app
        "me-review" to Me.serializer(),
        "review-resubmit" to ReviewResubmitted.serializer(),

        // support
        "support-tickets-page" to SupportTickets.serializer(),
        "support-ticket-body" to SupportTicketBody.serializer(),
        "support-messages-page" to SupportMessages.serializer(),
        "support-message-body" to SupportMessageBody.serializer(),
    )

    /**
     * The model of every request body the app builds that has a shared
     * fixture (`fixtures/requests`). A fixture with no entry fails
     * [everyRequestBodyIsEncodedAsTheServerReadsIt].
     */
    private val requestBodies: Map<String, KSerializer<*>> = mapOf(
        // auth
        "google-link" to GoogleLinkRequest.serializer(),
        // growth
        "campaign-opened" to CampaignOpenedBody.serializer(),
        "announcement-event" to AnnouncementEventBody.serializer(),
        "referral-claim" to ReferralClaimBody.serializer(),
        "social-profile" to SocialProfileBody.serializer(),
        "social-wave" to SocialWaveBody.serializer(),
        "social-plan" to NewPlanBody.serializer(),
        "social-plan-request" to PlanRequestBody.serializer(),
        "social-plan-decision" to PlanDecisionBody.serializer(),

        // hidden numbers, opening questions, crash reports
        "hide-contact" to HideContactRequest.serializer(),
        "opener" to OpenerRequest.serializer(),
        "crash-report" to CrashReport.serializer(),

        // chat
        "chat-media-upload" to ChatMediaUploadRequest.serializer(),
        "chat-media-upload-image" to ChatMediaUploadRequest.serializer(),
        "send-voice" to SendMessageRequest.serializer(),
        "send-image" to SendMessageRequest.serializer(),
        "send-view-once" to SendMessageRequest.serializer(),
    )

    /** The model of every realtime event's payload (`d`). A fixture with no entry fails [everyRealtimePayloadDecodesWithoutFallingBack]. */
    private val realtimePayloads: Map<String, KSerializer<*>> = mapOf(
        RealtimeTypes.MESSAGE to Message.serializer(),
        RealtimeTypes.RECEIPT to ReceiptEvent.serializer(),
        RealtimeTypes.TYPING to TypingEvent.serializer(),
        RealtimeTypes.CONVERSATION to ConversationEvent.serializer(),
        RealtimeTypes.CONVERSATION_END to ConversationEndEvent.serializer(),
        RealtimeTypes.MESSAGE_OPENED to MessageOpenedEvent.serializer(),
        RealtimeTypes.LIKE to LikeEvent.serializer(),
        RealtimeTypes.REQUEST to RequestEvent.serializer(),
        RealtimeTypes.CALL to Call.serializer(),
        RealtimeTypes.ENTITLEMENT to EntitlementEvent.serializer(),
        RealtimeTypes.PROFILE to ProfileEvent.serializer(),
        RealtimeTypes.ACCOUNT to AccountEvent.serializer(),
        RealtimeTypes.SUPPORT to SupportEvent.serializer(),
        RealtimeTypes.CONFIG to ConfigEvent.serializer(),
        // It says only that something waits: the list says what.
        RealtimeTypes.NEWS to MapSerializer(String.serializer(), String.serializer()),
    )

    /** The `const val` strings of an object of constants (`RealtimeTypes`, `PushTypes`, `ProblemCodes`). */
    private fun constants(holder: Any): Set<String> = holder.javaClass.declaredFields
        .filter { java.lang.reflect.Modifier.isStatic(it.modifiers) && it.type == String::class.java }
        .map { it.isAccessible = true; it.get(null) as String }
        .toSet()

    @Suppress("UNCHECKED_CAST")
    private fun roundTrip(serializer: KSerializer<*>, json: String): JsonElement {
        val value = Wire.json.decodeFromString(serializer, json)
        return Wire.json.encodeToJsonElement(serializer as KSerializer<Any?>, value)
    }

    /** Every string in a tree: an enum that fell back to `Unknown` encodes as "unknown". */
    private fun strings(element: JsonElement): Sequence<String> = when (element) {
        is JsonObject -> element.values.asSequence().flatMap { strings(it) }
        is kotlinx.serialization.json.JsonArray -> element.asSequence().flatMap { strings(it) }
        is JsonPrimitive -> if (element.isString) sequenceOf(element.content) else emptySequence()
    }

    @Test
    fun everyResponseDecodesWithoutFallingBack() {
        val files = names("v1").filterNot { it.startsWith("problem-") }
        assertTrue("shared fixtures were found", files.size > 20)
        assertEquals("fixtures without a model", emptyList<String>(), files - responses.keys)
        assertEquals("models without a fixture", emptyList<String>(), (responses.keys - files.toSet()).toList())
        for (name in files) {
            val back = try {
                roundTrip(responses.getValue(name), text("v1", name))
            } catch (e: SerializationException) {
                fail("$name did not decode: ${e.message}")
                return
            }
            assertFalse("$name has a value this build does not know", strings(back).any { it == "unknown" })
        }
    }

    /**
     * The server validates every request fixture strictly against the schema
     * of its route, so a body the app encodes to exactly the fixture's JSON
     * is one the route reads (no key missing, none extra).
     */
    @Test
    fun everyRequestBodyIsEncodedAsTheServerReadsIt() {
        val files = names("requests")
        assertTrue("request fixtures were found", files.isNotEmpty())
        assertEquals("request fixtures without a model", emptyList<String>(), files - requestBodies.keys)
        assertEquals("models without a request fixture", emptyList<String>(), (requestBodies.keys - files.toSet()).toList())
        for (name in files) {
            val sent = Wire.json.parseToJsonElement(text("requests", name))
            assertEquals(name, sent, roundTrip(requestBodies.getValue(name), sent.toString()))
        }
    }

    @Test
    fun theProfileVideoReadsAsTheServerMeantIt() {
        val own = Wire.json.decodeFromString(OwnProfile.serializer(), text("v1", "own-profile-video")).video!!
        assertEquals(PhotoStatus.Review, own.status)
        assertEquals(12_480L, own.durationMs)
        assertEquals(720 to 1280, own.w to own.h)
        assertTrue(own.posterUrl!!.isNotBlank() && own.url!!.isNotBlank())
        val card = Wire.json.decodeFromString(ProfileCard.serializer(), text("v1", "profile-card-video")).video!!
        assertEquals(9_960L, card.durationMs)
        assertTrue(card.url.isNotBlank() && card.posterUrl.isNotBlank())
        val ticket = Wire.json.decodeFromString(ProfileVideoTicket.serializer(), text("v1", "video-upload"))
        assertEquals("1287390234923410240", ticket.videoId)
        assertEquals("video/mp4", ticket.upload.headers["Content-Type"])
    }

    @Test
    fun theAccountReadsAsTheServerMeantIt() {
        val me = Wire.json.decodeFromString(Me.serializer(), text("v1", "me"))
        assertEquals(AccountStatus.Active, me.status)
        assertEquals(StoreName.Bazaar, me.store)
        assertEquals(listOf(ConsentKind.Terms), me.consentsDue)
        assertEquals(ModerationKind.Suspension, me.moderation.single().kind)
        val profile = me.profile!!
        assertEquals(LocalDate.of(1996, 9, 14), profile.birthDate)
        assertEquals(
            listOf(PhotoStatus.Approved, PhotoStatus.Rejected, PhotoStatus.Processing, PhotoStatus.Review),
            profile.photos.map { it.status },
        )
        assertTrue(profile.settings.modeRomance)

        val onboarding = Wire.json.decodeFromString(Me.serializer(), text("v1", "me-onboarding"))
        assertEquals(null, onboarding.profile)
        assertEquals(listOf(ConsentKind.Terms, ConsentKind.Privacy, ConsentKind.Guidelines), onboarding.consentsDue)

        val config = Wire.json.decodeFromString(Config.serializer(), text("v1", "config"))
        assertEquals(2, config.legal.versions.terms)
        assertTrue(config.catalog.fields.single { it.key == "religion" }.sensitive)
    }

    /**
     * The catalogue's filter and choice rules (`premium`, `maxChoices`, a
     * number's range and unit) and the panel's text overrides by resource
     * name read as the server sends them; a server without the two newer
     * keys means every filter is paid and no choice has a limit.
     */
    @Test
    fun theCatalogueAndTheTextOverridesReadAsTheServerMeantThem() {
        val config = Wire.json.decodeFromString(Config.serializer(), text("v1", "config"))
        val fields = config.catalog.fields.associateBy { it.key }
        val height = fields.getValue("height")
        assertEquals(false, height.premium)
        assertEquals(120, height.min)
        assertEquals(230, height.max)
        assertEquals("cm", height.unit)
        assertTrue(fields.getValue("smoking").premium)
        assertEquals(2, fields.getValue("languages").maxChoices)
        assertNull(fields.getValue("smoking").maxChoices)
        assertEquals(mapOf("deck_filters" to "Search filters"), config.strings)

        val older = Wire.json.parseToJsonElement(text("v1", "config")).jsonObject.let { root ->
            val catalog = root["catalog"]!!.jsonObject
            val bare = kotlinx.serialization.json.JsonArray(
                (catalog["fields"] as kotlinx.serialization.json.JsonArray).map { JsonObject(it.jsonObject - "premium" - "maxChoices") },
            )
            JsonObject(root + ("catalog" to JsonObject(catalog + ("fields" to bare))))
        }
        val read = Wire.json.decodeFromString(Config.serializer(), older.toString()).catalog.fields
        assertTrue("every filter is paid without the key", read.all { it.premium })
        assertTrue(read.all { it.maxChoices == null })
    }

    /**
     * The template fields (`config.ui`, `settings.template`) read strictly
     * whether the server's fixtures carry them yet or not: each fixture is
     * read as it is, with the fields taken out (a server older than
     * templates) and with them put in, and the fields come back unchanged.
     */
    @Test
    fun theTemplateFieldsReadWithAndWithoutThem() {
        val ui = kotlinx.serialization.json.buildJsonObject {
            put("defaultTemplate", JsonPrimitive("white"))
            put("templates", kotlinx.serialization.json.JsonArray(listOf(JsonPrimitive("neon"), JsonPrimitive("white"))))
        }
        fun JsonObject.with(key: String, value: JsonElement?): JsonObject =
            JsonObject(if (value == null) this - key else this + (key to value))
        fun JsonObject.withSettings(value: JsonElement?): JsonObject =
            with("settings", (this["settings"] as JsonObject).with("template", value))

        val config = Wire.json.parseToJsonElement(text("v1", "config")).jsonObject
        for ((variant, json) in listOf("as is" to config, "without ui" to config.with("ui", null), "with ui" to config.with("ui", ui))) {
            // Read field by field from the JSON itself, so a renamed field cannot fall back to its default unseen.
            val expected = (json["ui"] as? JsonObject)?.let { o ->
                UiConfig(
                    defaultTemplate = (o["defaultTemplate"] as JsonPrimitive).content,
                    templates = (o["templates"] as kotlinx.serialization.json.JsonArray).map { (it as JsonPrimitive).content },
                )
            }
            assertEquals("config $variant", expected, Wire.json.decodeFromString(Config.serializer(), json.toString()).ui)
        }
        assertEquals(UiConfig("white", listOf("neon", "white")), Wire.json.decodeFromString(Config.serializer(), config.with("ui", ui).toString()).ui)
        assertEquals(null, Wire.json.decodeFromString(Config.serializer(), config.with("ui", null).toString()).ui)

        val settings = Wire.json.parseToJsonElement(text("v1", "settings")).jsonObject
        for (value in listOf(null, JsonPrimitive("default"), JsonPrimitive("white"))) {
            val json = settings.with("template", value)
            assertEquals("settings $value", json["template"], roundTrip(Settings.serializer(), json.toString()).jsonObject["template"])
        }
        val ownProfile = Wire.json.parseToJsonElement(text("v1", "own-profile")).jsonObject
        assertEquals("neon", Wire.json.decodeFromString(OwnProfile.serializer(), ownProfile.withSettings(JsonPrimitive("neon")).toString()).settings.template)
        assertEquals(null, Wire.json.decodeFromString(OwnProfile.serializer(), ownProfile.withSettings(null).toString()).settings.template)
        val me = Wire.json.parseToJsonElement(text("v1", "me")).jsonObject
        val meWith = me.with("profile", (me["profile"] as JsonObject).withSettings(JsonPrimitive("default")))
        assertEquals("default", Wire.json.decodeFromString(Me.serializer(), meWith.toString()).profile!!.settings.template)
    }

    /**
     * `revokedAt` on a moderation action, read field by field from the JSON
     * (unknown keys are ignored, so a field the model lacked would pass
     * unseen): the fixture as it is, and with a lifted action put in when
     * the fixture does not carry one yet.
     */
    @Test
    fun aLiftedActionReadsLifted() {
        val liftedId = "1287390234923455002"
        val json = Wire.json.parseToJsonElement(text("v1", "moderation")).jsonObject
        val history = json["history"] as kotlinx.serialization.json.JsonArray
        val lifted = kotlinx.serialization.json.buildJsonObject {
            put("id", JsonPrimitive(liftedId))
            put("kind", JsonPrimitive("warning"))
            put("reasonText", JsonPrimitive("Links are not allowed in messages."))
            put("startsAt", JsonPrimitive("2026-11-02T09:00:00.000Z"))
            put("revokedAt", JsonPrimitive("2026-11-02T15:30:00.000Z"))
        }
        val carried = history.any { it.jsonObject["id"]?.stringOrNull == liftedId }
        val withLifted = if (carried) json else JsonObject(json + ("history" to kotlinx.serialization.json.JsonArray(listOf(lifted) + history)))
        for ((variant, value) in listOf("as is" to json, "with a lifted one" to withLifted)) {
            val read = Wire.json.decodeFromString(ModerationHistory.serializer(), value.toString())
            val items = (value["active"] as kotlinx.serialization.json.JsonArray) + (value["history"] as kotlinx.serialization.json.JsonArray)
            val actions = read.active + read.history
            assertEquals(variant, items.size, actions.size)
            items.zip(actions).forEach { (item, action) ->
                val expected = item.jsonObject["revokedAt"]?.stringOrNull?.let(Instant::parse)
                assertEquals("$variant: ${action.id}", expected, action.revokedAt)
            }
        }
        val read = Wire.json.decodeFromString(ModerationHistory.serializer(), withLifted.toString())
        assertEquals(Instant.parse("2026-11-02T15:30:00Z"), read.history.single { it.id == liftedId }.revokedAt)
        assertNull("a standing action is not lifted", read.active.single().revokedAt)
        assertNull(read.history.single { it.id == "1287390234923455000" }.revokedAt)
    }

    /**
     * The unit distances are shown in: each account fixture names it, `mi`
     * reads as miles, and an answer without it (a server before it, a deleted
     * account) reads as kilometres.
     */
    @Test
    fun theDistanceUnitReadsAsTheServerMeantIt() {
        fun read(json: JsonObject): Me = Wire.json.decodeFromString(Me.serializer(), json.toString())
        for (name in listOf("me", "me-onboarding", "me-review")) {
            val sent = Wire.json.parseToJsonElement(text("v1", name)).jsonObject
            assertNotNull("$name names the unit", sent["distanceUnit"])
            assertEquals(name, sent["distanceUnit"]?.stringOrNull, read(sent).distanceUnit.wire)
            assertEquals(name, DistanceUnit.Mi, read(JsonObject(sent + ("distanceUnit" to JsonPrimitive("mi")))).distanceUnit)
            assertEquals(name, DistanceUnit.Km, read(JsonObject(sent - "distanceUnit")).distanceUnit)
        }
        assertEquals(DistanceUnit.Km, read(Wire.json.parseToJsonElement(text("v1", "me-deleted")).jsonObject).distanceUnit)
    }

    /**
     * A profile waiting for its review: `GET /v1/me` names the state, the
     * team's message and when it was decided; the resubmit's answer and the
     * `profile` event carry the same review, field by field from the JSON
     * (the event's own fixture carries one, as the server sends it after a
     * decision).
     */
    @Test
    fun theReviewReadsAsTheServerMeantIt() {
        val sent = Wire.json.parseToJsonElement(text("v1", "me-review")).jsonObject
        val review = sent["review"]!!.jsonObject
        val me = Wire.json.decodeFromString(Me.serializer(), sent.toString())
        assertEquals(AccountStatus.PendingReview, me.status)
        assertEquals(review["state"]?.stringOrNull, me.review?.state?.wire)
        assertEquals(ReviewState.NeedsChanges, me.review?.state)
        assertEquals(review["message"]?.stringOrNull, me.review?.message)
        assertEquals(review["decidedAt"]?.stringOrNull?.let(Instant::parse), me.review?.decidedAt)
        assertNull("an account in the app reads no review", Wire.json.decodeFromString(Me.serializer(), text("v1", "me")).review)

        val resubmitted = Wire.json.decodeFromString(ReviewResubmitted.serializer(), text("v1", "review-resubmit"))
        assertEquals(ReviewState.Waiting, resubmitted.review.state)
        assertNull(resubmitted.review.message)

        val event = Wire.json.parseToJsonElement(text("realtime", RealtimeTypes.PROFILE)).jsonObject
        val payload = event["d"]!!.jsonObject
        val sentReview = payload["review"]?.jsonObject
        assertNotNull("the profile event's fixture carries a review decision", sentReview)
        val read = Wire.json.decodeFromString(ProfileEvent.serializer(), payload.toString())
        assertEquals(sentReview!!["state"]?.stringOrNull, read.review?.state?.wire)
        assertEquals(sentReview["message"]?.stringOrNull, read.review?.message)
        assertEquals(sentReview["decidedAt"]?.stringOrNull?.let(Instant::parse), read.review?.decidedAt)
        val decoded = RealtimeEvents.decode(event) as RealtimeEvent.ProfileModerated
        assertEquals(ReviewState.NeedsChanges, decoded.profile.review?.state)
        assertEquals(review["message"]?.stringOrNull, decoded.profile.review?.message)
        // A photo decision alone carries no review.
        val photoOnly = Wire.json.decodeFromString(ProfileEvent.serializer(), JsonObject(payload - "review").toString())
        assertNull(photoOnly.review)
    }

    @Test
    fun problemsCarryTheirMembers() {
        val expected = mapOf(
            "problem-otp-invalid" to ProblemCodes.OTP_INVALID,
            "problem-suspended" to ProblemCodes.ACCOUNT_SUSPENDED,
            "problem-deleted" to ProblemCodes.ACCOUNT_DELETED,
            "problem-consent-required" to ProblemCodes.CONSENT_REQUIRED,
            "problem-upgrade-required" to ProblemCodes.UPGRADE_REQUIRED,
            "problem-maintenance" to ProblemCodes.MAINTENANCE,
            "problem-quota" to ProblemCodes.QUOTA_EXCEEDED,
            "problem-validation" to ProblemCodes.VALIDATION_FAILED,
            "problem-rate-limited" to ProblemCodes.RATE_LIMITED,
            "problem-country-not-supported" to ProblemCodes.COUNTRY_NOT_SUPPORTED,
            "problem-limit-reached" to ProblemCodes.LIMIT_REACHED,
            "problem-ticket-closed" to ProblemCodes.TICKET_CLOSED,
        )
        assertEquals(expected.keys.sorted(), names("v1").filter { it.startsWith("problem-") })
        for ((name, code) in expected) {
            val status = Wire.json.parseToJsonElement(text("v1", name)).jsonObject["status"]!!.intOrNull!!
            assertEquals(name, code, Problem.parse(status, text("v1", name)).code)
        }
        assertEquals(3, Problem.parse(400, text("v1", "problem-otp-invalid")).attemptsLeft)
        assertEquals(true, Problem.parse(403, text("v1", "problem-suspended")).appealable)
        assertEquals(12031, Problem.parse(426, text("v1", "problem-upgrade-required")).minVersionCode)
        assertEquals("Back in a few minutes.", Problem.parse(503, text("v1", "problem-maintenance")).message)
        assertEquals(listOf("terms"), Problem.parse(403, text("v1", "problem-consent-required")).kinds)
        assertEquals(42L, Problem.parse(429, text("v1", "problem-rate-limited")).retryAfterSeconds)
        assertEquals(3, Problem.parse(422, text("v1", "problem-limit-reached")).limit)
        assertEquals(409, Problem.parse(409, text("v1", "problem-ticket-closed")).status)
    }

    /**
     * Support requests, field by field from the JSON (unknown keys are
     * ignored, so a field the models lacked would pass unseen): the list's
     * unread mark and close time, the first page's request, the answer to a
     * message with the request after it, the team as `staff` and nothing
     * naming who; the configuration's topics are the app's own, in order.
     */
    @Test
    fun theSupportRequestsReadAsTheServerMeantThem() {
        fun Instant?.wire(): String? = this?.let(InstantSerializer::format)
        fun JsonObject.str(key: String): String? = this[key]?.stringOrNull
        fun ticket(sent: JsonObject, read: SupportTicket) {
            assertEquals(sent.str("id"), read.id)
            assertEquals(sent.str("category"), read.category)
            assertEquals(sent.str("subject"), read.subject)
            assertEquals(sent.str("status"), read.status.wire)
            assertEquals(sent.str("createdAt"), read.createdAt.wire())
            assertEquals(sent.str("updatedAt"), read.updatedAt.wire())
            assertEquals(sent.str("closedAt"), read.closedAt.wire())
            assertEquals(sent["unread"]!!.intOrNull, read.unread)
        }

        val page = Wire.json.parseToJsonElement(text("v1", "support-tickets-page")).jsonObject
        val tickets = Wire.json.decodeFromString(SupportTickets.serializer(), page.toString())
        val items = page["items"] as kotlinx.serialization.json.JsonArray
        assertEquals(items.size, tickets.items.size)
        items.zip(tickets.items).forEach { (sent, read) -> ticket(sent.jsonObject, read) }
        assertTrue("the fixture has an unread answer and a closed request", tickets.items.any { it.unread == 1 } && tickets.items.any { it.closedAt != null })
        assertEquals(page.str("nextCursor"), tickets.nextCursor)
        // A first page says whether any request, past it too, has an unseen answer (the dot).
        assertEquals(page["anyUnread"]!!.jsonPrimitive.booleanOrNull, tickets.anyUnread)
        assertEquals(true, tickets.anyUnread)

        val messages = Wire.json.parseToJsonElement(text("v1", "support-messages-page")).jsonObject
        val read = Wire.json.decodeFromString(SupportMessages.serializer(), messages.toString())
        ticket(messages["ticket"]!!.jsonObject, read.ticket!!)
        val sentItems = messages["items"] as kotlinx.serialization.json.JsonArray
        sentItems.zip(read.items).forEach { (sent, message) ->
            assertEquals(sent.jsonObject.str("author"), message.author.wire)
            assertEquals(sent.jsonObject.str("body"), message.body)
        }
        assertEquals(setOf(TicketAuthor.User, TicketAuthor.Staff), read.items.map { it.author }.toSet())
        for (item in sentItems) assertEquals("a message names no one", setOf("id", "author", "body", "at"), item.jsonObject.keys)

        val body = Wire.json.parseToJsonElement(text("v1", "support-message-body")).jsonObject
        val sent = Wire.json.decodeFromString(SupportMessageBody.serializer(), body.toString())
        ticket(body["ticket"]!!.jsonObject, sent.ticket!!)
        assertEquals(body["message"]!!.jsonObject.str("id"), sent.message.id)

        val config = Wire.json.decodeFromString(Config.serializer(), text("v1", "config"))
        assertEquals(app.core.feature.support.SUPPORT_CATEGORY_KEYS, config.catalog.supportCategories.map { it.key })
        assertTrue(config.catalog.supportCategories.all { it.label.isNotBlank() })

        // The realtime event says whether the team answered (the dot) or only changed the request.
        val event = Wire.json.parseToJsonElement(text("realtime", "support")).jsonObject["d"]!!.jsonObject
        val support = Wire.json.decodeFromString(SupportEvent.serializer(), event.toString())
        assertEquals(event.str("ticketId"), support.ticketId)
        assertEquals(event["reply"]!!.jsonPrimitive.booleanOrNull, support.reply)
        assertTrue(support.reply)
        val statusOnly = Wire.json.decodeFromString(SupportEvent.serializer(), """{"ticketId":"1","reply":false}""")
        assertFalse("a status change alone lights no dot", statusOnly.reply)
    }

    @Test
    fun everyRealtimePayloadDecodesWithoutFallingBack() {
        val files = names("realtime")
        assertEquals("realtime fixtures without a model", emptyList<String>(), files - realtimePayloads.keys)
        assertEquals("models without a realtime fixture", emptyList<String>(), (realtimePayloads.keys - files.toSet()).toList())
        assertEquals("envelope types this build names", files.toSet(), constants(RealtimeTypes))
        for ((type, serializer) in realtimePayloads) {
            val envelope = Wire.json.parseToJsonElement(text("realtime", type)).jsonObject
            assertEquals(type, envelope["t"]?.stringOrNull)
            assertEquals("$type: envelope version", 1, envelope["v"]?.intOrNull)
            val back = try {
                roundTrip(serializer, envelope["d"].toString())
            } catch (e: SerializationException) {
                fail("$type did not decode: ${e.message}")
                return
            }
            assertFalse("$type has a value this build does not know", strings(back).any { it == "unknown" })
            assertTrue("$type: the realtime decoder drops it", RealtimeEvents.decode(Wire.json.parseToJsonElement(text("realtime", type))) != null)
        }
    }

    @Test
    fun theStoreListsItsPlansWithTheirNamesBadgesRanksAndWhatTheyGive() {
        val sent = Wire.json.parseToJsonElement(text("v1", "store-products")).jsonObject
        val plans = sent["plans"] as kotlinx.serialization.json.JsonArray
        assertTrue("the fixture lists plans", plans.isNotEmpty())
        val read = Wire.json.decodeFromString(StoreProducts.serializer(), sent.toString())
        assertEquals(plans.map { it.jsonObject["key"]!!.stringOrNull }, read.plans.map { it.key })
        for ((i, plan) in plans.withIndex()) {
            val p = plan.jsonObject
            val r = read.plans[i]
            assertEquals(p["name"]!!.stringOrNull, r.name)
            assertEquals(p["description"]?.stringOrNull, r.description)
            assertEquals(p["badge"]?.stringOrNull, r.badge)
            assertEquals(p["rank"]!!.jsonPrimitive.content.toInt(), r.rank)
            // Every switch and quota the server sends is read, none falls back to its default.
            val back = kotlinx.serialization.json.Json { encodeDefaults = true }.encodeToJsonElement(StorePlan.serializer(), r).jsonObject
            assertEquals(p["features"], back["features"])
            assertEquals(p["quotas"], back["quotas"])
        }
        // Each subscription names one of the listed plans, by key.
        assertTrue(read.subscriptions.all { s -> read.plans.any { it.key == s.plan } })
    }

    /**
     * The plan's chat media switches as the server writes them: `chatMedia`
     * in the entitlements and their realtime event (always sent), and
     * `chat_photos`, `chat_voice` and `chat_gifs` in every store plan's
     * features, each read as sent.
     */
    @Test
    fun theChatMediaSwitchesAreReadAsTheServerWritesThem() {
        for ((dir, name, path) in listOf(
            Triple("v1", "entitlements", emptyList()),
            Triple("realtime", RealtimeTypes.ENTITLEMENT, listOf("d")),
            Triple("v1", "purchase-result", listOf("entitlements")),
            Triple("v1", "restore-result", listOf("entitlements")),
        )) {
            var sent: JsonObject = Wire.json.parseToJsonElement(text(dir, name)).jsonObject
            path.forEach { sent = sent[it]!!.jsonObject }
            val media = sent["chatMedia"]?.jsonObject
            if (path.firstOrNull() != "entitlements") assertNotNull("$dir/$name carries chatMedia", media)
            media ?: continue
            val read = Wire.json.decodeFromJsonElement(Entitlements.serializer(), sent).chatMedia
            assertEquals("$dir/$name photos", media["photos"]!!.jsonPrimitive.booleanOrNull, read.photos)
            assertEquals("$dir/$name voice", media["voice"]!!.jsonPrimitive.booleanOrNull, read.voice)
            assertEquals("$dir/$name gifs", media["gifs"]!!.jsonPrimitive.booleanOrNull, read.gifs)
        }
        val plans = Wire.json.parseToJsonElement(text("v1", "store-products")).jsonObject["plans"] as kotlinx.serialization.json.JsonArray
        val read = Wire.json.decodeFromString(StoreProducts.serializer(), text("v1", "store-products")).plans
        for ((i, plan) in plans.withIndex()) {
            val features = plan.jsonObject["features"]!!.jsonObject
            val flags = read[i].features
            for ((key, value) in listOf("chat_photos" to flags.chatPhotos, "chat_voice" to flags.chatVoice, "chat_gifs" to flags.chatGifs)) {
                assertNotNull("${read[i].key} lists $key", features[key])
                assertEquals("${read[i].key} $key", features[key]!!.jsonPrimitive.booleanOrNull, value)
            }
        }
    }

    @Test
    fun theEntitlementEventKeepsTheStoreWhoseViewItIs() {
        val fixture = Wire.json.parseToJsonElement(text("realtime", RealtimeTypes.ENTITLEMENT)).jsonObject
        val sent = fixture["d"]!!.jsonObject
        val store = StoreName.fromWire(sent["store"]?.stringOrNull ?: "")
        assertTrue("the fixture names a store this build knows", store != StoreName.Unknown)
        val event = RealtimeEvents.decode(fixture) as RealtimeEvent.EntitlementsChanged
        assertEquals("the store member is read, not dropped", store, event.store)
        assertEquals("the entitlements beside it", sent["plan"]?.stringOrNull, event.entitlements.plan)
        // Written back, the payload carries it again: nothing of it is lost on the way.
        val back = roundTrip(EntitlementEvent.serializer(), sent.toString()).jsonObject
        assertEquals(sent["store"], back["store"])
    }

    @Test
    fun theEntitlementsNameThePlansProductAndTheRestoreWhatIsNew() {
        // Each fixture that carries them: the members are read, not dropped.
        for ((dir, name, path) in listOf(
            Triple("v1", "entitlements", emptyList()),
            Triple("v1", "purchase-result", listOf("entitlements")),
            Triple("v1", "restore-result", listOf("entitlements")),
            Triple("realtime", RealtimeTypes.ENTITLEMENT, listOf("d")),
        )) {
            var sent: JsonObject = Wire.json.parseToJsonElement(text(dir, name)).jsonObject
            path.forEach { sent = sent[it]!!.jsonObject }
            val productId = sent["productId"]?.stringOrNull
            assertTrue("$dir/$name names the plan's product", productId != null)
            val read = Wire.json.decodeFromJsonElement(Entitlements.serializer(), sent)
            assertEquals("$dir/$name productId", productId, read.productId)
            assertEquals("$dir/$name basePlanId", sent["basePlanId"]?.stringOrNull, read.basePlanId)
        }
        val restore = Wire.json.parseToJsonElement(text("v1", "restore-result")).jsonObject
        val sentFresh = restore["results"]!!.let { it as kotlinx.serialization.json.JsonArray }.map { (it.jsonObject["fresh"] as JsonPrimitive).content.toBooleanStrict() }
        val read = Wire.json.decodeFromString(app.core.model.RestoreResult.serializer(), restore.toString())
        assertEquals("fresh, per token", sentFresh, read.results.map { it.fresh })
        assertTrue("the fixture has both answers", true in sentFresh && false in sentFresh)
    }

    @Test
    fun everyPushParsesToAKnownType() {
        val files = names("push")
        assertEquals("push types this build names", files.toSet(), constants(PushTypes))
        val stringMap = MapSerializer(String.serializer(), String.serializer())
        for (type in files) {
            // FCM data is a string map: every value must be a string.
            val data = try {
                Wire.json.decodeFromString(stringMap, text("push", type))
            } catch (e: SerializationException) {
                fail("$type is not a string map: ${e.message}")
                return
            }
            assertEquals(type, data["type"])
            val push = PushData.parse(data)
            assertTrue("$type did not parse: $push", push != null && push !is PushData.Unknown)
            assertEquals(type, push!!.type)
        }
    }

    /**
     * The problem codes the server can send (`server/packages/shared/src/problem.ts`,
     * its catalogue) and this build's [ProblemCodes]: the same set, so no
     * refusal is read by its HTTP status alone and no branch waits for a
     * code that never comes.
     */
    @Test
    fun theProblemCodesAreTheServersCatalogue() {
        val source = File(root, "../src/problem.ts").readText()
        val block = source.substringAfter("const catalogue = {").substringBefore("} as const")
        val server = Regex("^\\s+([a-z_]+): \\[(\\d{3}),", RegexOption.MULTILINE).findAll(block).map { it.groupValues[1] }.toSet()
        assertTrue("the catalogue was read", server.size > 40)
        val ours = constants(ProblemCodes)
        assertEquals("codes the server sends that this build does not name", emptySet<String>(), server - ours)
        assertEquals("codes this build names that the server never sends", emptySet<String>(), ours - server)
    }

    /**
     * Growth: the flags of `GET /v1/me` read as on or off (a missing one is
     * off; no feature of the app reads one yet); the marketing consent as
     * the consent route answers it (withdrawn reads as off); the offer push
     * opens its campaign's in-app destination and carries the id the open is
     * reported under and its open proof, and the report the app builds for
     * that push is the server's request fixture.
     */
    @Test
    fun theGrowthShapesAreReadAsTheServerWritesThem() {
        val me = Wire.json.decodeFromString(Me.serializer(), text("v1", "me"))
        assertTrue(me.flags.isNotEmpty())
        for ((key, on) in me.flags) assertEquals(key, on, me.flag(key))
        assertFalse("a flag the server did not send is off", me.flag("no.such_flag"))
        assertFalse("offers are off unless turned on", me.notifications!!.offers)

        val consents = Wire.json.decodeFromString(ConsentList.serializer(), text("v1", "consents")).consents
        val marketing = consents.single { it.kind == ConsentKind.MarketingPush }
        assertEquals(1, marketing.version)
        assertNotNull("withdrawn: the switch reads off", marketing.withdrawnAt)

        val data = Wire.json.decodeFromString(MapSerializer(String.serializer(), String.serializer()), text("push", "offer"))
        val target = app.core.push.OpenTargets.of(PushData.parse(data)!!) as app.core.push.OpenTarget.Offer
        assertEquals(data["campaignId"], target.campaignId)
        assertTrue("a destination of the closed set", app.core.push.CampaignLink.of(target.deeplink) != app.core.push.CampaignDestination.Discover)
        assertNotNull("the fixture carries an open proof", data["openSig"])
        assertEquals(data["openSig"], target.openSig)
        val report = Wire.json.encodeToJsonElement(CampaignOpenedBody.serializer(), CampaignOpenedBody(target.openSig!!))
        assertEquals(Wire.json.parseToJsonElement(text("requests", "campaign-opened")), report)
    }

    /**
     * The reports this account filed: every state the server writes reads as
     * a known one, an open report carries no decision time and a decided one
     * does, and nobody is named. The decided report's push opens the list
     * and keeps its outcome through a tap's extras.
     */
    @Test
    fun theReportsAndTheirOutcomeAreReadAsTheServerWritesThem() {
        val json = Wire.json.parseToJsonElement(text("v1", "my-reports")).jsonObject
        val list = Wire.json.decodeFromString(MyReports.serializer(), json.toString())
        assertEquals(setOf(ReportState.Open, ReportState.Actioned, ReportState.Reviewed), list.items.map { it.state }.toSet())
        for (report in list.items) {
            assertTrue(report.context != ReportContext.Unknown && report.reason != ReportReason.Unknown)
            assertEquals(report.id, report.state == ReportState.Open, report.decidedAt == null)
        }
        assertEquals("newest first", list.items.sortedByDescending { it.filedAt }, list.items)
        val keys = (json["items"] as kotlinx.serialization.json.JsonArray).flatMap { it.jsonObject.keys }.toSet()
        assertEquals(setOf("id", "filedAt", "context", "reason", "state", "decidedAt"), keys)

        val data = Wire.json.decodeFromString(MapSerializer(String.serializer(), String.serializer()), text("push", "report_outcome"))
        val push = PushData.parse(data) as PushData.ReportOutcome
        assertEquals(data["reportId"], push.reportId)
        assertEquals(data["outcome"], push.outcome.wire)
        assertEquals(app.core.push.OpenTarget.MyReports, app.core.push.OpenTargets.of(push))
        assertEquals(push, PushData.parse(app.core.push.OpenTargets.extras(push)))
        assertEquals("report:${push.reportId}", app.core.push.NotificationTags.of(push))
    }

    /** Flags the server may add later never fail the read of the account: a value that is not a boolean drops its key. */
    @Test
    fun flagsAreReadLeniently() {
        val me = Wire.json.decodeFromString(
            Me.serializer(),
            """{"id":"bnegar2kq7xm4","flags":{"a.on":true,"b.off":false,"c.text":"true","d.num":1,"e.null":null,"f.obj":{}}}""",
        )
        assertEquals(mapOf("a.on" to true, "b.off" to false), me.flags)
        assertEquals(emptyMap<String, Boolean>(), Wire.json.decodeFromString(Me.serializer(), """{"id":"bnegar2kq7xm4","flags":[]}""").flags)
        assertEquals(emptyMap<String, Boolean>(), Wire.json.decodeFromString(Me.serializer(), """{"id":"bnegar2kq7xm4","flags":null}""").flags)
        assertEquals(emptyMap<String, Boolean>(), Wire.json.decodeFromString(Me.serializer(), """{"id":"bnegar2kq7xm4"}""").flags)
    }

    /**
     * `caution` on a message, read field by field from the JSON (unknown keys
     * are ignored, so a field the model lacked would pass unseen).
     */
    @Test
    fun aMessagesCautionIsReadFromTheServersPage() {
        val json = Wire.json.parseToJsonElement(text("v1", "messages-page")).jsonObject
        val expected = (json["items"] as kotlinx.serialization.json.JsonArray).map { (it.jsonObject["caution"] as? JsonPrimitive)?.content }
        assertTrue("the fixture carries a caution", expected.any { it != null })
        val read = Wire.json.decodeFromString(MessagesPage.serializer(), json.toString()).items.map { it.caution?.wire }
        assertEquals(expected, read)
    }

    /**
     * Instagram and Spotify, read field by field from the JSON (the opened
     * profile, the own profile and the configuration), and each kept value
     * makes the address the app opens.
     */
    @Test
    fun theLinksAndTheirSwitchesAreReadFromTheServersFixtures() {
        fun links(o: JsonObject?) = o?.let { ProfileLinks((it["instagram"] as? JsonPrimitive)?.content, (it["spotify"] as? JsonPrimitive)?.content) }
        val opened = Wire.json.parseToJsonElement(text("v1", "profile-card-links")).jsonObject
        val card = Wire.json.decodeFromString(ProfileCard.serializer(), opened.toString())
        assertEquals(links(opened["links"] as? JsonObject), card.links)
        assertNotNull("the opened profile's Instagram is one the app opens", card.links?.instagramUrl)
        assertNotNull("the opened profile's Spotify is one the app opens", card.links?.spotifyUrl)
        val own = Wire.json.parseToJsonElement(text("v1", "own-profile")).jsonObject
        val mine = Wire.json.decodeFromString(OwnProfile.serializer(), own.toString()).links
        assertEquals(links(own["links"] as? JsonObject), mine)
        assertFalse(mine?.isEmpty ?: true)
        val config = Wire.json.parseToJsonElement(text("v1", "config")).jsonObject
        val switches = config["profileLinks"] as JsonObject
        assertEquals(
            ProfileLinksConfig((switches["instagram"] as JsonPrimitive).content.toBoolean(), (switches["spotify"] as JsonPrimitive).content.toBoolean()),
            Wire.json.decodeFromString(Config.serializer(), config.toString()).profileLinks,
        )
        // The deck's card carries none.
        assertNull(Wire.json.decodeFromString(ProfileCard.serializer(), text("v1", "profile-card")).links)
    }
}
