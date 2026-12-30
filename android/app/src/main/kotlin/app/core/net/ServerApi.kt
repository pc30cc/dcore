package app.core.net

import app.core.model.PeerPresence
import app.core.model.SignedInDevices
import app.core.model.AccountLocation
import app.core.model.AppEvent
import app.core.model.Appeal
import app.core.model.AuthResult
import app.core.model.AuthUser
import app.core.model.BazaarPurchaseRequest
import app.core.model.BlockList
import app.core.model.BoostKind
import app.core.model.BoostStarted
import app.core.model.Call
import app.core.model.CallAcceptance
import app.core.model.CallKind
import app.core.model.CallToken
import app.core.model.ChatMediaLink
import app.core.model.ChatMediaTicket
import app.core.model.ChatMediaUploadRequest
import app.core.model.City
import app.core.model.Config
import app.core.model.ConsentKind
import app.core.model.ConsentRecord
import app.core.model.ConsentVersions
import app.core.model.Conversation
import app.core.model.ConversationPatch
import app.core.model.ConversationsPage
import app.core.model.CrashReport
import app.core.model.DeckPage
import app.core.model.DeletionPreflight
import app.core.model.DeletionScheduled
import app.core.model.DeviceInfo
import app.core.model.DeviceUpdate
import app.core.model.DiscoveryPreferences
import app.core.model.Entitlements
import app.core.model.ExplorePage
import app.core.model.ExploreTabs
import app.core.model.ExportStarted
import app.core.model.ExportStatus
import app.core.model.Gender
import app.core.model.HelpDocument
import app.core.model.HiddenContact
import app.core.model.GifLimits
import app.core.model.GifPage
import app.core.model.GoogleNonce
import app.core.model.SignInMethods
import app.core.model.Id
import app.core.model.LikesPage
import app.core.model.LocationResult
import app.core.model.LocationUpdate
import app.core.model.Me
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
import app.core.model.OwnOpener
import app.core.model.OwnProfile
import app.core.model.PhoneStartRequest
import app.core.model.PhotoMime
import app.core.model.PhotoProcessing
import app.core.model.PhotoUploadTicket
import app.core.model.PlanRequestResult
import app.core.model.PlanRequests
import app.core.model.PlayPurchaseRequest
import app.core.model.PreferencesPatch
import app.core.model.ProfileCard
import app.core.model.ProfilePatch
import app.core.model.ProfileReview
import app.core.model.PublicDeletionChallenge
import app.core.model.PublicUid
import app.core.model.PurchaseResult
import app.core.model.RealtimeToken
import app.core.model.ReceiptsRequest
import app.core.model.ReferralInfo
import app.core.model.ReportRequest
import app.core.model.RequestBox
import app.core.model.RestorePurchase
import app.core.model.RestoreResult
import app.core.model.SendMessageRequest
import app.core.model.SentMessage
import app.core.model.SentRequest
import app.core.model.Settings
import app.core.model.SettingsPatch
import app.core.model.SocialMap
import app.core.model.SocialPeoplePage
import app.core.model.SocialPlan
import app.core.model.SocialPlansPage
import app.core.model.SocialProfile
import app.core.model.SocialProfileBody
import app.core.model.SocialWaveResult
import app.core.model.StoreProducts
import app.core.model.SupportMessageBody
import app.core.model.SupportMessages
import app.core.model.SupportTicket
import app.core.model.SupportTickets
import app.core.model.Swipe
import app.core.model.SwipesResult
import app.core.model.TravelUpdate
import app.core.model.UploadTarget
import app.core.model.Verification
import app.core.model.VerificationTicket
import app.core.model.QuickPassesPage
import app.core.model.ViewsPage
import app.core.model.VoicePromptTicket
import app.core.model.VoicePromptUpload
import app.core.model.OwnVideo
import app.core.model.ProfileVideoTicket
import app.core.model.ProfileVideoUpload
import java.time.LocalDate
import kotlinx.coroutines.flow.Flow

/**
 * An answer to a revalidated read. [changed] is false when the server said
 * 304 and [value] is the stored copy: nothing to redraw, nothing to merge.
 */
data class Fetched<T>(val value: T, val changed: Boolean)

/**
 * Everything the app asks the server, one method per `/v1` route.
 *
 * Screens and repositories depend on this, never on [HttpServerApi]
 * directly, which is what lets [Backend] hand debug builds the in-memory
 * sample backend for screenshots and UI tests, and release builds the real
 * server only.
 *
 * Every method throws [ApiError] on failure: [ApiError.Http] carries the
 * server's problem code (`ProblemCodes`), [ApiError.Unauthorized] means the
 * session is over. Methods that only make sense signed in throw
 * [ApiError.Unauthorized] without a request when there is no session.
 *
 * Not here: the webhooks (`/v1/webhooks/...`), which only the store, the
 * media server and the verification provider call, and the admin API.
 */
interface ServerApi {

    /** Session loss, a required update, maintenance: things no one request owns. */
    val events: Flow<ApiEvent>

    /** Whether this phone holds a session (it may still turn out to be revoked). */
    suspend fun hasSession(): Boolean

    /** The account the session is for, as last known, without a request. */
    suspend fun sessionUser(): AuthUser?

    /** Forgets the session and stored answers here, without telling the server. */
    suspend fun discardSession()

    // MARK: - Config

    /** `GET /v1/config?store=&locale=`, revalidated with its ETag. No session needed. */
    suspend fun config(locale: String): Fetched<Config>

    /** The last config this phone stored for [locale], without a request: what a cold start shows first. */
    suspend fun cachedConfig(locale: String): Config?

    /** `GET /v1/help?store=&locale=`, revalidated with its ETag. No session needed. */
    suspend fun help(locale: String): Fetched<HelpDocument>

    /** The last help document this phone stored for [locale], without a request (offline). */
    suspend fun cachedHelp(locale: String): HelpDocument?

    // MARK: - Auth

    /** `POST /v1/auth/otp/start`: sends a code by SMS (or a call). Never retried: each try may send a text. */
    suspend fun startOtp(request: OtpStartRequest): OtpChallenge

    /** `POST /v1/auth/otp/verify`: signs in, and keeps the session. */
    suspend fun verifyOtp(challengeId: String, code: String, device: DeviceInfo): AuthResult

    /** `POST /v1/auth/google/nonce` (play build only; the bazaar build gets `store_not_supported`). */
    suspend fun googleNonce(): GoogleNonce

    /** `POST /v1/auth/google`: signs in with a Google ID token, and keeps the session. */
    suspend fun signInWithGoogle(idToken: String, nonceId: String, device: DeviceInfo): AuthResult

    /**
     * `POST /v1/auth/logout`, then forgets the session here. A network
     * failure is thrown and the session kept, so the caller can retry or
     * [discardSession] anyway.
     */
    suspend fun logout(allSessions: Boolean = false)

    /** `POST /v1/me/phone/start`: add or change the account's phone number. */
    suspend fun startPhoneChange(request: PhoneStartRequest): OtpChallenge

    /** `POST /v1/me/phone/verify`. */
    suspend fun verifyPhoneChange(challengeId: String, code: String)

    /** `GET /v1/me/sign-in`: the account's ways in. */
    suspend fun signInMethods(): SignInMethods

    /** `GET /v1/me/sessions`: the devices the account is signed in on. */
    suspend fun signedInDevices(): SignedInDevices

    /** `DELETE /v1/me/sessions/{id}`: signs another device out (this one signs out with [logout]). */
    suspend fun signOutDevice(id: Id)

    /** `POST /v1/me/google`: adds the Google account of [idToken] (bound to [nonceId]) as a way in. Play builds only. */
    suspend fun linkGoogle(idToken: String, nonceId: String)

    /** `DELETE /v1/me/google`: removes the Google way in (refused while there is no number). */
    suspend fun unlinkGoogle()

    // MARK: - Me, profile, photos, location

    /** `GET /v1/me`, revalidated with its ETag. Also callable by restricted and deleting accounts. */
    suspend fun me(): Fetched<Me>

    /** The last `GET /v1/me` this phone stored for the signed-in account, without a request; null when none. */
    suspend fun cachedMe(): Me?

    /**
     * `PUT /v1/me/basics`: once, during onboarding, with the legal text
     * versions the person accepted. `under_age` closes the account.
     */
    suspend fun setBasics(birthDate: LocalDate, gender: Gender, consents: ConsentVersions): OwnProfile

    /** `GET /v1/me/consents`. */
    suspend fun consents(): List<ConsentRecord>

    /**
     * `PUT /v1/me/consents/:kind`: accepts (or withdraws) [version] of a text
     * or an explicit consent; answers every consent as it now stands. The
     * marketing consent turns the offers notifications on or off with it.
     */
    suspend fun setConsent(kind: ConsentKind, version: Int, accepted: Boolean): List<ConsentRecord>

    /** `PATCH /v1/me/profile`. */
    suspend fun updateProfile(patch: ProfilePatch): OwnProfile

    /**
     * `POST /v1/me/prompts/voice`: where a voice answer's recording goes (a
     * presigned PUT); the profile edit then names it by the ticket's id. A
     * ticket not used is deleted by the server.
     */
    suspend fun startVoicePrompt(request: VoicePromptUpload): VoicePromptTicket

    /** `PATCH /v1/me/preferences`: the deck is rebuilt for them. */
    suspend fun updatePreferences(patch: PreferencesPatch): DiscoveryPreferences

    /** `PATCH /v1/me/settings`. */
    suspend fun updateSettings(patch: SettingsPatch): Settings

    /** `PATCH /v1/me/notifications`. */
    suspend fun updateNotifications(patch: NotificationPrefsPatch): NotificationPrefs

    /** `PUT /v1/me/location`: the server keeps a coarse cell only. At most once a minute. */
    suspend fun updateLocation(update: LocationUpdate): LocationResult

    /** `PUT /v1/me/travel`: a stay in another city (a plan feature); the account's location as it is now. At most once a minute. */
    suspend fun startTravel(update: TravelUpdate): AccountLocation

    /** `DELETE /v1/me/travel`: the stay ends now (no plan needed). */
    suspend fun endTravel(): AccountLocation

    /** `GET /v1/cities?q=&country=`. */
    suspend fun cities(query: String, country: String? = null): List<City>

    /** `POST /v1/me/photos`: a presigned upload for a new photo at [position]. */
    suspend fun startPhotoUpload(position: Int, mime: PhotoMime, bytes: Long): PhotoUploadTicket

    /** `POST /v1/me/photos/:photoId/complete`, after the upload: processing starts. */
    suspend fun completePhotoUpload(photoId: Id): PhotoProcessing

    /** `PUT /v1/me/photos/order`. */
    suspend fun reorderPhotos(photoIds: List<Id>): OwnProfile

    /** `DELETE /v1/me/photos/:photoId`; one that would leave too few is refused (`photo_min`). */
    suspend fun deletePhoto(photoId: Id)

    /**
     * `POST /v1/me/video`: a presigned upload (15 minutes) for the profile
     * video. Refused with `profile_video_off` while the switch is off.
     */
    suspend fun startProfileVideo(request: ProfileVideoUpload): ProfileVideoTicket

    /**
     * `POST /v1/me/video/:videoId/complete`, after the upload: the video
     * replaces the account's previous one and is processed. `upload_missing`
     * when storage has nothing; `unsupported_media_type` when the file is not
     * an MP4 or larger than declared (the server deletes it).
     */
    suspend fun completeProfileVideo(videoId: Id): OwnVideo

    /** `DELETE /v1/me/video`: also while the switch is off, and when there is none. */
    suspend fun deleteProfileVideo()

    /** `GET /v1/profiles/:publicUid`: a profile opened from chat, likes or requests. */
    suspend fun profile(id: PublicUid): ProfileCard

    // MARK: - The face check (only while `config.verification.enabled`; otherwise 404)

    /** `GET /v1/me/verification`: where the person stands. */
    suspend fun verification(): Verification

    /**
     * `POST /v1/me/verification`: the movements to film. Each one that worked
     * is one of three in 24 hours, so it is never sent again by itself, not
     * even when the answer was lost: the person decides.
     */
    suspend fun startVerification(): VerificationTicket

    /**
     * `POST /v1/me/verification/:checkId/upload`: where a clip of exactly
     * [bytes] bytes goes. Costs nothing and may be asked for again; 404 once
     * the check was sent, or its hour is over.
     */
    suspend fun verificationUpload(checkId: Id, bytes: Long): UploadTarget

    /** `POST /v1/me/verification/:checkId/submit`, after the upload; one that was sent answers where it stands. */
    suspend fun submitVerification(checkId: Id): Verification

    // MARK: - Hidden from people I know (only while `config.hiddenContacts.enabled`)

    /** `GET /v1/me/hidden-contacts`: all of them, the newest first. */
    suspend fun hiddenContacts(): List<HiddenContact>

    /**
     * `POST /v1/me/hidden-contacts`: whoever signs in with [phone] (with its
     * country code) does not find this person. A number that is in the list
     * already answers with the row it has; nothing says whether it is a member's.
     */
    suspend fun hideContact(phone: String): HiddenContact

    /** `DELETE /v1/me/hidden-contacts/:id`. */
    suspend fun unhideContact(id: Id)

    /** `DELETE /v1/me/hidden-contacts`: all of them. */
    suspend fun unhideAllContacts()

    // MARK: - The opening question (only while `config.opener.enabled`)

    /** `GET /v1/me/opener`: the person's own question with its state, or null. */
    suspend fun ownOpener(): OwnOpener?

    /** `PUT /v1/me/opener`: what is stored now, which may read differently from [text] (trimmed, one line). */
    suspend fun setOpener(text: String): OwnOpener?

    /** `DELETE /v1/me/opener`: also when there is none, and while the switch is off. */
    suspend fun deleteOpener()

    /** `GET /v1/profiles/:publicUid/opener`: somebody's approved question, or null. */
    suspend fun openerOf(id: PublicUid): Opener?

    // MARK: - Devices

    /**
     * `PUT /v1/devices/current`. Callers send only when the registration's
     * fingerprint changed, or weekly.
     */
    suspend fun updateDevice(update: DeviceUpdate)

    /**
     * `GET /v1/devices/current/news`: the pushes that wait for this phone, the
     * oldest first. [after] is the last item of the last answer that was
     * handled: the server lets go of everything up to it. Asking is no sign of
     * use. `news_off` while the switch is off.
     */
    suspend fun news(after: Id? = null): NewsPage

    /** `POST /v1/devices/current/news/token`: the quiet connection's token; `news_live_off` while that is off. */
    suspend fun newsToken(): NewsToken

    // MARK: - Deck and swipes

    /** `GET /v1/deck?limit=`. */
    suspend fun deck(limit: Int = 10): DeckPage

    /** `POST /v1/swipes`: 1-20 at once; passes are batched, likes sent at once. Never retried. */
    suspend fun swipe(swipes: List<Swipe>): SwipesResult

    // MARK: - Likes

    /** `GET /v1/likes?cursor=&limit=`. */
    suspend fun likes(cursor: String? = null, limit: Int = 20): LikesPage

    /** `GET /v1/likes/second-look?cursor=&limit=`: the likers passed, newest pass first (open with `second_look`). */
    suspend fun secondLook(cursor: String? = null, limit: Int = 20): LikesPage

    /** `GET /v1/likes/second-look?kind=quick&cursor=&limit=`: the people passed quickly in the deck, newest first (open with `second_look`). */
    suspend fun quickPasses(cursor: String? = null, limit: Int = 20): QuickPassesPage

    /** `GET /v1/views?cursor=&limit=`: who opened the account's profile, the latest first (open with `profile_views`). */
    suspend fun views(cursor: String? = null, limit: Int = 20): ViewsPage

    // MARK: - Explore

    /** `GET /v1/explore`: the Explore tabs, in the panel's order, named in the app's language. */
    suspend fun exploreTabs(): ExploreTabs

    /** `GET /v1/explore/{tab}?cursor=&limit=`: one page of a tab (`building` while the server prepares it). */
    suspend fun explore(tab: String, cursor: String? = null, limit: Int = 20): ExplorePage

    // MARK: - Conversations and messages

    /** `GET /v1/conversations?cursor=&limit=`, revalidated with its ETag (the first page). */
    suspend fun conversations(cursor: String? = null, limit: Int = 50): Fetched<ConversationsPage>

    /** `GET /v1/conversations/:id/messages?before=`: an older page. */
    suspend fun messagesBefore(conversationId: Id, before: Id?, limit: Int = 50): MessagesPage

    /** `GET /v1/conversations/:id/messages?after=`: catch-up after a failed realtime recovery. */
    suspend fun messagesAfter(conversationId: Id, after: Id, limit: Int = 200): MessagesPage

    /**
     * `POST /v1/conversations/:id/messages`. Safe to resend with the same
     * `clientId`: the server answers with the message it already has.
     */
    suspend fun sendMessage(conversationId: Id, request: SendMessageRequest): SentMessage

    /**
     * `POST /v1/conversations/:id/media`: a presigned upload for one voice
     * message's recording. A new ticket each call (an unused one is deleted
     * by the server after two hours).
     */
    suspend fun startChatMedia(conversationId: Id, request: ChatMediaUploadRequest): ChatMediaTicket

    /** `GET /v1/conversations/:id/media/:mediaId`: a 10-minute link to one of the conversation's recordings. */
    suspend fun chatMediaLink(conversationId: Id, mediaId: Id): ChatMediaLink

    /**
     * `POST /v1/conversations/:id/media/:mediaId/open`: the recipient's one look at a view-once photo, a link
     * of about a minute. A repeat within that minute gets the same moment's link; later, 410 `view_once_opened`
     * (or `view_once_expired` for one never opened in time).
     */
    suspend fun openViewOnce(conversationId: Id, mediaId: Id): ChatMediaLink

    /** `POST /v1/conversations/:id/receipts`. Debounced by the caller; sent only when a pointer moves. */
    suspend fun sendReceipts(conversationId: Id, receipts: ReceiptsRequest)

    /** `POST /v1/conversations/:id/typing`. At most once every 3 s. */
    suspend fun sendTyping(conversationId: Id)

    /** `GET /v1/conversations/:id/presence`: here now, or when they were last here, while they show it. */
    suspend fun conversationPresence(conversationId: Id): PeerPresence

    /** `PATCH /v1/conversations/:id`: call consent, mute. */
    suspend fun updateConversation(conversationId: Id, patch: ConversationPatch): Conversation

    /** `DELETE /v1/conversations/:id`: unmatch. */
    suspend fun unmatch(conversationId: Id)

    // MARK: - Message requests

    /** `POST /v1/message-requests`. */
    suspend fun sendMessageRequest(to: PublicUid, body: String, clientId: String): SentRequest

    /** `POST /v1/message-requests/:id/messages`: one more text in a request that waits; the whole request back. */
    suspend fun addRequestText(requestId: Id, body: String, clientId: String): SentRequest

    /** `GET /v1/message-requests?box=&cursor=`. */
    suspend fun messageRequests(box: RequestBox, cursor: String? = null): MessageRequestsPage

    /** `POST /v1/message-requests/:id/accept`: the request becomes a conversation. */
    suspend fun acceptMessageRequest(requestId: Id): Conversation

    /** `POST /v1/message-requests/:id/decline`; the sender is never told. */
    suspend fun declineMessageRequest(requestId: Id)

    /** `DELETE /v1/message-requests/:id`: the sender withdraws it. */
    suspend fun withdrawMessageRequest(requestId: Id)

    // MARK: - Calls

    /** `POST /v1/calls`: rings the other person. Never retried. */
    suspend fun placeCall(conversationId: Id, kind: CallKind): Call

    /** `GET /v1/calls/:id`: only while the realtime socket is down. */
    suspend fun call(callId: Id): Call

    /** `POST /v1/calls/:id/rang`: this device showed the ring. */
    suspend fun callRang(callId: Id)

    /** `POST /v1/calls/:id/accept`: the first answer wins. */
    suspend fun acceptCall(callId: Id): CallAcceptance

    /** `POST /v1/calls/:id/decline`. */
    suspend fun declineCall(callId: Id): Call

    /** `POST /v1/calls/:id/cancel`: the caller, before an answer. */
    suspend fun cancelCall(callId: Id): Call

    /** `POST /v1/calls/:id/end`. */
    suspend fun endCall(callId: Id): Call

    /** `POST /v1/calls/:id/token`: a fresh room token while the call is live. */
    suspend fun callToken(callId: Id): CallToken

    // MARK: - Safety

    /** `POST /v1/reports`; returns the report id. */
    suspend fun report(request: ReportRequest): Id

    /** `GET /v1/me/reports`: the reports this account filed, newest first, at most [limit] (1-50). */
    suspend fun myReports(limit: Int = 20): MyReports

    /** `POST /v1/blocks`. */
    suspend fun block(target: PublicUid)

    /** `GET /v1/blocks`. */
    suspend fun blocks(): BlockList

    /** `DELETE /v1/blocks/:target`. */
    suspend fun unblock(target: PublicUid)

    /** The account's moderation actions, active and past, with their reasons and appeals. */
    suspend fun moderation(): ModerationHistory

    /** `POST /v1/appeals` against one moderation action. */
    suspend fun appeal(actionId: Id, body: String): Appeal

    // MARK: - Store

    /** `GET /v1/store/products`: the session's store's catalogue (no prices). */
    suspend fun products(): StoreProducts

    /** `POST /v1/store/play/purchases`: the server verifies with Google before granting anything. */
    suspend fun verifyPlayPurchase(request: PlayPurchaseRequest): PurchaseResult

    /** `POST /v1/store/bazaar/purchases`: the server checks the signature and asks Cafe Bazaar. */
    suspend fun verifyBazaarPurchase(request: BazaarPurchaseRequest): PurchaseResult

    /** `POST /v1/store/restore`. */
    suspend fun restorePurchases(purchases: List<RestorePurchase>): RestoreResult

    /** `GET /v1/me/entitlements`, revalidated with its ETag. */
    suspend fun entitlements(): Fetched<Entitlements>

    /** `POST /v1/boosts`. Never retried: it may spend from the wallet. */
    suspend fun boost(kind: BoostKind): BoostStarted

    // MARK: - Realtime

    /** `POST /v1/realtime/token`. */
    suspend fun realtimeToken(): RealtimeToken

    // MARK: - Account deletion

    /** `GET /v1/me/deletion/preflight`: a store subscription deleting does not cancel. */
    suspend fun deletionPreflight(): DeletionPreflight

    /** `POST /v1/me/deletion`: the account is deleted after a grace period. */
    suspend fun deleteAccount(reason: String? = null): DeletionScheduled

    /** `POST /v1/me/restore`: undoes a deletion within the grace period. */
    suspend fun restoreAccount(): AuthUser

    /** `POST /v1/public/account-deletion/start`: the no-sign-in deletion, by phone. */
    suspend fun publicDeletionStart(phone: String, locale: String): PublicDeletionChallenge

    /** `POST /v1/public/account-deletion/confirm`. */
    suspend fun publicDeletionConfirm(requestToken: String, code: String): DeletionScheduled

    /** `POST /v1/public/account-deletion/google`: for accounts that only ever signed in with Google. */
    suspend fun publicDeletionGoogle(idToken: String): DeletionScheduled

    // MARK: - Support, export, events

    /** `GET /v1/support/tickets`: the account's requests, newest filed first (suspended and banned accounts too). */
    suspend fun supportTickets(cursor: String? = null): SupportTickets

    /**
     * `POST /v1/support/tickets`. The same [clientId] again answers the
     * request the first send made; 422 `limit_reached` (with `limit`) while
     * too many are open.
     */
    suspend fun openSupportTicket(category: String, body: String, subject: String? = null, clientId: String? = null): SupportTicket

    /** `GET /v1/support/tickets/:id/messages`: newest first; the first page carries the request and marks the team's answers seen. */
    suspend fun supportMessages(ticketId: Id, cursor: String? = null): SupportMessages

    /** `POST /v1/support/tickets/:id/messages`: the message and the request after it; 409 `ticket_closed` on a closed one. */
    suspend fun sendSupportMessage(ticketId: Id, body: String, clientId: String? = null): SupportMessageBody

    /**
     * `POST /v1/me/export`: a ZIP of the account's data, announced by
     * realtime (`account` with `export`) when ready. One a week: a repeat
     * within minutes answers the same export, a later one `429 rate_limited`.
     */
    suspend fun requestExport(): ExportStarted

    /**
     * `GET /v1/me/export`: where the export stands, from the server's own
     * record (no database). Read when an export screen opens and when the
     * realtime event arrives, so an offline phone does not lose the link.
     */
    suspend fun exportStatus(): ExportStatus

    /** `POST /v1/events`: at most 100 first-party analytics events. Never retried. */
    suspend fun sendEvents(events: List<AppEvent>)

    /**
     * `POST /v1/events/crash`: one report, without the session. Not sent again
     * here: a report that got no answer waits for the next try of its keeper.
     * `crash_reports_off`: everything that was kept is thrown away.
     */
    suspend fun sendCrash(report: CrashReport)

    // content

    // growth
    /**
     * `POST /v1/campaigns/:id/opened` with `{openSig}`: the app was opened
     * from campaign [campaignId]'s push, whose open proof was [openSig] (204
     * whatever the id or the proof; the server counts the open only when the
     * proof is the signed-in person's). Sent once, never retried here:
     * [app.core.push.CampaignOpens] decides about one more try.
     */
    suspend fun campaignOpened(campaignId: Id, openSig: String)

    /**
     * `POST /v1/announcements/:id/events` with `{event}`: announcement [id]
     * was shown, tapped or dismissed on this phone (always 204; the server
     * counts only an id it is showing). Never retried:
     * [app.core.feature.announce.Announcements] sends it once.
     */
    suspend fun announcementEvent(id: Long, event: String)

    /** `GET /v1/me/referral`: the invite link (made on the first read) and its counts. */
    suspend fun referral(): ReferralInfo

    /**
     * `POST /v1/me/referral/claim` with `{code}`: this account was invited
     * by [code]'s owner (204). 404 `referral_code_unknown`, 409
     * `referral_claimed`, 410 `referral_too_late`, 422 `referral_self`.
     */
    suspend fun claimReferral(code: String)

    // MARK: - Social mode

    /** `GET /v1/me/social`: this account's social profile (off, with no purposes, until set). */
    suspend fun socialProfile(): SocialProfile

    /**
     * `PUT /v1/me/social`: turns the mode on or off with its purposes, line
     * and place on the map. 422 `field_invalid` or `line_rejected`, 409
     * `social_disabled` while the mode is closed.
     */
    suspend fun updateSocialProfile(body: SocialProfileBody): SocialProfile

    /** `GET /v1/social/map?bbox=w,s,e,n`: counts per cell in the box (never a person). 409 `social_off`. */
    suspend fun socialMap(west: Double, south: Double, east: Double, north: Double): SocialMap

    /**
     * `GET /v1/social/people`: the people in [cell] (an H3 index), or near
     * this account without one; [purpose] narrows them. `building` while the
     * list is being prepared. 409 `social_off`.
     */
    suspend fun socialPeople(cell: String?, purpose: Int?, cursor: String?, limit: Int = 20): SocialPeoplePage

    /**
     * `POST /v1/social/waves` with `{to}`: a wave, or the conversation when
     * [to] had waved first. 404 `not_found`, 409 `already_waved` or
     * `social_off`, 429 `quota_exceeded` (`social_waves`).
     */
    suspend fun wave(to: PublicUid): SocialWaveResult

    /** `GET /v1/social/waves`: the people who waved at this account, newest first. */
    suspend fun socialWaves(cursor: String?, limit: Int = 20): SocialPeoplePage

    /** `DELETE /v1/social/waves/:id`: hides [from]'s wave (they are not told). */
    suspend fun hideWave(from: PublicUid)

    /**
     * `GET /v1/social/plans`: others' open and full plans near this account,
     * soonest first; [purpose] narrows them. 409 `social_off`.
     */
    suspend fun socialPlans(purpose: Int?, cursor: String?, limit: Int = 20): SocialPlansPage

    /** `GET /v1/social/plans/mine`: the plans this account hosts and those it asked to join. */
    suspend fun myPlans(): MyPlans

    /**
     * `POST /v1/social/plans`. 409 `social_off`, 422 `validation_failed`,
     * 429 `quota_exceeded` (`social_plans`: too many open plans).
     */
    suspend fun createPlan(body: NewPlanBody): SocialPlan

    /** `DELETE /v1/social/plans/:id`: cancels this account's plan; those going are told. */
    suspend fun cancelPlan(id: Id)

    /**
     * `POST /v1/social/plans/:id/requests`: asks to join. 404 `not_found`,
     * 409 `plan_full`, `already_requested` or `social_off`, 429
     * `quota_exceeded` (`social_plan_requests`).
     */
    suspend fun requestPlan(id: Id, message: String?): PlanRequestResult

    /** `DELETE /v1/social/plans/:id/requests`: withdraws this account's ask. */
    suspend fun withdrawPlanRequest(id: Id)

    /** `GET /v1/social/plans/:id/requests`: the asks to join this account's plan, newest first. */
    suspend fun planRequests(id: Id): PlanRequests

    /**
     * `POST /v1/social/plans/:id/requests/:userId`: accepts or declines.
     * Accepting opens (or returns) the conversation with [user]. 409
     * `plan_full`.
     */
    suspend fun decidePlanRequest(id: Id, user: PublicUid, accept: Boolean): SocialWaveResult

    /**
     * `GET /v1/gifs`: GIFs for [query], or trending ones without it. 503
     * `gif_unavailable` when the provider cannot answer.
     */
    suspend fun gifs(query: String?, cursor: String?, limit: Int = GifLimits.PAGE): GifPage

    // app
    /**
     * `POST /v1/me/review/resubmit`: after the team asked for changes, the
     * profile waits for a decision again (one already waiting answers the
     * same); 409 `conflict` when it is not waiting for changes.
     */
    suspend fun resubmitReview(): ProfileReview

    // support
    /** `POST /v1/support/tickets/:id/close`: the person closes the request (one already closed answers as it is). */
    suspend fun closeSupportTicket(ticketId: Id): SupportTicket
}
