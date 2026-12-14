import type { StatsInstallSource } from '@app/shared';
import type { MessageKey } from '@/i18n/messages';

/** An install source's name (`unknown`: the sign-up named no installer); the two stores by their own names. */
export const installSourceKeys = {
  play: 'store.play',
  bazaar: 'store.bazaar',
  direct: 'installSource.direct',
  other: 'installSource.other',
  unknown: 'installSource.unknown',
} as const satisfies Record<StatsInstallSource, MessageKey>;

/** A campaign's tags as `source / medium / name`, a dash for a tag it lacks. */
export function campaignText(campaign: { source?: string | undefined; medium?: string | undefined; name?: string | undefined }): string {
  return [campaign.source, campaign.medium, campaign.name].map((part) => part ?? '—').join(' / ');
}
