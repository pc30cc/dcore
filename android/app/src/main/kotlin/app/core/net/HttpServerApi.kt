package app.core.net

import app.core.model.PeerPresence
import app.core.model.RequestTextCreate
import app.core.model.SignedInDevices
import app.core.common.Clock
import app.core.model.AccountLocation
import app.core.model.AnnouncementEventBody
import app.core.model.AppEvent
import app.core.model.Appeal
import app.core.model.AppealBody
import app.core.model.AppealRequest
import app.core.model.AuthResult
import app.core.model.AuthUser
import app.core.model.BasicsRequest
import app.core.model.BazaarPurchaseRequest
import app.core.model.BlockList
import app.core.model.BlockRequest
import app.core.model.BoostKind
import app.core.model.BoostRequest
import app.core.model.BoostStarted
import app.core.model.Call
import app.core.model.CallAcceptance
import app.core.model.CallBody
import app.core.model.CallKind
import app.core.model.CallToken
import app.core.model.CampaignOpenedBody
import app.core.model.ChatMediaLink
import app.core.model.ChatMediaTicket
import app.core.model.ChatMediaUploadRequest
import app.core.model.City
import app.core.model.CityList
import app.core.model.Config
import app.core.model.ConsentKind
import app.core.model.ConsentList
import app.core.model.ConsentRecord
import app.core.model.ConsentUpdate
import app.core.model.ConsentVersions
import app.core.model.Conversation
import app.core.model.ConversationBody
import app.core.model.ConversationPatch
import app.core.model.ConversationsPage
import app.core.model.CrashReport
import app.core.model.DeckPage
import app.core.model.DeletionPreflight
import app.core.model.DeletionRequest
import app.core.model.DeletionScheduled
import app.core.model.DeviceInfo
import app.core.model.DeviceUpdate
import app.core.model.DiscoveryPreferences
import app.core.model.Entitlements
import app.core.model.EventsRequest
import app.core.model.ExplorePage
import app.core.model.ExploreTabs
import app.core.model.ExportStarted
import app.core.model.ExportStatus
import app.core.model.Gender
import app.core.model.HelpDocument
import app.core.model.HiddenContact
import app.core.model.HiddenContacts
import app.core.model.HideContactRequest
import app.core.model.GifPage
import app.core.model.GoogleLinkRequest
import app.core.model.GoogleNonce
import app.core.model.SignInMethods
import app.core.model.GoogleSignInRequest
import app.core.model.Id
import app.core.model.LikesPage
import app.core.model.LocationResult
import app.core.model.LocationUpdate
import app.core.model.LogoutRequest
import app.core.model.Me
import app.core.model.MessageRequestCreate
import app.core.model.MessageRequestsPage
import app.core.model.MessagesPage
import app.core.model.ModerationHistory
import app.core.model.MyPlans
import app.core.model.MyReports
import app.core.model.NewPlanBody
import app.core.model.NewsPage
import app.core.model.NewsToken
import app.core.model.NotificationPrefs
import app.core.model.NotificationPrefsPatch
import app.core.model.OtpChallenge
import app.core.model.OtpStartRequest
import app.core.model.Opener
import app.core.model.OpenerAnswer
import app.core.model.OpenerRequest
import app.core.model.OwnOpener
import app.core.model.OwnOpenerAnswer
import app.core.model.OtpVerifyRequest
import app.core.model.OwnProfile
import app.core.model.PhoneStartRequest
import app.core.model.PhoneVerifyRequest
import app.core.model.PhotoCompleted
import app.core.model.PhotoMime
import app.core.model.PhotoOrderRequest
import app.core.model.PhotoProcessing
import app.core.model.PhotoUploadRequest
import app.core.model.PhotoUploadTicket
import app.core.model.PlaceCallRequest
import app.core.model.PlanAnswer
import app.core.model.PlanDecisionBody
import app.core.model.PlanRequestBody
import app.core.model.PlanRequestResult
import app.core.model.PlanRequests
import app.core.model.PlayPurchaseRequest
import app.core.model.PreferencesPatch
import app.core.model.ProfileCard
import app.core.model.ProfilePatch
import app.core.model.ProfileReview
import app.core.model.PublicDeletionChallenge
import app.core.model.PublicDeletionConfirm
import app.core.model.PublicDeletionGoogle
import app.core.model.PublicDeletionStart
import app.core.model.PublicUid
import app.core.model.PurchaseResult
import app.core.model.RealtimeToken
import app.core.model.ReceiptsRequest
import app.core.model.ReferralClaimBody
import app.core.model.ReferralInfo
import app.core.model.ReportReceipt
import app.core.model.ReportRequest
import app.core.model.RequestBox
import app.core.model.RestorePurchase
import app.core.model.RestoreRequest
import app.core.model.RestoreResult
import app.core.model.RestoredAccount
import app.core.model.ReviewResubmitted
import app.core.model.SendMessageRequest
import app.core.model.SentMessage
import app.core.model.SentMessageBody
import app.core.model.SentRequest
import app.core.model.SentRequestBody
import app.core.model.Settings
import app.core.model.SettingsPatch
import app.core.model.SocialMap
import app.core.model.SocialPeoplePage
import app.core.model.SocialPlan
import app.core.model.SocialPlansPage
import app.core.model.SocialProfile
import app.core.model.SocialProfileBody
import app.core.model.SocialWaveBody
import app.core.model.SocialWaveResult
import app.core.model.StoreProducts
import app.core.model.SupportMessageBody
import app.core.model.SupportMessageCreate
import app.core.model.SupportMessages
import app.core.model.SupportTicket
import app.core.model.SupportTicketBody
import app.core.model.SupportTicketCreate
import app.core.model.SupportTickets
import app.core.model.Swipe
import app.core.model.SwipesRequest
import app.core.model.SwipesResult
import app.core.model.TravelUpdate
import app.core.model.UploadTarget
import app.core.model.Verification
import app.core.model.VerificationLink
import app.core.model.VerificationTicket
import app.core.model.VerificationUpload
import app.core.model.QuickPassesPage
import app.core.model.ViewsPage
import app.core.model.VoicePromptTicket
import app.core.model.VoicePromptUpload
import app.core.model.OwnVideo
import app.core.model.ProfileVideoCompleted
import app.core.model.ProfileVideoTicket
import app.core.model.ProfileVideoUpload
import app.core.storage.SessionStore
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.withContext

/**
 * [ServerApi] on the real server, through the [ApiClient] funnel.
 *
 * Each route says what retrying it would mean ([Idempotency]) and whether it
 * needs the session. The route labels (`me.profile`, `calls.accept`) are what
 * logs and tests see: they never contain an id.
 */
class HttpServerApi(
    private val client: ApiClient,
    private val session: SessionStore,
    private val device: DeviceIdentity,
    /** The store this build is for (`bazaar`, `play`): config is per store. */
    private val store: String,
    private val clock: Clock = Clock.System,
    /** Hears the account's settings in every answer that carries them. */
    private val settingsTap: SettingsTap = SettingsTap.None,
) : ServerApi {

    override val events: Flow<ApiEvent> get() = client.events

    override suspend fun hasSession(): Boolean = session.hasSession()

    override suspend fun sessionUser(): AuthUser? =
        session.account()?.let { AuthUser(it.id, it.status, it.onboardingStep) }

    override suspend fun discardSession() {
        session.clear()
        client.forgetAccount()
    }

    /** A cache key for an answer that belongs to the signed-in account; null (no caching) without one. */
    private suspend fun personal(name: String): String? = session.accountId()?.let { "u:$it:$name" }

    // MARK: - Config

    private fun configKey(locale: String) = "${ResponseCache.PUBLIC}config:$store:$locale"

    override suspend fun config(locale: String): Fetched<Config> =
        client.revalidate(
            route = "config",
            path = "v1/config",
            response = Config.serializer(),
            cacheKey = configKey(locale),
            query = listOf("store" to store, "locale" to locale),
            // Cached at the edge for everyone: it must not carry a session.
            authenticated = false,
        )

    override suspend fun cachedConfig(locale: String): Config? = client.cached(configKey(locale), Config.serializer())

    private fun helpKey(locale: String) = "${ResponseCache.PUBLIC}help:$store:$locale"

    override suspend fun help(locale: String): Fetched<HelpDocument> =
        client.revalidate(
            route = "help",
            path = "v1/help",
            response = HelpDocument.serializer(),
            cacheKey = helpKey(locale),
            query = listOf("store" to store, "locale" to locale),
            authenticated = false,
        )

    override suspend fun cachedHelp(locale: String): HelpDocument? = client.cached(helpKey(locale), HelpDocument.serializer())

    // MARK: - Auth

    override suspend fun startOtp(request: OtpStartRequest): OtpChallenge =
        client.send(
            "auth.otp.start", HttpMethod.Post, "v1/auth/otp/start",
            request, OtpStartRequest.serializer(), OtpChallenge.serializer(),
            Idempotency.NONE, authenticated = false,
        ).value

    override suspend fun verifyOtp(challengeId: String, code: String, device: DeviceInfo): AuthResult {
        val body = OtpVerifyRequest(challengeId, code, this.device.installId(), this.device.deviceKey(), device)
        val answer = client.send(
            "auth.otp.verify", HttpMethod.Post, "v1/auth/otp/verify",
            body, OtpVerifyRequest.serializer(), AuthResult.serializer(),
            Idempotency.NONE, authenticated = false,
        )
        return signedIn(answer)
    }

    override suspend fun googleNonce(): GoogleNonce =
        client.post("auth.google.nonce", "v1/auth/google/nonce", GoogleNonce.serializer(), Idempotency.NONE, authenticated = false).value

    override suspend fun signInWithGoogle(idToken: String, nonceId: String, device: DeviceInfo): AuthResult {
        val body = GoogleSignInRequest(idToken, nonceId, this.device.installId(), this.device.deviceKey(), device)
        val answer = client.send(
            "auth.google", HttpMethod.Post, "v1/auth/google",
            body, GoogleSignInRequest.serializer(), AuthResult.serializer(),
            Idempotency.NONE, authenticated = false,
        )
        return signedIn(answer)
    }

    /** Keeps a fresh sign-in and drops anything stored for whoever was signed in before. */
    private suspend fun signedIn(answer: Answer<AuthResult>): AuthResult {
        client.forgetAccount()
        session.signIn(answer.value, receivedAtMillis = clock.nowMillis(), serverDateMillis = answer.serverDateMillis)
        return answer.value
    }

    override suspend fun logout(allSessions: Boolean) {
        try {
            client.sendNoContent(
                "auth.logout", HttpMethod.Post, "v1/auth/logout",
                LogoutRequest(allSessions), LogoutRequest.serializer(), Idempotency.IDEMPOTENT,
            )
        } catch (e: ApiError.Unauthorized) {
            // Already over on the server: nothing left to end there.
        }
        discardSession()
    }

    override suspend fun startPhoneChange(request: PhoneStartRequest): OtpChallenge =
        client.send(
            "me.phone.start", HttpMethod.Post, "v1/me/phone/start",
            request, PhoneStartRequest.serializer(), OtpChallenge.serializer(), Idempotency.NONE,
        ).value

    override suspend fun verifyPhoneChange(challengeId: String, code: String) =
        client.sendNoContent(
            "me.phone.verify", HttpMethod.Post, "v1/me/phone/verify",
            PhoneVerifyRequest(challengeId, code), PhoneVerifyRequest.serializer(), Idempotency.NONE,
        )

    override suspend fun signInMethods(): SignInMethods =
        client.get("me.sign_in", "v1/me/sign-in", SignInMethods.serializer()).value

    override suspend fun signedInDevices(): SignedInDevices =
        client.get("me.sessions", "v1/me/sessions", SignedInDevices.serializer()).value

    override suspend fun signOutDevice(id: Id) =
        client.sendNoContent("me.sessions.end", HttpMethod.Delete, "v1/me/sessions/$id", null, null, Idempotency.IDEMPOTENT)

    override suspend fun linkGoogle(idToken: String, nonceId: String) =
        client.sendNoContent(
            "me.google.link", HttpMethod.Post, "v1/me/google",
            GoogleLinkRequest(idToken, nonceId), GoogleLinkRequest.serializer(), Idempotency.NONE,
        )

    override suspend fun unlinkGoogle() =
        client.sendNoContent("me.google.unlink", HttpMethod.Delete, "v1/me/google", null, null, Idempotency.IDEMPOTENT)

    // MARK: - Me, profile, photos, location

    override suspend fun me(): Fetched<Me> {
        val begun = settingsTap.begin()
        val fetched = client.revalidate("me", "v1/me", Me.serializer(), cacheKey = personal("me"))
        if (fetched.changed) {
            val me = fetched.value
            session.updateAccount(AuthUser(me.id, me.status, me.onboardingStep))
        }
        fetched.value.profile?.let { settingsTap.received(begun, it.settings) }
        settingsTap.distanceUnit(fetched.value.distanceUnit)
        return fetched
    }

    // The stored reply is the whole account: decoded off the caller's (often the main) thread.
    override suspend fun cachedMe(): Me? = withContext(Dispatchers.Default) { personal("me")?.let { client.cached(it, Me.serializer()) } }

    override suspend fun setBasics(birthDate: LocalDate, gender: Gender, consents: ConsentVersions): OwnProfile {
        val begun = settingsTap.begin()
        return client.send(
            "me.basics", HttpMethod.Put, "v1/me/basics",
            BasicsRequest(birthDate, gender, consents), BasicsRequest.serializer(), OwnProfile.serializer(), Idempotency.IDEMPOTENT,
        ).value.also { settingsTap.received(begun, it.settings) }
    }

    override suspend fun consents(): List<ConsentRecord> =
        client.get("me.consents", "v1/me/consents", ConsentList.serializer()).value.consents

    override suspend fun setConsent(kind: ConsentKind, version: Int, accepted: Boolean): List<ConsentRecord> =
        client.send(
            "me.consents.set", HttpMethod.Put, "v1/me/consents/${seg(kind.wire)}",
            ConsentUpdate(version, accepted), ConsentUpdate.serializer(), ConsentList.serializer(), Idempotency.IDEMPOTENT,
        ).value.consents

    override suspend fun updateProfile(patch: ProfilePatch): OwnProfile {
        val begun = settingsTap.begin()
        return client.send(
            "me.profile", HttpMethod.Patch, "v1/me/profile",
            patch, ProfilePatch.serializer(), OwnProfile.serializer(), Idempotency.IDEMPOTENT,
        ).value.also { settingsTap.received(begun, it.settings) }
    }

    override suspend fun startVoicePrompt(request: VoicePromptUpload): VoicePromptTicket =
        client.send(
            "me.prompts.voice", HttpMethod.Post, "v1/me/prompts/voice",
            request, VoicePromptUpload.serializer(), VoicePromptTicket.serializer(),
            // A second ticket costs nothing: the one not used is deleted by the server.
            Idempotency.NONE,
        ).value

    override suspend fun updatePreferences(patch: PreferencesPatch): DiscoveryPreferences =
        client.send(
            "me.preferences", HttpMethod.Patch, "v1/me/preferences",
            patch, PreferencesPatch.serializer(), DiscoveryPreferences.serializer(), Idempotency.IDEMPOTENT,
        ).value

    override suspend fun updateSettings(patch: SettingsPatch): Settings {
        val begun = settingsTap.begin()
        return client.send(
            "me.settings", HttpMethod.Patch, "v1/me/settings",
            patch, SettingsPatch.serializer(), Settings.serializer(), Idempotency.IDEMPOTENT,
        ).value.also { settingsTap.received(begun, it) }
    }

    override suspend fun updateNotifications(patch: NotificationPrefsPatch): NotificationPrefs =
        client.send(
            "me.notifications", HttpMethod.Patch, "v1/me/notifications",
            patch, NotificationPrefsPatch.serializer(), NotificationPrefs.serializer(), Idempotency.IDEMPOTENT,
        ).value

    override suspend fun updateLocation(update: LocationUpdate): LocationResult =
        client.send(
            "me.location", HttpMethod.Put, "v1/me/location",
            update, LocationUpdate.serializer(), LocationResult.serializer(), Idempotency.IDEMPOTENT,
        ).value

    override suspend fun startTravel(update: TravelUpdate): AccountLocation =
        client.send(
            "me.travel", HttpMethod.Put, "v1/me/travel",
            update, TravelUpdate.serializer(), AccountLocation.serializer(), Idempotency.IDEMPOTENT,
        ).value

    override suspend fun endTravel(): AccountLocation =
        client.delete("me.travel.end", "v1/me/travel", AccountLocation.serializer(), Idempotency.IDEMPOTENT).value

    override suspend fun cities(query: String, country: String?): List<City> =
        client.get("cities", "v1/cities", CityList.serializer(), listOf("q" to query, "country" to country)).value.items

    override suspend fun startPhotoUpload(position: Int, mime: PhotoMime, bytes: Long): PhotoUploadTicket =
        client.send(
            "me.photos.start", HttpMethod.Post, "v1/me/photos",
            PhotoUploadRequest(position, mime, bytes), PhotoUploadRequest.serializer(), PhotoUploadTicket.serializer(),
            Idempotency.NONE,
        ).value

    override suspend fun completePhotoUpload(photoId: Id): PhotoProcessing =
        client.post(
            "me.photos.complete", "v1/me/photos/${seg(photoId)}/complete", PhotoCompleted.serializer(),
            // The photo id is the key: completing twice finds the same upload.
            Idempotency.KEYED,
        ).value.photo

    override suspend fun reorderPhotos(photoIds: List<Id>): OwnProfile =
        client.send(
            "me.photos.order", HttpMethod.Put, "v1/me/photos/order",
            PhotoOrderRequest(photoIds), PhotoOrderRequest.serializer(), OwnProfile.serializer(), Idempotency.IDEMPOTENT,
        ).value

    override suspend fun deletePhoto(photoId: Id) =
        client.sendNoContent<Unit>(
            "me.photos.delete", HttpMethod.Delete, "v1/me/photos/${seg(photoId)}", null, null, Idempotency.IDEMPOTENT,
        )

    override suspend fun startProfileVideo(request: ProfileVideoUpload): ProfileVideoTicket =
        client.send(
            "me.video.start", HttpMethod.Post, "v1/me/video",
            request, ProfileVideoUpload.serializer(), ProfileVideoTicket.serializer(),
            // A ticket not used is swept by the server.
            Idempotency.NONE,
        ).value

    override suspend fun completeProfileVideo(videoId: Id): OwnVideo =
        client.post(
            "me.video.complete", "v1/me/video/${seg(videoId)}/complete", ProfileVideoCompleted.serializer(),
            // Completing the same id again answers the video as it is.
            Idempotency.KEYED,
        ).value.video

    override suspend fun deleteProfileVideo() =
        client.sendNoContent<Unit>(
            "me.video.delete", HttpMethod.Delete, "v1/me/video", null, null, Idempotency.IDEMPOTENT,
        )

    override suspend fun profile(id: PublicUid): ProfileCard =
        client.get("profiles.get", "v1/profiles/${seg(id)}", ProfileCard.serializer()).value

    // MARK: - The face check

    override suspend fun verification(): Verification =
        client.get("me.verification", "v1/me/verification", Verification.serializer()).value

    override suspend fun startVerification(): VerificationTicket =
        client.post("me.verification.start", "v1/me/verification", VerificationTicket.serializer(), Idempotency.NONE).value

    override suspend fun verificationUpload(checkId: Id, bytes: Long): UploadTarget =
        client.send(
            "me.verification.upload", HttpMethod.Post, "v1/me/verification/${seg(checkId)}/upload",
            VerificationUpload(bytes), VerificationUpload.serializer(), VerificationLink.serializer(),
            // Another link for the same check costs nothing.
            Idempotency.KEYED,
        ).value.upload

    override suspend fun submitVerification(checkId: Id): Verification =
        client.post(
            "me.verification.submit", "v1/me/verification/${seg(checkId)}/submit", Verification.serializer(),
            // A check that was sent answers where it stands.
            Idempotency.KEYED,
        ).value

    // MARK: - Hidden from people I know

    override suspend fun hiddenContacts(): List<HiddenContact> =
        client.get("me.hidden", "v1/me/hidden-contacts", HiddenContacts.serializer()).value.items

    override suspend fun hideContact(phone: String): HiddenContact =
        client.send(
            "me.hidden.add", HttpMethod.Post, "v1/me/hidden-contacts",
            HideContactRequest(phone), HideContactRequest.serializer(), HiddenContact.serializer(),
            // The number is the key: the second answers with the first's row.
            Idempotency.KEYED,
        ).value

    override suspend fun unhideContact(id: Id) =
        client.sendNoContent<Unit>(
            "me.hidden.remove", HttpMethod.Delete, "v1/me/hidden-contacts/${seg(id)}", null, null, Idempotency.IDEMPOTENT,
        )

    override suspend fun unhideAllContacts() =
        client.sendNoContent<Unit>(
            "me.hidden.clear", HttpMethod.Delete, "v1/me/hidden-contacts", null, null, Idempotency.IDEMPOTENT,
        )

    // MARK: - The opening question

    override suspend fun ownOpener(): OwnOpener? =
        client.get("me.opener", "v1/me/opener", OwnOpenerAnswer.serializer()).value.opener

    override suspend fun setOpener(text: String): OwnOpener? =
        client.send(
            "me.opener.set", HttpMethod.Put, "v1/me/opener",
            OpenerRequest(text), OpenerRequest.serializer(), OwnOpenerAnswer.serializer(), Idempotency.IDEMPOTENT,
        ).value.opener

    override suspend fun deleteOpener() =
        client.sendNoContent<Unit>(
            "me.opener.delete", HttpMethod.Delete, "v1/me/opener", null, null, Idempotency.IDEMPOTENT,
        )

    override suspend fun openerOf(id: PublicUid): Opener? =
        client.get("profiles.opener", "v1/profiles/${seg(id)}/opener", OpenerAnswer.serializer()).value.opener

    // MARK: - Devices

    override suspend fun updateDevice(update: DeviceUpdate) =
        client.sendNoContent(
            "devices.current", HttpMethod.Put, "v1/devices/current", update, DeviceUpdate.serializer(), Idempotency.IDEMPOTENT,
        )

    override suspend fun news(after: Id?): NewsPage =
        client.get("devices.news", "v1/devices/current/news", NewsPage.serializer(), listOf("after" to after)).value

    override suspend fun newsToken(): NewsToken =
        client.post("devices.news.token", "v1/devices/current/news/token", NewsToken.serializer(), Idempotency.KEYED).value

    // MARK: - Deck and swipes

    override suspend fun deck(limit: Int): DeckPage =
        client.get("deck", "v1/deck", DeckPage.serializer(), listOf("limit" to limit.toString())).value

    override suspend fun swipe(swipes: List<Swipe>): SwipesResult {
        require(swipes.size in 1..MAX_SWIPES) { "1-$MAX_SWIPES swipes per request, got ${swipes.size}" }
        return client.send(
            "swipes", HttpMethod.Post, "v1/swipes",
            SwipesRequest(swipes), SwipesRequest.serializer(), SwipesResult.serializer(), Idempotency.NONE,
        ).value
    }

    // MARK: - Likes

    override suspend fun likes(cursor: String?, limit: Int): LikesPage =
        client.get("likes", "v1/likes", LikesPage.serializer(), listOf("cursor" to cursor, "limit" to limit.toString())).value

    override suspend fun secondLook(cursor: String?, limit: Int): LikesPage =
        client.get("likes.second-look", "v1/likes/second-look", LikesPage.serializer(), listOf("cursor" to cursor, "limit" to limit.toString())).value

    override suspend fun quickPasses(cursor: String?, limit: Int): QuickPassesPage =
        client.get(
            "likes.second-look.quick",
            "v1/likes/second-look",
            QuickPassesPage.serializer(),
            listOf("kind" to "quick", "cursor" to cursor, "limit" to limit.toString()),
        ).value

    override suspend fun views(cursor: String?, limit: Int): ViewsPage =
        client.get("views", "v1/views", ViewsPage.serializer(), listOf("cursor" to cursor, "limit" to limit.toString())).value

    // MARK: - Explore

    override suspend fun exploreTabs(): ExploreTabs = client.get("explore.tabs", "v1/explore", ExploreTabs.serializer()).value

    override suspend fun explore(tab: String, cursor: String?, limit: Int): ExplorePage =
        client.get("explore.page", "v1/explore/${seg(tab)}", ExplorePage.serializer(), listOf("cursor" to cursor, "limit" to limit.toString())).value

    // MARK: - Conversations and messages

    override suspend fun conversations(cursor: String?, limit: Int): Fetched<ConversationsPage> =
        client.revalidate(
            route = "conversations",
            path = "v1/conversations",
            response = ConversationsPage.serializer(),
            // Only the first page has a version the server can answer 304 for.
            cacheKey = if (cursor == null) personal("conversations:$limit") else null,
            query = listOf("cursor" to cursor, "limit" to limit.toString()),
        )

    override suspend fun messagesBefore(conversationId: Id, before: Id?, limit: Int): MessagesPage =
        messages(conversationId, listOf("before" to before, "limit" to limit.toString()))

    override suspend fun messagesAfter(conversationId: Id, after: Id, limit: Int): MessagesPage =
        messages(conversationId, listOf("after" to after, "limit" to limit.toString()))

    private suspend fun messages(conversationId: Id, query: List<Pair<String, String?>>): MessagesPage {
        val answer = client.get(
            "conversations.messages", "v1/conversations/${seg(conversationId)}/messages", MessagesPage.serializer(), query,
        )
        val lag = answer.headers[ApiClient.WRITE_LAG_HEADER]?.trim()?.toLongOrNull()
        return if (lag == null) answer.value else answer.value.copy(writeLagMs = lag)
    }

    override suspend fun sendMessage(conversationId: Id, request: SendMessageRequest): SentMessage {
        val answer = client.send(
            "conversations.send", HttpMethod.Post, "v1/conversations/${seg(conversationId)}/messages",
            request, SendMessageRequest.serializer(), SentMessageBody.serializer(),
            // The client id is the key: a resend returns the message already made.
            Idempotency.KEYED,
        )
        return SentMessage(answer.value.message, replayed = answer.status == STATUS_OK)
    }

    override suspend fun startChatMedia(conversationId: Id, request: ChatMediaUploadRequest): ChatMediaTicket =
        client.send(
            "conversations.media.start", HttpMethod.Post, "v1/conversations/${seg(conversationId)}/media",
            request, ChatMediaUploadRequest.serializer(), ChatMediaTicket.serializer(),
            // A second ticket costs nothing: the one not used is deleted by the server.
            Idempotency.NONE,
        ).value

    override suspend fun chatMediaLink(conversationId: Id, mediaId: Id): ChatMediaLink =
        client.get("conversations.media.link", "v1/conversations/${seg(conversationId)}/media/${seg(mediaId)}", ChatMediaLink.serializer()).value

    override suspend fun openViewOnce(conversationId: Id, mediaId: Id): ChatMediaLink =
        client.post(
            "conversations.media.open", "v1/conversations/${seg(conversationId)}/media/${seg(mediaId)}/open",
            // The server answers a repeat within the first opening's minute with that minute's link.
            ChatMediaLink.serializer(), Idempotency.NONE,
        ).value

    override suspend fun sendReceipts(conversationId: Id, receipts: ReceiptsRequest) =
        client.sendNoContent(
            "conversations.receipts", HttpMethod.Post, "v1/conversations/${seg(conversationId)}/receipts",
            // Pointers only move forward: sending one twice changes nothing.
            receipts, ReceiptsRequest.serializer(), Idempotency.KEYED,
        )

    override suspend fun sendTyping(conversationId: Id) =
        // Stale a second later: never worth a retry.
        client.sendNoContent<Unit>(
            "conversations.typing", HttpMethod.Post, "v1/conversations/${seg(conversationId)}/typing", null, null, Idempotency.NONE,
        )

    override suspend fun conversationPresence(conversationId: Id): PeerPresence =
        client.get("conversations.presence", "v1/conversations/${seg(conversationId)}/presence", PeerPresence.serializer()).value

    override suspend fun updateConversation(conversationId: Id, patch: ConversationPatch): Conversation =
        client.send(
            "conversations.update", HttpMethod.Patch, "v1/conversations/${seg(conversationId)}",
            patch, ConversationPatch.serializer(), Conversation.serializer(), Idempotency.IDEMPOTENT,
        ).value

    override suspend fun unmatch(conversationId: Id) =
        client.sendNoContent<Unit>(
            "conversations.unmatch", HttpMethod.Delete, "v1/conversations/${seg(conversationId)}", null, null, Idempotency.IDEMPOTENT,
        )

    // MARK: - Message requests

    override suspend fun sendMessageRequest(to: PublicUid, body: String, clientId: String): SentRequest =
        client.send(
            "requests.send", HttpMethod.Post, "v1/message-requests",
            MessageRequestCreate(to, body, clientId), MessageRequestCreate.serializer(), SentRequestBody.serializer(),
            Idempotency.KEYED,
        ).value.request

    override suspend fun addRequestText(requestId: Id, body: String, clientId: String): SentRequest =
        client.send(
            "requests.add", HttpMethod.Post, "v1/message-requests/${seg(requestId)}/messages",
            RequestTextCreate(body, clientId), RequestTextCreate.serializer(), SentRequestBody.serializer(),
            Idempotency.KEYED,
        ).value.request

    override suspend fun messageRequests(box: RequestBox, cursor: String?): MessageRequestsPage =
        client.get("requests", "v1/message-requests", MessageRequestsPage.serializer(), listOf("box" to box.wire, "cursor" to cursor)).value

    override suspend fun acceptMessageRequest(requestId: Id): Conversation =
        client.post(
            "requests.accept", "v1/message-requests/${seg(requestId)}/accept", ConversationBody.serializer(), Idempotency.NONE,
        ).value.conversation

    override suspend fun declineMessageRequest(requestId: Id) =
        client.sendNoContent<Unit>(
            "requests.decline", HttpMethod.Post, "v1/message-requests/${seg(requestId)}/decline", null, null, Idempotency.KEYED,
        )

    override suspend fun withdrawMessageRequest(requestId: Id) =
        client.sendNoContent<Unit>(
            "requests.withdraw", HttpMethod.Delete, "v1/message-requests/${seg(requestId)}", null, null, Idempotency.IDEMPOTENT,
        )

    // MARK: - Calls
    //
    // Call moves are never retried here: each is a decision in a state machine
    // the server owns (the first answer wins), and the caller already re-reads
    // the call when an answer is lost.

    override suspend fun placeCall(conversationId: Id, kind: CallKind): Call =
        client.send(
            "calls.place", HttpMethod.Post, "v1/calls",
            PlaceCallRequest(conversationId, kind), PlaceCallRequest.serializer(), CallBody.serializer(), Idempotency.NONE,
        ).value.call

    override suspend fun call(callId: Id): Call =
        client.get("calls.get", "v1/calls/${seg(callId)}", CallBody.serializer()).value.call

    override suspend fun callRang(callId: Id) =
        client.sendNoContent<Unit>("calls.rang", HttpMethod.Post, "v1/calls/${seg(callId)}/rang", null, null, Idempotency.KEYED)

    override suspend fun acceptCall(callId: Id): CallAcceptance =
        client.post("calls.accept", "v1/calls/${seg(callId)}/accept", CallAcceptance.serializer(), Idempotency.NONE).value

    override suspend fun declineCall(callId: Id): Call =
        client.post("calls.decline", "v1/calls/${seg(callId)}/decline", CallBody.serializer(), Idempotency.NONE).value.call

    override suspend fun cancelCall(callId: Id): Call =
        client.post("calls.cancel", "v1/calls/${seg(callId)}/cancel", CallBody.serializer(), Idempotency.NONE).value.call

    override suspend fun endCall(callId: Id): Call =
        client.post("calls.end", "v1/calls/${seg(callId)}/end", CallBody.serializer(), Idempotency.NONE).value.call

    override suspend fun callToken(callId: Id): CallToken =
        client.post("calls.token", "v1/calls/${seg(callId)}/token", CallToken.serializer(), Idempotency.KEYED).value

    // MARK: - Safety

    override suspend fun report(request: ReportRequest): Id =
        client.send(
            "reports", HttpMethod.Post, "v1/reports",
            request, ReportRequest.serializer(), ReportReceipt.serializer(), Idempotency.NONE,
        ).value.reportId

    override suspend fun myReports(limit: Int): MyReports =
        client.get("me.reports", "v1/me/reports", MyReports.serializer(), listOf("limit" to limit.coerceIn(1, 50).toString())).value

    override suspend fun block(target: PublicUid) =
        client.sendNoContent(
            "blocks.add", HttpMethod.Post, "v1/blocks", BlockRequest(target), BlockRequest.serializer(), Idempotency.KEYED,
        )

    override suspend fun blocks(): BlockList = client.get("blocks", "v1/blocks", BlockList.serializer()).value

    override suspend fun unblock(target: PublicUid) =
        client.sendNoContent<Unit>("blocks.remove", HttpMethod.Delete, "v1/blocks/${seg(target)}", null, null, Idempotency.IDEMPOTENT)

    override suspend fun moderation(): ModerationHistory =
        client.get("me.moderation", MODERATION_PATH, ModerationHistory.serializer()).value

    override suspend fun appeal(actionId: Id, body: String): Appeal =
        client.send(
            "appeals", HttpMethod.Post, "v1/appeals",
            AppealRequest(actionId, body), AppealRequest.serializer(), AppealBody.serializer(),
            // One open appeal per action: a second one is refused, not doubled.
            Idempotency.KEYED,
        ).value.appeal

    // MARK: - Store

    override suspend fun products(): StoreProducts = client.get("store.products", "v1/store/products", StoreProducts.serializer()).value

    override suspend fun verifyPlayPurchase(request: PlayPurchaseRequest): PurchaseResult =
        client.send(
            "store.play.purchase", HttpMethod.Post, "v1/store/play/purchases",
            request, PlayPurchaseRequest.serializer(), PurchaseResult.serializer(),
            // The purchase token is the key: a repeat costs the server nothing.
            Idempotency.KEYED,
        ).value

    override suspend fun verifyBazaarPurchase(request: BazaarPurchaseRequest): PurchaseResult =
        client.send(
            "store.bazaar.purchase", HttpMethod.Post, "v1/store/bazaar/purchases",
            request, BazaarPurchaseRequest.serializer(), PurchaseResult.serializer(), Idempotency.KEYED,
        ).value

    override suspend fun restorePurchases(purchases: List<RestorePurchase>): RestoreResult {
        require(purchases.size <= MAX_RESTORE) { "at most $MAX_RESTORE purchases per restore, got ${purchases.size}" }
        return client.send(
            "store.restore", HttpMethod.Post, "v1/store/restore",
            RestoreRequest(purchases), RestoreRequest.serializer(), RestoreResult.serializer(), Idempotency.KEYED,
        ).value
    }

    override suspend fun entitlements(): Fetched<Entitlements> =
        client.revalidate("me.entitlements", "v1/me/entitlements", Entitlements.serializer(), cacheKey = personal("entitlements"))

    override suspend fun boost(kind: BoostKind): BoostStarted =
        client.send(
            "boosts", HttpMethod.Post, "v1/boosts", BoostRequest(kind), BoostRequest.serializer(), BoostStarted.serializer(), Idempotency.NONE,
        ).value

    // MARK: - Realtime

    override suspend fun realtimeToken(): RealtimeToken =
        client.post("realtime.token", "v1/realtime/token", RealtimeToken.serializer(), Idempotency.KEYED).value

    // MARK: - Account deletion

    override suspend fun deletionPreflight(): DeletionPreflight =
        client.get("me.deletion.preflight", "v1/me/deletion/preflight", DeletionPreflight.serializer()).value

    override suspend fun deleteAccount(reason: String?): DeletionScheduled =
        client.send(
            "me.deletion", HttpMethod.Post, "v1/me/deletion",
            DeletionRequest(reason), DeletionRequest.serializer(), DeletionScheduled.serializer(),
            // Deleting a deleting account changes nothing.
            Idempotency.KEYED,
        ).value

    override suspend fun restoreAccount(): AuthUser {
        val user = client.post("me.restore", "v1/me/restore", RestoredAccount.serializer(), Idempotency.KEYED).value.user
        session.updateAccount(user)
        return user
    }

    override suspend fun publicDeletionStart(phone: String, locale: String): PublicDeletionChallenge =
        client.send(
            "public.deletion.start", HttpMethod.Post, "v1/public/account-deletion/start",
            PublicDeletionStart(phone, locale), PublicDeletionStart.serializer(), PublicDeletionChallenge.serializer(),
            Idempotency.NONE, authenticated = false,
        ).value

    override suspend fun publicDeletionConfirm(requestToken: String, code: String): DeletionScheduled =
        client.send(
            "public.deletion.confirm", HttpMethod.Post, "v1/public/account-deletion/confirm",
            PublicDeletionConfirm(requestToken, code), PublicDeletionConfirm.serializer(), DeletionScheduled.serializer(),
            Idempotency.NONE, authenticated = false,
        ).value

    override suspend fun publicDeletionGoogle(idToken: String): DeletionScheduled =
        client.send(
            "public.deletion.google", HttpMethod.Post, "v1/public/account-deletion/google",
            PublicDeletionGoogle(idToken), PublicDeletionGoogle.serializer(), DeletionScheduled.serializer(),
            Idempotency.NONE, authenticated = false,
        ).value

    // MARK: - Support, export, events

    override suspend fun supportTickets(cursor: String?): SupportTickets =
        client.get("support.tickets", "v1/support/tickets", SupportTickets.serializer(), listOf("cursor" to cursor)).value

    // A resend with the same client id answers what the first one wrote: safe to retry. Without one, never retried.
    override suspend fun openSupportTicket(category: String, body: String, subject: String?, clientId: String?): SupportTicket =
        client.send(
            "support.open", HttpMethod.Post, "v1/support/tickets",
            SupportTicketCreate(category, body, subject, clientId), SupportTicketCreate.serializer(), SupportTicketBody.serializer(),
            if (clientId != null) Idempotency.KEYED else Idempotency.NONE,
        ).value.ticket

    override suspend fun supportMessages(ticketId: Id, cursor: String?): SupportMessages =
        client.get(
            "support.messages", "v1/support/tickets/${seg(ticketId)}/messages", SupportMessages.serializer(), listOf("cursor" to cursor),
        ).value

    override suspend fun sendSupportMessage(ticketId: Id, body: String, clientId: String?): SupportMessageBody =
        client.send(
            "support.send", HttpMethod.Post, "v1/support/tickets/${seg(ticketId)}/messages",
            SupportMessageCreate(body, clientId), SupportMessageCreate.serializer(), SupportMessageBody.serializer(),
            if (clientId != null) Idempotency.KEYED else Idempotency.NONE,
        ).value

    override suspend fun requestExport(): ExportStarted =
        client.post("me.export", "v1/me/export", ExportStarted.serializer(), Idempotency.KEYED).value

    override suspend fun exportStatus(): ExportStatus =
        // Not cached: a stored "ready" would outlive its link.
        client.get("me.export.status", "v1/me/export", ExportStatus.serializer()).value

    override suspend fun sendEvents(events: List<AppEvent>) {
        require(events.size <= MAX_EVENTS) { "at most $MAX_EVENTS events per request, got ${events.size}" }
        if (events.isEmpty()) return
        client.sendNoContent("events", HttpMethod.Post, "v1/events", EventsRequest(events), EventsRequest.serializer(), Idempotency.NONE)
    }

    override suspend fun sendCrash(report: CrashReport) = client.sendCrash(report)

    // content

    // growth
    // The route's label carries no id (logs name the route only); the body is the proof alone.
    override suspend fun campaignOpened(campaignId: Id, openSig: String) =
        client.sendNoContent(
            "campaigns.opened",
            HttpMethod.Post,
            "v1/campaigns/${seg(campaignId)}/opened",
            CampaignOpenedBody(openSig),
            CampaignOpenedBody.serializer(),
            Idempotency.NONE,
        )

    override suspend fun referral(): ReferralInfo =
        client.get("me.referral", "v1/me/referral", ReferralInfo.serializer()).value

    override suspend fun claimReferral(code: String) =
        client.sendNoContent(
            "me.referral.claim",
            HttpMethod.Post,
            "v1/me/referral/claim",
            ReferralClaimBody(code),
            ReferralClaimBody.serializer(),
            Idempotency.NONE,
        )

    override suspend fun socialProfile(): SocialProfile =
        client.get("me.social", "v1/me/social", SocialProfile.serializer()).value

    override suspend fun updateSocialProfile(body: SocialProfileBody): SocialProfile =
        client.send(
            "me.social.update", HttpMethod.Put, "v1/me/social",
            body, SocialProfileBody.serializer(), SocialProfile.serializer(), Idempotency.IDEMPOTENT,
        ).value

    override suspend fun socialMap(west: Double, south: Double, east: Double, north: Double): SocialMap {
        val bbox = listOf(west, south, east, north).joinToString(",") { String.format(java.util.Locale.ROOT, "%.5f", it) }
        return client.get("social.map", "v1/social/map", SocialMap.serializer(), listOf("bbox" to bbox)).value
    }

    override suspend fun socialPeople(cell: String?, purpose: Int?, cursor: String?, limit: Int): SocialPeoplePage =
        client.get(
            "social.people", "v1/social/people", SocialPeoplePage.serializer(),
            listOf("cell" to cell, "purpose" to purpose?.toString(), "cursor" to cursor, "limit" to limit.toString()),
        ).value

    override suspend fun wave(to: PublicUid): SocialWaveResult =
        client.send(
            "social.waves.send", HttpMethod.Post, "v1/social/waves",
            SocialWaveBody(to), SocialWaveBody.serializer(), SocialWaveResult.serializer(), Idempotency.NONE,
        ).value

    override suspend fun socialWaves(cursor: String?, limit: Int): SocialPeoplePage =
        client.get("social.waves", "v1/social/waves", SocialPeoplePage.serializer(), listOf("cursor" to cursor, "limit" to limit.toString())).value

    override suspend fun hideWave(from: PublicUid) =
        client.sendNoContent<Unit>(
            "social.waves.hide", HttpMethod.Delete, "v1/social/waves/${seg(from)}", null, null, Idempotency.IDEMPOTENT,
        )

    override suspend fun socialPlans(purpose: Int?, cursor: String?, limit: Int): SocialPlansPage =
        client.get(
            "social.plans", "v1/social/plans", SocialPlansPage.serializer(),
            listOf("purpose" to purpose?.toString(), "cursor" to cursor, "limit" to limit.toString()),
        ).value

    override suspend fun myPlans(): MyPlans =
        client.get("social.plans.mine", "v1/social/plans/mine", MyPlans.serializer()).value

    override suspend fun createPlan(body: NewPlanBody): SocialPlan =
        client.send(
            "social.plans.create", HttpMethod.Post, "v1/social/plans",
            body, NewPlanBody.serializer(), PlanAnswer.serializer(), Idempotency.NONE,
        ).value.plan

    override suspend fun cancelPlan(id: Id) =
        client.sendNoContent<Unit>(
            "social.plans.cancel", HttpMethod.Delete, "v1/social/plans/${seg(id)}", null, null, Idempotency.IDEMPOTENT,
        )

    override suspend fun requestPlan(id: Id, message: String?): PlanRequestResult =
        client.send(
            "social.plans.request", HttpMethod.Post, "v1/social/plans/${seg(id)}/requests",
            PlanRequestBody(message), PlanRequestBody.serializer(), PlanRequestResult.serializer(), Idempotency.NONE,
        ).value

    override suspend fun withdrawPlanRequest(id: Id) =
        client.sendNoContent<Unit>(
            "social.plans.withdraw", HttpMethod.Delete, "v1/social/plans/${seg(id)}/requests", null, null, Idempotency.IDEMPOTENT,
        )

    override suspend fun planRequests(id: Id): PlanRequests =
        client.get("social.plans.requests", "v1/social/plans/${seg(id)}/requests", PlanRequests.serializer()).value

    override suspend fun decidePlanRequest(id: Id, user: PublicUid, accept: Boolean): SocialWaveResult =
        client.send(
            "social.plans.decide", HttpMethod.Post, "v1/social/plans/${seg(id)}/requests/${seg(user)}",
            PlanDecisionBody.of(accept), PlanDecisionBody.serializer(), SocialWaveResult.serializer(), Idempotency.IDEMPOTENT,
        ).value

    override suspend fun gifs(query: String?, cursor: String?, limit: Int): GifPage =
        client.get("gifs", "v1/gifs", GifPage.serializer(), listOf("q" to query, "cursor" to cursor, "limit" to limit.toString())).value

    override suspend fun announcementEvent(id: Long, event: String) =
        client.sendNoContent(
            "announcements.events",
            HttpMethod.Post,
            "v1/announcements/$id/events",
            AnnouncementEventBody(event),
            AnnouncementEventBody.serializer(),
            Idempotency.NONE,
        )

    // app
    // A second send answers the same (the server keeps one waiting review), so a lost answer may be asked again.
    override suspend fun resubmitReview(): ProfileReview =
        client.post("me.review.resubmit", "v1/me/review/resubmit", ReviewResubmitted.serializer(), Idempotency.IDEMPOTENT).value.review

    // support
    // Closing a closed request answers it as it is.
    override suspend fun closeSupportTicket(ticketId: Id): SupportTicket =
        client.post("support.close", "v1/support/tickets/${seg(ticketId)}/close", SupportTicketBody.serializer(), Idempotency.IDEMPOTENT).value.ticket

    private fun seg(id: String): String = id.encodeURLPathPart()

    companion object {
        const val MAX_SWIPES = 20
        const val MAX_RESTORE = 20
        const val MAX_EVENTS = 100

        /** The account's warnings, suspensions and bans, active and past. */
        const val MODERATION_PATH = "v1/me/moderation"

        private const val STATUS_OK = 200
    }
}

/**
 * `POST /v1/events/crash`: the one route asked without the app around it
 * ([app.core.crash.Crashes]), which is why it stands on the client itself.
 */
internal suspend fun ApiClient.sendCrash(report: CrashReport) = sendNoContent(
    "events.crash", HttpMethod.Post, "v1/events/crash", report, CrashReport.serializer(),
    // Counted each time it arrives: whoever keeps the report decides when to try again.
    Idempotency.NONE, authenticated = false,
)
