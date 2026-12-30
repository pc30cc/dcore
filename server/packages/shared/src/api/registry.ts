import type { z } from 'zod';
import { announcementEventBodySchema, campaignOpenedBodySchema } from '../growth.js';
import { authResultSchema, googleLinkRequestSchema, googleNonceSchema, otpChallengeSchema, signInMethodsSchema, signedInDevicesSchema, tokenPairSchema } from './auth.js';
import { callAcceptanceSchema, callBodySchema } from './calls.js';
import {
  chatMediaLinkSchema,
  chatMediaTicketSchema,
  chatMediaUploadSchema,
  conversationBodySchema,
  messageRequestsPageSchema,
  messagesPageSchema,
  sendMessageSchema,
  sentMessageSchema,
  sentRequestBodySchema,
} from './chat.js';
import {
  callTokenSchema,
  conversationSchema,
  peerPresenceSchema,
  entitlementsSchema,
  notificationPrefsSchema,
  openedProfileCardSchema,
  ownProfileSchema,
  preferencesSchema,
  profileCardSchema,
  settingsSchema,
} from './common.js';
import { configSchema } from './config.js';
import { crashReportBodySchema } from './crash.js';
import { newsSchema, newsTokenSchema } from './news.js';
import { exportStartedSchema, exportStatusSchema } from './dataExport.js';
import { deckPageSchema } from './deck.js';
import { deletionPreflightSchema, deletionScheduledSchema, publicDeletionChallengeSchema } from './deletion.js';
import {
  appealBodySchema,
  cityListSchema,
  consentListSchema,
  locationResultSchema,
  meSchema,
  travelResultSchema,
  moderationHistorySchema,
  profileVideoTicketSchema,
  restoredAccountSchema,
  reviewResubmitSchema,
  verificationSchema,
  verificationTicketSchema,
  verificationUploadTicketSchema,
} from './me.js';
import { explorePageSchema, exploreTabsSchema } from './explore.js';
import { openerRequestSchema, ownOpenerSchema, profileOpenerSchema } from './opener.js';
import { photoCompletedSchema, photoUploadTicketSchema } from './photos.js';
import { realtimeTokenSchema } from './realtime.js';
import { gifPageSchema } from './gif.js';
import { helpDocumentSchema } from './help.js';
import { hiddenContactSchema, hiddenContactsSchema, hideContactRequestSchema } from './hiddenContacts.js';
import { referralClaimBodySchema, referralInfoSchema } from './referral.js';
import {
  socialMapSchema,
  socialMyPlansSchema,
  socialPeoplePageSchema,
  socialPlanAnswerSchema,
  socialPlanBodySchema,
  socialPlanDecisionBodySchema,
  socialPlanDecisionResultSchema,
  socialPlanRequestBodySchema,
  socialPlanRequestResultSchema,
  socialPlanRequestsSchema,
  socialPlansPageSchema,
  socialProfileBodySchema,
  socialProfileSchema,
  socialWaveBodySchema,
  socialWaveResultSchema,
  socialWavesPageSchema,
} from './socialMode.js';
import { blockListSchema, myReportsSchema, reportReceiptSchema } from './safety.js';
import { conversationsPageSchema, likesPageSchema, quickPassesPageSchema, swipesResponseSchema, viewsPageSchema } from './social.js';
import { boostStartedSchema, purchasePendingSchema, purchaseResultSchema, restoreResultSchema, storeProductsSchema } from './store.js';
import { supportMessageBodySchema, supportMessagesPageSchema, supportTicketBodySchema, supportTicketsPageSchema } from './support.js';

/**
 * The response bodies of the routes this package describes, by the name of
 * their example in `fixtures/v1/<name>.json`. The contract tests validate
 * every example against its schema (the server side) and decode the same
 * files with the app's models (the Android side); the "no raw user id"
 * test walks these schemas.
 */
export const responseSchemas = {
  config: configSchema,
  'otp-start': otpChallengeSchema,
  'auth-result': authResultSchema,
  'token-pair': tokenPairSchema,
  'google-nonce': googleNonceSchema,
  'sign-in-methods': signInMethodsSchema,
  /** `GET /v1/me/sessions`: the devices the account is signed in on. */
  'signed-in-devices': signedInDevicesSchema,
  me: meSchema,
  'me-onboarding': meSchema,
  'me-deleted': meSchema,
  'me-review': meSchema,
  'review-resubmit': reviewResubmitSchema,
  'own-profile': ownProfileSchema,
  /** The own profile with its short video waiting for review. */
  'own-profile-video': ownProfileSchema,
  settings: settingsSchema,
  preferences: preferencesSchema,
  notifications: notificationPrefsSchema,
  location: locationResultSchema,
  travel: travelResultSchema,
  cities: cityListSchema,
  consents: consentListSchema,
  'photo-upload': photoUploadTicketSchema,
  'photo-complete': photoCompletedSchema,
  /** `POST /v1/me/video`: the upload ticket of a profile video. */
  'video-upload': profileVideoTicketSchema,
  /** `POST /v1/me/verification`: the movements of a face check. */
  'verification-start': verificationTicketSchema,
  /** `POST /v1/me/verification/{checkId}/upload`: where its clip goes. */
  'verification-upload': verificationUploadTicketSchema,
  /** `GET /v1/me/verification` after a no, with the starts of the day used. */
  verification: verificationSchema,
  deletion: deletionScheduledSchema,
  'deletion-preflight': deletionPreflightSchema,
  'public-deletion-start': publicDeletionChallengeSchema,
  'restore-account': restoredAccountSchema,
  'realtime-token': realtimeTokenSchema,
  moderation: moderationHistorySchema,
  appeal: appealBodySchema,
  'profile-card': profileCardSchema,
  /** `GET /v1/profiles/:publicUid` between two people with an active conversation: the card with `links`. */
  'profile-card-links': openedProfileCardSchema,
  /** A card with its approved short video. */
  'profile-card-video': profileCardSchema,
  /** `GET` and `PUT /v1/me/opener`: the account's opening question, taken off by a moderator. */
  'own-opener': ownOpenerSchema,
  /** `GET /v1/profiles/:publicUid/opener`: somebody else's. */
  'profile-opener': profileOpenerSchema,
  'deck-page': deckPageSchema,
  'swipes-result': swipesResponseSchema,
  'likes-page': likesPageSchema,
  'views-page': viewsPageSchema,
  'quick-passes': quickPassesPageSchema,
  'explore-tabs': exploreTabsSchema,
  'explore-page': explorePageSchema,
  'conversations-page': conversationsPageSchema,
  blocks: blockListSchema,
  report: reportReceiptSchema,
  /** `GET /v1/me/reports`: one report in each state, the newest first. */
  'my-reports': myReportsSchema,
  /** `POST /v1/me/hidden-contacts`: the row, whether or not the number belongs to a member. */
  'hidden-contact': hiddenContactSchema,
  /** `GET /v1/me/hidden-contacts`: ids and times, the newest first. */
  'hidden-contacts': hiddenContactsSchema,
  'messages-page': messagesPageSchema,
  'sent-message': sentMessageSchema,
  'sent-view-once': sentMessageSchema,
  'chat-media-upload': chatMediaTicketSchema,
  'chat-media-link': chatMediaLinkSchema,
  conversation: conversationSchema,
  'conversation-body': conversationBodySchema,
  'conversation-presence': peerPresenceSchema,
  'message-request-sent': sentRequestBodySchema,
  'message-requests-page': messageRequestsPageSchema,
  'call-body': callBodySchema,
  'call-acceptance': callAcceptanceSchema,
  'call-token': callTokenSchema,
  'export-started': exportStartedSchema,
  'export-status': exportStatusSchema,
  'store-products': storeProductsSchema,
  'store-preview': storeProductsSchema,
  'purchase-result': purchaseResultSchema,
  'purchase-pending': purchasePendingSchema,
  'restore-result': restoreResultSchema,
  entitlements: entitlementsSchema,
  'boost-started': boostStartedSchema,
  'gifs-page': gifPageSchema,
  referral: referralInfoSchema,
  'social-profile': socialProfileSchema,
  'social-map': socialMapSchema,
  'social-people-page': socialPeoplePageSchema,
  'social-waves-page': socialWavesPageSchema,
  'social-wave-result': socialWaveResultSchema,
  'social-plans-page': socialPlansPageSchema,
  'social-plans-mine': socialMyPlansSchema,
  'social-plan': socialPlanAnswerSchema,
  'social-plan-request-result': socialPlanRequestResultSchema,
  'social-plan-requests': socialPlanRequestsSchema,
  'social-plan-decision': socialPlanDecisionResultSchema,
  'support-tickets-page': supportTicketsPageSchema,
  'support-ticket-body': supportTicketBodySchema,
  'support-messages-page': supportMessagesPageSchema,
  'support-message-body': supportMessageBodySchema,
  /** `GET /v1/help?store=&locale=`: two topics, three articles. */
  help: helpDocumentSchema,

  // system
  /** `GET /v1/devices/current/news`: a match, a message and a call still ringing. */
  news: newsSchema,
  'news-token': newsTokenSchema,
} as const satisfies Record<string, z.ZodType>;

export type ResponseFixtureName = keyof typeof responseSchemas;

/**
 * Request bodies whose shape the app builds itself and both sides pin, by the
 * name of their example in `fixtures/requests/<name>.json`. The contract
 * tests validate every example strictly (the server side); the app encodes
 * its own body and compares it with the same file (the Android side).
 */
export const requestSchemas = {
  'google-link': googleLinkRequestSchema,
  'announcement-event': announcementEventBodySchema,
  'campaign-opened': campaignOpenedBodySchema,
  'hide-contact': hideContactRequestSchema,
  'referral-claim': referralClaimBodySchema,
  /** `PUT /v1/me/opener`. */
  opener: openerRequestSchema,
  'social-profile': socialProfileBodySchema,
  'social-wave': socialWaveBodySchema,
  'social-plan': socialPlanBodySchema,
  'social-plan-request': socialPlanRequestBodySchema,
  'social-plan-decision': socialPlanDecisionBodySchema,
  'chat-media-upload': chatMediaUploadSchema,
  'chat-media-upload-image': chatMediaUploadSchema,
  'send-voice': sendMessageSchema,
  'send-image': sendMessageSchema,
  'send-view-once': sendMessageSchema,
  /** `POST /v1/events/crash`: a crash with a cause, in a build whose names are shrunk. */
  'crash-report': crashReportBodySchema,
} as const satisfies Record<string, z.ZodType>;

export type RequestFixtureName = keyof typeof requestSchemas;
