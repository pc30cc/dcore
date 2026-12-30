import { controlScreens, type ControlScreen, type AdminMe } from '@app/shared';
import { mayOpen, sections, type Section } from '@/lib/sections';

/** The places of the app in the control centre; the brakes have a page of their own (`/control/brakes`). */
export const appPlaces = controlScreens.filter((screen) => screen !== 'brakes');

/**
 * The pages of the panel that hold the larger settings of a place of the
 * app: a place without a control of its own leads somewhere too, and nobody
 * has to know which part of the menu a thing lies in.
 */
const pages: Readonly<Record<ControlScreen, readonly string[]>> = {
  home: ['growth/announcements', 'content/pictures', 'growth/referrals'],
  discover: ['growth/deck', 'content/explore', 'content/collections', 'growth/social'],
  likes: ['revenue/plans', 'growth/deck'],
  chats: ['growth/campaigns', 'moderation/terms'],
  profile: ['content/fields', 'content/prompts', 'moderation/videos'],
  signup: ['content/fields', 'content/prompts', 'moderation/profiles', 'app/providers'],
  money: ['revenue/plans', 'revenue/products', 'growth/referrals'],
  everywhere: ['control/brakes', 'app/appearance', 'content/i18n', 'app/brand', 'content/help', 'growth/flags', 'app/config'],
  brakes: ['control'],
};

/** The pages of a place this admin may open, as the menu names them. */
export function pagesOf(screen: ControlScreen, me: AdminMe | null): Section[] {
  return pages[screen].flatMap((path) => sections.filter((section) => section.path === path && mayOpen(me, section)));
}
