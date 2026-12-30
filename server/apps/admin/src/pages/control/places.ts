import type { ControlScreen, AdminMe } from '@app/shared';
import { can } from '@/lib/session';
import { sectionGroups, type Section } from '@/lib/sections';

/**
 * The pages of the panel that hold the larger settings of a place of the
 * app: a place without a control of its own leads somewhere too, and nobody
 * has to know which part of the menu a thing lies in.
 */
const pages: Readonly<Record<ControlScreen, readonly string[]>> = {
  home: ['growth/announcements', 'content/pictures'],
  discover: ['growth/deck', 'content/explore', 'content/collections', 'growth/social'],
  likes: ['revenue/plans', 'growth/deck'],
  chats: ['growth/campaigns', 'moderation/terms'],
  profile: ['content/fields', 'content/prompts', 'moderation/videos'],
  signup: ['content/fields', 'content/prompts', 'moderation/profiles', 'app/providers'],
  money: ['revenue/plans', 'revenue/products', 'growth/referrals'],
  everywhere: ['app/appearance', 'content/i18n', 'app/brand', 'content/help', 'growth/flags', 'app/config'],
};

/** The pages of a place this admin may open, as the menu names them. */
export function pagesOf(screen: ControlScreen, me: AdminMe | null): Section[] {
  const sections = new Map(sectionGroups.flatMap((group) => group.items).map((section) => [section.path, section]));
  return pages[screen].flatMap((path) => {
    const section = sections.get(path);
    return section && (section.permission === undefined || can(me, section.permission)) ? [section] : [];
  });
}
