import type { MediaBackupAction, MediaHomeAction, AdminBrand, AdminConfigItem, AdminConfigKey, AdminConfigList, AdminProvider, AdminProviders, AdminReviewAccountList, MediaCdnCheckResult, MediaCdnProvider, MediaCdnPut, MediaCdnView, MediaHomeCheckResult, MediaHomePut, MediaHomeVendor, MediaHomesView, MediaRemoteVendor, RtcSettingsView } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from './api';
import { queryClient } from './queries';

/**
 * The app area's reads: the app settings (`/v1/admin/config`), the brand,
 * the providers, the calls network and the review numbers. Each read carries a version; a save
 * names the version its form was built from, and its answer replaces what
 * the page holds (the card or dialog then starts again from it).
 */

/** The settings `/app/config` edits (the SMS routing lives on the providers page). */
export const CONFIG_PAGE_KEYS = [
  'app.min_version',
  'app.maintenance',
  'onboarding.waitlist',
  'signup.countries',
  'calls.enabled',
  'chat.gif',
  'chat.view_once_days',
  'chat.nudge',
  'deck.quick_pass_ms',
  'profile.face_check',
  'profile.links',
  'limits.rates',
  'safety.hide',
  'legal.versions',
  'safety.child_safety_contact',
  'safety.emergency',
  'spam',
  'retention.deleted_account_days',
  'retention.message_requests_days',
  'retention.unsent_body_hours',
  'retention.report_evidence_days',
  'retention.unmatched_messages_days',
  'retention.support_closed_days',
  // system
  'crash.reports',
  'news.settings',
] as const satisfies readonly AdminConfigKey[];

export const ROUTING_KEY = 'auth.sms_routing' satisfies AdminConfigKey;
export const EXPLORE_KEY = 'explore.tabs' satisfies AdminConfigKey;
export const COLLECTIONS_KEY = 'explore.collections' satisfies AdminConfigKey;
export const PROFILE_VIDEO_KEY = 'profile.video' satisfies AdminConfigKey;
export const OPENER_KEY = 'profile.opener' satisfies AdminConfigKey;
export const OPENER_IDEAS_KEY = 'profile.opener_ideas' satisfies AdminConfigKey;
export const PHOTO_RULES_KEY = 'photos.rules' satisfies AdminConfigKey;

export const appKeys = {
  config: ['app', 'config'] as const,
  routing: ['app', 'routing'] as const,
  brand: ['app', 'brand'] as const,
  providers: ['app', 'providers'] as const,
  rtc: ['app', 'rtc'] as const,
  cdn: ['app', 'cdn'] as const,
  media: ['app', 'media'] as const,
  reviewAccounts: ['app', 'reviewAccounts'] as const,
  explore: ['content', 'explore'] as const,
  collections: ['content', 'collections'] as const,
  profileVideo: ['content', 'profileVideo'] as const,
  opener: ['content', 'opener'] as const,
  photoRules: ['content', 'photoRules'] as const,
};

function readConfig(keys: readonly AdminConfigKey[], signal: AbortSignal) {
  return apiRequest<AdminConfigList>(`/v1/admin/config?keys=${keys.map(encodeURIComponent).join(',')}`, { signal });
}

export function useAppConfig() {
  return useQuery({
    queryKey: appKeys.config,
    queryFn: ({ signal }) => readConfig(CONFIG_PAGE_KEYS, signal),
  });
}

/** The Explore tabs (read with `config.read`, written with `content.write`). */
export function useExploreTabs() {
  return useQuery({
    queryKey: appKeys.explore,
    queryFn: ({ signal }) => readConfig([EXPLORE_KEY], signal),
  });
}

/**
 * Explore's weekly collections, with the Explore tabs (whether one shows
 * them): read with `content.read` (or `config.read`), written with
 * `content.write`.
 */
export function useExploreCollections() {
  return useQuery({
    queryKey: appKeys.collections,
    queryFn: ({ signal }) => readConfig([COLLECTIONS_KEY, EXPLORE_KEY], signal),
  });
}

/** The profile video's switch and length (read with `content.read` or `config.read`, written with `content.write`). */
export function useProfileVideoSetting() {
  return useQuery({
    queryKey: appKeys.profileVideo,
    queryFn: ({ signal }) => readConfig([PROFILE_VIDEO_KEY], signal),
  });
}

/** The opening question's switch and its suggested questions (read with `content.read` or `config.read`, written with `content.write`). */
export function useOpenerSettings() {
  return useQuery({
    queryKey: appKeys.opener,
    queryFn: ({ signal }) => readConfig([OPENER_KEY, OPENER_IDEAS_KEY], signal),
  });
}

/** The photo rules: whether a photo can be refused for its dress, and the minutes one may wait (read with `content.read` or `config.read`, written with `content.write`). */
export function usePhotoRules() {
  return useQuery({
    queryKey: appKeys.photoRules,
    queryFn: ({ signal }) => readConfig([PHOTO_RULES_KEY], signal),
  });
}

/** The SMS routing (read with `config.read`, written with `config.providers`). */
export function useSmsRouting(enabled = true) {
  return useQuery({
    queryKey: appKeys.routing,
    enabled,
    queryFn: ({ signal }) => readConfig([ROUTING_KEY], signal),
  });
}

/** The review numbers (`auth.review_accounts`, restricted): label, last two digits and when each was added. */
export function useReviewAccounts(enabled = true) {
  return useQuery({
    queryKey: appKeys.reviewAccounts,
    enabled,
    queryFn: ({ signal }) => apiRequest<AdminReviewAccountList>('/v1/admin/review-accounts', { signal }),
  });
}

export function useBrandSettings() {
  return useQuery({
    queryKey: appKeys.brand,
    queryFn: ({ signal }) => apiRequest<AdminBrand>('/v1/admin/brand', { signal }),
  });
}

export function useProviders() {
  return useQuery({
    queryKey: appKeys.providers,
    queryFn: ({ signal }) => apiRequest<AdminProviders>('/v1/admin/providers', { signal }),
  });
}

export function useRtcSettings() {
  return useQuery({
    queryKey: appKeys.rtc,
    queryFn: ({ signal }) => apiRequest<RtcSettingsView>('/v1/admin/providers/rtc', { signal }),
  });
}

const CDN_PATH = '/v1/admin/providers/cdn';
export const CDN_EXAMPLE = 'https://cdn.example.com';

export function useMediaCdn() {
  return useQuery({
    queryKey: appKeys.cdn,
    queryFn: ({ signal }) => apiRequest<MediaCdnView>(CDN_PATH, { signal }),
  });
}

export function saveMediaCdn(body: MediaCdnPut): Promise<MediaCdnView> {
  return apiRequest<MediaCdnView>(CDN_PATH, { method: 'PUT', body });
}

/** The server's own test of a CDN; nothing is saved. */
export function checkMediaCdn(provider: Exclude<MediaCdnProvider, 'off'>, origin: string): Promise<MediaCdnCheckResult> {
  return apiRequest<MediaCdnCheckResult>(`${CDN_PATH}/check`, { method: 'POST', body: { provider, origin } });
}

const MEDIA_PATH = '/v1/admin/providers/media';
/** While a store is being filled or emptied, how far it is comes every few seconds. */
const MEDIA_POLL_MS = 4_000;

export function useMediaHomes() {
  return useQuery({
    queryKey: appKeys.media,
    queryFn: ({ signal }) => apiRequest<MediaHomesView>(MEDIA_PATH, { signal }),
    refetchInterval: ({ state }) => (state.data?.homes.some((home) => home.owed > 0 || home.job?.done === false) || state.data?.backup?.running || state.data?.backup?.asked ? MEDIA_POLL_MS : false),
  });
}

export function saveMediaHome(vendor: MediaRemoteVendor, body: MediaHomePut): Promise<MediaHomesView> {
  return apiRequest<MediaHomesView>(`${MEDIA_PATH}/${vendor}`, { method: 'PUT', body });
}

/** The server's own test of a saved store. */
export function checkMediaHome(vendor: MediaRemoteVendor): Promise<MediaHomeCheckResult> {
  return apiRequest<MediaHomeCheckResult>(`${MEDIA_PATH}/${vendor}/check`, { method: 'POST', body: {} });
}

export function setMediaHome(vendor: MediaHomeVendor, body: { baseVersion: string; action: MediaHomeAction }): Promise<MediaHomesView> {
  return apiRequest<MediaHomesView>(`${MEDIA_PATH}/${vendor}/state`, { method: 'POST', body });
}

/** A backup of the files, or the lost ones back; the worker starts it within seconds. */
export function runMediaBackup(action: MediaBackupAction): Promise<MediaHomesView> {
  return apiRequest<MediaHomesView>(`${MEDIA_PATH}/backup`, { method: 'POST', body: { action } });
}

/** One setting as the API now has it, in every read that holds it. */
export function storeConfigItem(item: AdminConfigItem): void {
  for (const key of [appKeys.config, appKeys.routing, appKeys.explore, appKeys.collections, appKeys.profileVideo, appKeys.opener, appKeys.photoRules]) {
    queryClient.setQueryData<AdminConfigList>(key, (list) =>
      list
        ? {
            items: list.items.map((held) => (held.key === item.key ? item : held)),
          }
        : list,
    );
  }
}

/** Saves one setting with the version it was read at (the caller stores the answer). */
export async function putConfig(key: AdminConfigKey, value: unknown, baseVersion: string): Promise<AdminConfigItem> {
  const { item } = await apiRequest<{ item: AdminConfigItem }>(`/v1/admin/config/${encodeURIComponent(key)}`, { method: 'PUT', body: { value, baseVersion } });
  return item;
}

/** A provider as the API now has it. */
export function storeProvider(provider: AdminProvider): void {
  queryClient.setQueryData<AdminProviders>(appKeys.providers, (view) =>
    view
      ? {
          ...view,
          items: view.items.map((held) => (held.kind === provider.kind ? provider : held)),
        }
      : view,
  );
}

/** The latest change of a group of settings (a card's footer line). */
export function latestChange(items: readonly AdminConfigItem[]): Pick<AdminConfigItem, 'updatedAt' | 'updatedBy'> | null {
  let latest: AdminConfigItem | null = null;
  for (const item of items) {
    if (item.updatedAt && (!latest?.updatedAt || Date.parse(item.updatedAt) > Date.parse(latest.updatedAt))) latest = item;
  }
  return latest ? { updatedAt: latest.updatedAt, updatedBy: latest.updatedBy } : null;
}
