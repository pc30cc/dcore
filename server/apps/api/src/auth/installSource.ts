import { installSource, type InstallCampaign, type InstallSource } from '@app/shared';

/**
 * Where a new account's install came from, from what its sign-up body names
 * (`device.installer`, `device.campaign`, already held to their rules by
 * the body's schema: a value outside them arrives as absent). Written once,
 * in the statement that creates the account (users.install_source,
 * users.install_campaign).
 */

/**
 * The install source of an installer package: the Play Store, Cafe Bazaar,
 * a system package installer (a file opened on the device: `direct`), any
 * other installer (`other`); null when none is named (an install by adb, or
 * an app build that does not send it).
 */
export function installSourceOf(installer: string | null | undefined): InstallSource | null {
  if (installer === null || installer === undefined || installer === '') return null;
  if (installer === 'com.android.vending') return 'play';
  if (installer === 'com.farsitel.bazaar') return 'bazaar';
  if (installer.endsWith('.packageinstaller')) return 'direct';
  return 'other';
}

/** users.install_source: the code of {@link installSourceOf}, or null. */
export function installSourceCode(installer: string | null | undefined): number | null {
  const source = installSourceOf(installer);
  return source === null ? null : installSource.code(source);
}

/** users.install_campaign: `source/medium/name` (an absent tag an empty part); null without any tag. */
export function installCampaignOf(campaign: InstallCampaign | null | undefined): string | null {
  if (!campaign) return null;
  const parts = [campaign.source, campaign.medium, campaign.name].map((tag) => tag ?? '');
  return parts.some((tag) => tag !== '') ? parts.join('/') : null;
}

/** The tags of a stored users.install_campaign (the parts that are not empty); null for none. */
export function installCampaignParts(stored: string | null | undefined): InstallCampaign | null {
  if (!stored) return null;
  const [source = '', medium = '', name = ''] = stored.split('/');
  const parts: InstallCampaign = {
    ...(source ? { source } : {}),
    ...(medium ? { medium } : {}),
    ...(name ? { name } : {}),
  };
  return Object.keys(parts).length > 0 ? parts : null;
}
