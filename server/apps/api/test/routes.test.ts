import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiApp } from '../src/app.js';
import { testApp } from './support.js';

/**
 * The route registry of the whole API as it is built for production: every
 * route of the milestone is there exactly once (Fastify refuses a second
 * registration of a method and path, so building the app proves it), no
 * stand-in or forgotten route is left, every route declares its statement
 * budget, and every JSON answer declares its schema (which is what the "no
 * raw user id" check reads).
 */

type Operation = { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> };
type OpenApi = { paths: Record<string, Record<string, Operation>> };

/** Method, path (OpenAPI form) and the status of the success answer; `null`: no body. */
const ROUTES: [method: string, path: string, success: string, body: boolean][] = [
  ['GET', '/healthz', '200', true],
  ['GET', '/readyz', '200', true],
  ['POST', '/v1/events/crash', '204', false],
  // §3.2
  ['GET', '/v1/config', '200', true],
  // §3.3
  ['POST', '/v1/auth/otp/start', '200', true],
  ['POST', '/v1/auth/otp/verify', '200', true],
  ['POST', '/v1/auth/google/nonce', '200', true],
  ['POST', '/v1/auth/google', '200', true],
  ['POST', '/v1/auth/refresh', '200', true],
  ['POST', '/v1/auth/logout', '204', false],
  ['POST', '/v1/me/phone/start', '200', true],
  ['POST', '/v1/me/phone/verify', '204', false],
  ['GET', '/v1/me/sign-in', '200', true],
  ['GET', '/v1/me/sessions', '200', true],
  ['DELETE', '/v1/me/sessions/{sessionId}', '204', false],
  ['POST', '/v1/me/google', '204', false],
  ['DELETE', '/v1/me/google', '204', false],
  // §3.4
  ['GET', '/v1/me', '200', true],
  ['PUT', '/v1/me/basics', '200', true],
  ['GET', '/v1/me/consents', '200', true],
  ['PUT', '/v1/me/consents/{kind}', '200', true],
  ['PATCH', '/v1/me/profile', '200', true],
  ['POST', '/v1/me/prompts/voice', '201', true],
  ['PATCH', '/v1/me/preferences', '200', true],
  ['GET', '/v1/me/settings', '200', true],
  ['PATCH', '/v1/me/settings', '200', true],
  ['PATCH', '/v1/me/notifications', '200', true],
  ['PUT', '/v1/me/location', '200', true],
  ['PUT', '/v1/me/travel', '200', true],
  ['DELETE', '/v1/me/travel', '200', true],
  ['GET', '/v1/cities', '200', true],
  ['POST', '/v1/me/photos', '201', true],
  ['POST', '/v1/me/photos/{photoId}/complete', '202', true],
  ['PUT', '/v1/me/photos/order', '200', true],
  ['DELETE', '/v1/me/photos/{photoId}', '204', false],
  ['POST', '/v1/me/video', '201', true],
  ['POST', '/v1/me/video/{videoId}/complete', '202', true],
  ['DELETE', '/v1/me/video', '204', false],
  ['GET', '/v1/me/verification', '200', true],
  ['POST', '/v1/me/verification', '201', true],
  ['POST', '/v1/me/verification/{checkId}/upload', '201', true],
  ['POST', '/v1/me/verification/{checkId}/submit', '202', true],
  // §3.5
  ['PUT', '/v1/devices/current', '204', false],
  ['GET', '/v1/devices/current/news', '200', true],
  ['POST', '/v1/devices/current/news/token', '200', true],
  // §3.6
  ['GET', '/v1/deck', '200', true],
  ['GET', '/v1/explore', '200', true],
  ['GET', '/v1/explore/{tab}', '200', true],
  ['POST', '/v1/swipes', '200', true],
  // §3.7 and §3.4 (a profile opened from a list)
  ['GET', '/v1/likes', '200', true],
  ['GET', '/v1/likes/second-look', '200', true],
  ['GET', '/v1/views', '200', true],
  ['GET', '/v1/profiles/{publicUid}', '200', true],
  // §3.8 (the list and the unmatch; messages are W4)
  ['GET', '/v1/conversations', '200', true],
  ['DELETE', '/v1/conversations/{id}', '204', false],
  ['GET', '/v1/conversations/{id}/presence', '200', true],
  ['GET', '/v1/conversations/{id}/messages', '200', true],
  ['POST', '/v1/conversations/{id}/messages', '201', true],
  ['POST', '/v1/conversations/{id}/receipts', '204', false],
  ['POST', '/v1/conversations/{id}/typing', '204', false],
  ['POST', '/v1/conversations/{id}/media', '201', true],
  ['GET', '/v1/conversations/{id}/media/{mediaId}', '200', true],
  ['POST', '/v1/conversations/{id}/media/{mediaId}/open', '200', true],
  ['PATCH', '/v1/conversations/{id}', '200', true],
  // §3.18.4
  ['GET', '/v1/gifs', '200', true],
  ['GET', '/gif/{id}/{variant}', '200', false],
  // §3.9
  ['POST', '/v1/message-requests', '201', true],
  ['GET', '/v1/message-requests', '200', true],
  ['POST', '/v1/message-requests/{id}/messages', '201', true],
  ['POST', '/v1/message-requests/{id}/accept', '201', true],
  ['POST', '/v1/message-requests/{id}/decline', '204', false],
  ['DELETE', '/v1/message-requests/{id}', '204', false],
  // The opening question: the account's own, and somebody else's.
  ['GET', '/v1/me/opener', '200', true],
  ['PUT', '/v1/me/opener', '200', true],
  ['DELETE', '/v1/me/opener', '204', false],
  ['GET', '/v1/profiles/{publicUid}/opener', '200', true],
  // §3.11 (reads and appeals; the API name of the actions is "moderation")
  ['GET', '/v1/me/moderation', '200', true],
  ['POST', '/v1/appeals', '201', true],
  ['GET', '/v1/support/tickets', '200', true],
  ['POST', '/v1/support/tickets', '201', true],
  ['GET', '/v1/support/tickets/{id}/messages', '200', true],
  ['POST', '/v1/support/tickets/{id}/messages', '201', true],
  ['POST', '/v1/support/tickets/{id}/close', '200', true],
  // §3.11 (blocks and reports)
  ['POST', '/v1/blocks', '204', false],
  ['GET', '/v1/blocks', '200', true],
  ['DELETE', '/v1/blocks/{target}', '204', false],
  ['POST', '/v1/reports', '202', true],
  ['GET', '/v1/me/reports', '200', true],
  // Hidden from people I know
  ['GET', '/v1/me/hidden-contacts', '200', true],
  ['POST', '/v1/me/hidden-contacts', '200', true],
  ['DELETE', '/v1/me/hidden-contacts/{id}', '204', false],
  ['DELETE', '/v1/me/hidden-contacts', '204', false],
  // §3.13
  ['POST', '/v1/realtime/token', '200', true],
  // §3.14
  ['GET', '/v1/me/deletion/preflight', '200', true],
  ['POST', '/v1/me/deletion', '202', true],
  ['POST', '/v1/me/restore', '200', true],
  ['POST', '/v1/public/account-deletion/start', '202', true],
  ['POST', '/v1/public/account-deletion/confirm', '202', true],
  ['POST', '/v1/public/account-deletion/google', '202', true],
  // §3.15 (the data export)
  ['POST', '/v1/me/export', '202', true],
  ['GET', '/v1/me/export', '200', true],
  // §3.10 (calls), §3.16 (the LiveKit webhook), §3.17 (the admin RTC settings)
  ['POST', '/v1/calls', '201', true],
  ['GET', '/v1/calls/{id}', '200', true],
  ['POST', '/v1/calls/{id}/rang', '204', false],
  ['POST', '/v1/calls/{id}/accept', '200', true],
  ['POST', '/v1/calls/{id}/decline', '200', true],
  ['POST', '/v1/calls/{id}/cancel', '200', true],
  ['POST', '/v1/calls/{id}/end', '200', true],
  ['POST', '/v1/calls/{id}/token', '200', true],
  ['POST', '/v1/webhooks/livekit', '200', true],
  ['GET', '/v1/admin/providers/cdn', '200', true],
  ['PUT', '/v1/admin/providers/cdn', '200', true],
  ['POST', '/v1/admin/providers/cdn/check', '200', true],
  ['GET', '/v1/admin/providers/media', '200', true],
  ['POST', '/v1/admin/providers/media/backup', '200', true],
  ['PUT', '/v1/admin/providers/media/{vendor}', '200', true],
  ['POST', '/v1/admin/providers/media/{vendor}/check', '200', true],
  ['POST', '/v1/admin/providers/media/{vendor}/state', '200', true],
  ['GET', '/v1/admin/providers/rtc', '200', true],
  ['PUT', '/v1/admin/providers/rtc', '200', true],
  // §3.12 (the store core; the RTDN webhook is Google Play's own)
  ['GET', '/v1/store/products', '200', true],
  ['POST', '/v1/store/play/purchases', '200', true],
  ['POST', '/v1/store/bazaar/purchases', '200', true],
  ['POST', '/v1/store/restore', '200', true],
  ['GET', '/v1/me/entitlements', '200', true],
  ['POST', '/v1/boosts', '201', true],
  // §3.16 (Google Play's real-time developer notifications)
  ['POST', '/v1/webhooks/play/rtdn', '204', false],
  // The signed origins document and its hosts in the admin panel
  ['GET', '/v1/origins', '200', true],
  ['GET', '/v1/admin/origins', '200', true],
  ['PUT', '/v1/admin/origins', '200', true],
  // §3.17 admin sign-in, the signed-in admin, admin accounts and roles
  ['POST', '/v1/admin/auth/login', '200', true],
  ['POST', '/v1/admin/auth/totp/enroll', '200', true],
  ['POST', '/v1/admin/auth/totp/confirm', '200', true],
  ['POST', '/v1/admin/auth/totp', '200', true],
  ['POST', '/v1/admin/auth/passkey/options', '200', true],
  ['POST', '/v1/admin/auth/passkey', '200', true],
  ['POST', '/v1/admin/auth/confirm', '200', true],
  ['POST', '/v1/admin/auth/confirm/passkey/options', '200', true],
  ['POST', '/v1/admin/auth/confirm/passkey', '200', true],
  ['POST', '/v1/admin/auth/refresh', '200', true],
  ['POST', '/v1/admin/auth/logout', '204', false],
  ['GET', '/v1/admin/me', '200', true],
  ['GET', '/v1/admin/me/sessions', '200', true],
  ['DELETE', '/v1/admin/me/sessions/{id}', '204', false],
  ['PUT', '/v1/admin/me/password', '204', false],
  ['GET', '/v1/admin/me/passkeys', '200', true],
  ['POST', '/v1/admin/me/passkeys/options', '200', true],
  ['POST', '/v1/admin/me/passkeys', '201', true],
  ['PATCH', '/v1/admin/me/passkeys/{id}', '200', true],
  ['DELETE', '/v1/admin/me/passkeys/{id}', '204', false],
  ['GET', '/v1/admin/admins', '200', true],
  ['POST', '/v1/admin/admins', '201', true],
  ['PATCH', '/v1/admin/admins/{id}', '200', true],
  ['POST', '/v1/admin/admins/{id}/disable', '200', true],
  ['POST', '/v1/admin/admins/{id}/enable', '200', true],
  ['POST', '/v1/admin/admins/{id}/reset-totp', '200', true],
  ['DELETE', '/v1/admin/admins/{id}/passkeys', '204', false],
  ['POST', '/v1/admin/admins/{id}/reset-password', '200', true],
  ['GET', '/v1/admin/roles', '200', true],
  // §3.17 plans and store products
  ['GET', '/v1/admin/plans', '200', true],
  ['GET', '/v1/admin/plans/{key}', '200', true],
  ['POST', '/v1/admin/plans', '201', true],
  ['PATCH', '/v1/admin/plans/{key}', '200', true],
  ['POST', '/v1/admin/plans/{key}/successor', '201', true],
  ['POST', '/v1/admin/plans/{key}/archive', '200', true],
  ['POST', '/v1/admin/plans/{key}/unarchive', '200', true],
  ['PUT', '/v1/admin/plan-ranks', '200', true],
  ['GET', '/v1/admin/store-products', '200', true],
  ['POST', '/v1/admin/store-products', '201', true],
  ['PATCH', '/v1/admin/store-products/{id}', '200', true],
  ['POST', '/v1/admin/store-products/{id}/activate', '200', true],
  ['POST', '/v1/admin/store-products/{id}/deactivate', '200', true],
  // The visual templates: the default and the ones offered
  ['GET', '/v1/admin/appearance', '200', true],
  ['PUT', '/v1/admin/appearance', '200', true],
  // §3.17 people: list, search, the user page and its tabs, sensitive views, actions, text decisions
  ['GET', '/v1/admin/users', '200', true],
  ['POST', '/v1/admin/users/search', '200', true],
  ['GET', '/v1/admin/users/cities', '200', true],
  ['GET', '/v1/admin/users/{id}', '200', true],
  ['GET', '/v1/admin/users/{id}/photos', '200', true],
  ['GET', '/v1/admin/users/{id}/video', '200', true],
  ['GET', '/v1/admin/users/{id}/reports', '200', true],
  ['GET', '/v1/admin/users/{id}/moderation', '200', true],
  ['GET', '/v1/admin/users/{id}/purchases', '200', true],
  ['GET', '/v1/admin/users/{id}/wallet', '200', true],
  ['GET', '/v1/admin/users/{id}/devices', '200', true],
  ['GET', '/v1/admin/users/{id}/sessions', '200', true],
  ['GET', '/v1/admin/users/{id}/consents', '200', true],
  ['GET', '/v1/admin/users/{id}/stats', '200', true],
  ['GET', '/v1/admin/users/{id}/details', '200', true],
  ['GET', '/v1/admin/users/{id}/audit', '200', true],
  ['GET', '/v1/admin/users/{id}/chats', '200', true],
  ['GET', '/v1/admin/users/{id}/chats/{conversationId}', '200', true],
  ['GET', '/v1/admin/users/{id}/chats/{conversationId}/media/{messageId}', '200', false],
  ['GET', '/v1/admin/users/{id}/chat-requests', '200', true],
  ['GET', '/v1/admin/users/{id}/chats/pass', '200', true],
  ['POST', '/v1/admin/users/{id}/chats/pass', '201', true],
  ['POST', '/v1/admin/users/{id}/reveal-phone', '200', true],
  ['POST', '/v1/admin/users/{id}/test-account', '200', true],
  ['POST', '/v1/admin/users/{id}/warn', '200', true],
  ['POST', '/v1/admin/users/{id}/suspend', '200', true],
  ['POST', '/v1/admin/users/{id}/ban', '200', true],
  ['POST', '/v1/admin/users/{id}/shadowban', '200', true],
  ['POST', '/v1/admin/users/{id}/lift', '200', true],
  ['POST', '/v1/admin/users/{id}/revoke-sessions', '200', true],
  ['POST', '/v1/admin/users/{id}/delete', '200', true],
  ['PATCH', '/v1/admin/users/{id}/profile', '200', true],
  ['PATCH', '/v1/admin/users/{id}/basics', '200', true],
  ['POST', '/v1/admin/users/{id}/links/clear', '200', true],
  ['POST', '/v1/admin/users/{id}/verified/revoke', '200', true],
  ['POST', '/v1/admin/users/{id}/export', '202', true],
  ['GET', '/v1/admin/users/{id}/export', '200', true],
  // The same action on several people at once
  ['POST', '/v1/admin/users/bulk/warn', '200', true],
  ['POST', '/v1/admin/users/bulk/suspend', '200', true],
  ['POST', '/v1/admin/users/bulk/ban', '200', true],
  ['POST', '/v1/admin/users/bulk/shadowban', '200', true],
  ['POST', '/v1/admin/users/bulk/revoke-sessions', '200', true],
  ['POST', '/v1/admin/users/bulk/gift', '200', true],
  ['POST', '/v1/admin/moderation/texts/{id}/approve', '200', true],
  ['POST', '/v1/admin/moderation/texts/{id}/reject', '200', true],
  ['GET', '/v1/admin/moderation/reasons', '200', true],
  // §3.17 moderation: the photo and text queues, reports, legal holds, appeals
  ['GET', '/v1/admin/moderation/texts', '200', true],
  ['GET', '/v1/admin/moderation/photos', '200', true],
  ['POST', '/v1/admin/moderation/photos/{id}/approve', '200', true],
  ['POST', '/v1/admin/moderation/photos/{id}/reject', '200', true],
  ['GET', '/v1/admin/moderation/videos', '200', true],
  ['POST', '/v1/admin/moderation/videos/{id}/approve', '200', true],
  ['POST', '/v1/admin/moderation/videos/{id}/reject', '200', true],
  ['GET', '/v1/admin/moderation/faces', '200', true],
  ['POST', '/v1/admin/moderation/faces/{id}/clip', '200', false],
  ['POST', '/v1/admin/moderation/faces/{id}/approve', '200', true],
  ['POST', '/v1/admin/moderation/faces/{id}/reject', '200', true],
  ['GET', '/v1/admin/moderation/people', '200', true],
  ['POST', '/v1/admin/moderation/people/{id}/decide', '200', true],
  ['GET', '/v1/admin/reports', '200', true],
  ['GET', '/v1/admin/reports/{id}', '200', true],
  ['POST', '/v1/admin/reports/{id}/evidence', '200', true],
  ['POST', '/v1/admin/reports/{id}/evidence/{messageId}/recording', '200', false],
  ['POST', '/v1/admin/reports/{id}/evidence/{messageId}/photo', '200', false],
  ['POST', '/v1/admin/reports/{id}/assign', '200', true],
  ['POST', '/v1/admin/reports/{id}/resolve', '200', true],
  ['POST', '/v1/admin/reports/{id}/dismiss', '200', true],
  ['POST', '/v1/admin/reports/{id}/penalty', '200', true],
  ['POST', '/v1/admin/reports/{id}/hold-and-file', '200', true],
  ['GET', '/v1/admin/holds', '200', true],
  ['POST', '/v1/admin/holds', '201', true],
  ['POST', '/v1/admin/holds/{id}/release', '200', true],
  ['GET', '/v1/admin/appeals', '200', true],
  ['POST', '/v1/admin/appeals/{id}/uphold', '200', true],
  ['POST', '/v1/admin/appeals/{id}/overturn', '200', true],
  // W7d rules: banned terms, device bans, the audit log
  ['GET', '/v1/admin/banned-terms', '200', true],
  ['POST', '/v1/admin/banned-terms', '201', true],
  ['PATCH', '/v1/admin/banned-terms/{id}', '200', true],
  ['DELETE', '/v1/admin/banned-terms/{id}', '204', false],
  ['POST', '/v1/admin/terms/starter', '200', true],
  ['GET', '/v1/admin/device-bans', '200', true],
  ['POST', '/v1/admin/device-bans/search', '200', true],
  ['POST', '/v1/admin/device-bans', '201', true],
  ['DELETE', '/v1/admin/device-bans/{id}', '204', false],
  ['POST', '/v1/admin/device-bans/open', '200', true],
  ['GET', '/v1/admin/audit', '200', true],
  ['GET', '/v1/admin/audit/admins', '200', true],
  ['POST', '/v1/admin/audit/export', '200', false],

  // dashboard
  ['GET', '/v1/admin/stats/live', '200', true],
  ['GET', '/v1/admin/stats/daily', '200', true],
  ['GET', '/v1/admin/stats/retention', '200', true],
  ['GET', '/v1/admin/stats/funnel', '200', true],
  ['GET', '/v1/admin/stats/places', '200', true],
  ['GET', '/v1/admin/stats/revenue', '200', true],
  ['GET', '/v1/admin/stats/conversion', '200', true],
  ['GET', '/v1/admin/stats/sources', '200', true],
  ['GET', '/v1/admin/stats/ltv', '200', true],
  ['GET', '/v1/admin/stats/arppu', '200', true],
  ['GET', '/v1/admin/stats/renewals', '200', true],
  ['GET', '/v1/admin/stats/moderation', '200', true],

  // content
  ['GET', '/v1/admin/fields', '200', true],
  ['POST', '/v1/admin/fields', '201', true],
  ['PATCH', '/v1/admin/fields/{id}', '200', true],
  ['PUT', '/v1/admin/fields/order', '200', true],
  ['POST', '/v1/admin/fields/resync', '202', true],
  ['POST', '/v1/admin/fields/starter', '200', true],
  ['GET', '/v1/admin/fields/{id}/impact', '200', true],
  ['GET', '/v1/admin/prompts', '200', true],
  ['POST', '/v1/admin/prompts', '201', true],
  ['PATCH', '/v1/admin/prompts/{id}', '200', true],
  ['PUT', '/v1/admin/prompts/order', '200', true],
  ['GET', '/v1/admin/prompts/{id}/impact', '200', true],
  ['GET', '/v1/admin/i18n', '200', true],
  ['PUT', '/v1/admin/i18n/{locale}/{key}', '200', true],
  ['DELETE', '/v1/admin/i18n/{locale}/{key}', '204', false],
  ['GET', '/v1/admin/i18n/{locale}/{key}/history', '200', true],

  // revenue
  ['GET', '/v1/admin/purchases', '200', true],
  ['POST', '/v1/admin/purchases/search', '200', true],
  ['GET', '/v1/admin/purchases/{id}', '200', true],
  ['GET', '/v1/admin/purchases/{id}/events', '200', true],
  ['POST', '/v1/admin/purchases/{id}/recheck', '200', true],
  ['POST', '/v1/admin/purchases/{id}/cancel', '200', true],
  ['POST', '/v1/admin/purchases/{id}/refund', '200', true],
  ['POST', '/v1/admin/purchases/{id}/revoke', '200', true],
  ['GET', '/v1/admin/grants', '200', true],
  ['POST', '/v1/admin/grants', '201', true],
  ['DELETE', '/v1/admin/grants/{id}', '200', true],
  ['POST', '/v1/admin/users/{id}/wallet-adjust', '201', true],
  ['POST', '/v1/admin/users/{id}/gift', '201', true],
  ['GET', '/v1/admin/gifts/preview', '200', true],
  ['POST', '/v1/admin/gifts', '201', true],
  ['GET', '/v1/admin/gifts', '200', true],
  ['POST', '/v1/admin/gifts/{id}/stop', '200', true],
  ['GET', '/v1/admin/wallet-adjustments', '200', true],

  // growth
  ['GET', '/v1/admin/campaigns', '200', true],
  ['GET', '/v1/admin/campaigns/{id}', '200', true],
  ['POST', '/v1/admin/campaigns', '201', true],
  ['PATCH', '/v1/admin/campaigns/{id}', '200', true],
  ['GET', '/v1/admin/campaigns/{id}/audience', '200', true],
  ['POST', '/v1/admin/campaigns/{id}/schedule', '200', true],
  ['POST', '/v1/admin/campaigns/{id}/cancel', '200', true],
  ['POST', '/v1/admin/campaigns/{id}/resume', '200', true],
  ['POST', '/v1/admin/campaigns/{id}/test', '202', true],
  ['GET', '/v1/admin/campaign-settings', '200', true],
  ['PUT', '/v1/admin/campaign-settings', '200', true],
  ['GET', '/v1/admin/cities', '200', true],
  ['GET', '/v1/admin/cities/{id}/nearby', '200', true],
  ['GET', '/v1/admin/flags', '200', true],
  ['PUT', '/v1/admin/flags/{key}', '200', true],
  ['DELETE', '/v1/admin/flags/{key}', '204', false],
  ['GET', '/v1/admin/deck', '200', true],
  ['PUT', '/v1/admin/deck', '200', true],
  ['POST', '/v1/admin/deck/preview', '202', true],
  ['GET', '/v1/admin/deck/preview/{previewId}', '200', true],
  ['POST', '/v1/campaigns/{id}/opened', '204', false],
  ['GET', '/v1/admin/announcements', '200', true],
  ['GET', '/v1/admin/announcements/{id}', '200', true],
  ['POST', '/v1/admin/announcements', '201', true],
  ['PATCH', '/v1/admin/announcements/{id}', '200', true],
  ['POST', '/v1/admin/announcements/{id}/publish', '200', true],
  ['POST', '/v1/admin/announcements/{id}/end', '200', true],
  ['DELETE', '/v1/admin/announcements/{id}', '204', false],
  ['POST', '/v1/announcements/{id}/events', '204', false],
  // The help page: the public document and the panel's articles.
  ['GET', '/v1/help', '200', true],
  ['GET', '/v1/admin/help', '200', true],
  ['GET', '/v1/admin/help/{id}', '200', true],
  ['POST', '/v1/admin/help', '201', true],
  ['PATCH', '/v1/admin/help/{id}', '200', true],
  ['POST', '/v1/admin/help/{id}/publish', '200', true],
  ['POST', '/v1/admin/help/{id}/unpublish', '200', true],
  ['POST', '/v1/admin/help/order', '200', true],
  ['DELETE', '/v1/admin/help/{id}', '204', false],
  // The panel's pictures for the app: the file for phones and the library.
  ['GET', '/v1/pictures/{file}', '200', false],
  ['GET', '/v1/admin/pictures', '200', true],
  ['POST', '/v1/admin/pictures', '201', true],
  ['PATCH', '/v1/admin/pictures/{id}', '200', true],
  ['DELETE', '/v1/admin/pictures/{id}', '204', false],
  ['GET', '/v1/me/referral', '200', true],
  ['POST', '/v1/me/referral/claim', '204', false],
  ['GET', '/v1/admin/referrals/settings', '200', true],
  ['PUT', '/v1/admin/referrals/settings', '200', true],
  ['GET', '/v1/admin/referrals/stats', '200', true],
  ['GET', '/v1/admin/users/{id}/referral', '200', true],
  ['GET', '/v1/me/social', '200', true],
  ['PUT', '/v1/me/social', '200', true],
  ['GET', '/v1/social/map', '200', true],
  ['GET', '/v1/social/people', '200', true],
  ['POST', '/v1/social/waves', '200', true],
  ['GET', '/v1/social/waves', '200', true],
  ['DELETE', '/v1/social/waves/{publicId}', '204', false],
  ['GET', '/v1/admin/social/settings', '200', true],
  ['PUT', '/v1/admin/social/settings', '200', true],
  ['GET', '/v1/admin/social/stats', '200', true],
  ['GET', '/v1/admin/users/{id}/social', '200', true],
  ['POST', '/v1/admin/users/{id}/social/clear-line', '200', true],
  ['GET', '/v1/social/plans', '200', true],
  ['POST', '/v1/social/plans', '201', true],
  ['GET', '/v1/social/plans/mine', '200', true],
  ['DELETE', '/v1/social/plans/{id}', '204', false],
  ['POST', '/v1/social/plans/{id}/requests', '200', true],
  ['DELETE', '/v1/social/plans/{id}/requests', '204', false],
  ['GET', '/v1/social/plans/{id}/requests', '200', true],
  ['POST', '/v1/social/plans/{id}/requests/{publicId}', '200', true],
  ['POST', '/v1/admin/users/{id}/social/plans/{planId}/remove', '200', true],

  // app
  ['GET', '/v1/admin/config', '200', true],
  ['PUT', '/v1/admin/config/{key}', '200', true],
  ['GET', '/v1/admin/controls', '200', true],
  ['PUT', '/v1/admin/controls', '200', true],
  ['POST', '/v1/admin/controls/mend', '200', true],
  ['GET', '/v1/admin/brakes', '200', true],
  ['POST', '/v1/admin/brakes/close', '200', true],
  ['POST', '/v1/admin/brakes/open', '200', true],
  ['GET', '/v1/admin/changes', '200', true],
  ['POST', '/v1/admin/changes/{id}/undo', '200', true],
  ['GET', '/v1/admin/brand', '200', true],
  ['PUT', '/v1/admin/brand', '200', true],
  ['GET', '/v1/admin/providers', '200', true],
  ['PUT', '/v1/admin/providers/{kind}', '200', true],
  ['DELETE', '/v1/admin/providers/{kind}', '200', true],
  ['GET', '/v1/admin/review-accounts', '200', true],
  ['POST', '/v1/admin/review-accounts', '200', true],
  ['DELETE', '/v1/admin/review-accounts/{id}', '200', true],
  ['GET', '/v1/admin/moderation/profiles', '200', true],
  ['POST', '/v1/admin/users/{id}/approve', '200', true],
  ['POST', '/v1/admin/users/{id}/needs-changes', '200', true],
  ['POST', '/v1/admin/users/{id}/reject', '200', true],
  ['POST', '/v1/me/review/resubmit', '200', true],
  ['GET', '/v1/admin/storage', '200', true],
  ['POST', '/v1/admin/storage/members', '201', true],
  ['PUT', '/v1/admin/storage/members/{id}', '200', true],
  ['POST', '/v1/admin/storage/members/{id}/test', '202', true],
  ['PUT', '/v1/admin/storage/members/{id}/state', '200', true],
  ['PUT', '/v1/admin/storage/members/{id}/backups', '200', true],
  ['POST', '/v1/admin/storage/members/{id}/resync', '202', true],
  ['POST', '/v1/admin/storage/members/{id}/remove', '200', true],
  ['POST', '/v1/admin/storage/members/{id}/mark', '200', true],

  // support
  ['GET', '/v1/admin/tickets', '200', true],
  ['POST', '/v1/admin/tickets/search', '200', true],
  ['GET', '/v1/admin/tickets/{id}', '200', true],
  ['PATCH', '/v1/admin/tickets/{id}', '200', true],
  ['GET', '/v1/admin/tickets/{id}/messages', '200', true],
  ['POST', '/v1/admin/tickets/{id}/messages', '201', true],
  ['GET', '/v1/admin/users/{id}/tickets', '200', true],
  ['POST', '/v1/admin/users/{id}/tickets', '201', true],
  ['GET', '/v1/admin/support/settings', '200', true],
  ['PUT', '/v1/admin/support/settings', '200', true],
  ['GET', '/v1/admin/support/replies', '200', true],
  ['POST', '/v1/admin/support/replies', '201', true],
  ['PUT', '/v1/admin/support/replies/order', '200', true],
  ['PATCH', '/v1/admin/support/replies/{id}', '200', true],
  ['DELETE', '/v1/admin/support/replies/{id}', '204', false],
  ['GET', '/v1/admin/support/tags', '200', true],
  ['POST', '/v1/admin/support/tags', '201', true],
  ['PATCH', '/v1/admin/support/tags/{id}', '200', true],
  ['GET', '/v1/admin/support/agents', '200', true],

  // system
  ['GET', '/v1/admin/system/health', '200', true],
  ['GET', '/v1/admin/system/news', '200', true],
  ['GET', '/v1/admin/system/queues', '200', true],
  ['GET', '/v1/admin/system/streams', '200', true],
  ['GET', '/v1/admin/system/streams/{stream}/dead-letters', '200', true],
  ['GET', '/v1/admin/system/partitions', '200', true],
  ['GET', '/v1/admin/system/backups', '200', true],
  ['GET', '/v1/admin/system/alerts', '200', true],
  ['POST', '/v1/admin/system/alerts/mute', '200', true],
  ['POST', '/v1/admin/system/alerts/test', '200', true],
  ['POST', '/v1/admin/system/dead-letters/delete', '200', true],
  ['POST', '/v1/admin/system/jobs/retry', '200', true],
  ['POST', '/v1/admin/system/jobs/remove', '200', true],
  ['POST', '/v1/admin/system/tasks/run', '200', true],
  ['GET', '/v1/admin/roles/holders', '200', true],
  ['PUT', '/v1/admin/roles/{key}/permissions', '200', true],
  ['GET', '/v1/admin/system/crashes', '200', true],
  ['GET', '/v1/admin/system/crashes/{id}', '200', true],
  ['PUT', '/v1/admin/system/crashes/{id}/solved', '200', true],
];

describe('the route registry', () => {
  let app: ApiApp;
  let doc: OpenApi;

  beforeAll(async () => {
    app = await testApp();
    await app.ready();
    doc = (await app.inject({ method: 'GET', url: '/openapi.json' })).json();
  });
  afterAll(async () => {
    await app?.close();
  });

  const registered = () =>
    Object.entries(doc.paths)
      .flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`))
      .sort();

  it('holds every route of the milestone, once, and nothing else', () => {
    const expected = ROUTES.map(([method, path]) => `${method} ${path}`).sort();
    expect(new Set(expected).size).toBe(expected.length);
    expect(registered()).toEqual(expected);
    for (const [method, path] of ROUTES) {
      const url = path.replace(/\{(\w+)\}/g, ':$1');
      expect(app.hasRoute({ method, url }), `${method} ${path}`).toBe(true);
    }
    // The document itself is served too, outside the published paths.
    expect(app.hasRoute({ method: 'GET', url: '/openapi.json' })).toBe(true);
  });

  it('gives every route a statement budget', () => {
    expect(app.routesWithoutBudget()).toEqual([]);
  });

  it('takes a left-out body wherever the body is optional (nullish, never a bare optional: Fastify validates no body as null)', () => {
    expect(app.routesWithUndefinedOnlyBody()).toEqual([]);
  });

  it('declares the schema of every JSON answer, and no body where there is none', () => {
    for (const [method, path, status, body] of ROUTES) {
      const responses = doc.paths[path]?.[method.toLowerCase()]?.responses ?? {};
      const schema = responses[status]?.content?.['application/json']?.schema;
      if (body) expect(schema, `${method} ${path} ${status}`).toBeDefined();
      else expect(schema, `${method} ${path} ${status}`).toBeUndefined();
    }
  });

  it('answers an unknown /v1 route with 404, not with a stand-in', async () => {
    for (const url of ['/v1/likes/nope', '/v1/matches', '/v1/test']) {
      const res = await app.inject({ method: 'GET', url, headers: { 'x-client': 'play/120' } });
      expect(res.statusCode, url).toBe(404);
    }
  });
});
