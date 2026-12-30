import type { AdminMe, Permission } from '@app/shared';
import {
  Ban,
  ChartNoAxesColumn,
  Contrast,
  Flag,
  Globe,
  House,
  Image as ImageIcon,
  Layers,
  LifeBuoy,
  Lock,
  Megaphone,
  Scale,
  ScanFace,
  ScrollText,
  ServerCog,
  ShieldCheck,
  ShoppingBag,
  SlidersVertical,
  Smartphone,
  Type,
  UserCog,
  UserSearch,
  Users,
  Video,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { MessageKey } from '@/i18n/messages';
import * as app from '@/pages/app/area';
import * as content from '@/pages/content/area';
import * as control from '@/pages/control/area';
import * as dashboard from '@/pages/dashboard/area';
import * as growth from '@/pages/growth/area';
import * as revenue from '@/pages/revenue/area';
import * as support from '@/pages/support/area';
import * as system from '@/pages/system/area';
import { sectionOf } from './palette';
import { can, isOwner } from './session';

/** A page of the panel, as the menu names it. */
export interface Section {
  /** Path under the panel root; '' is the first page. */
  path: string;
  label: MessageKey;
  /** Its name in its own place's list, where the place's name stands above it («همه‌ی کنترل‌ها» under «مرکز کنترل»). */
  short?: MessageKey;
  icon: LucideIcon;
  /** Shown to admins whose roles grant it (the API checks it again). */
  permission?: Permission;
  /** Shown to the owner role only. */
  owner?: boolean;
}

export type PlaceKey = 'today' | 'control' | 'review' | 'people' | 'support' | 'money' | 'news' | 'stats' | 'system';

/** A place of the panel: what a person comes to it for, and the pages that do it. */
export interface Place {
  key: PlaceKey;
  label: MessageKey;
  /** A shorter name for the phone's bar. */
  short?: MessageKey;
  icon: LucideIcon;
  sections: readonly Section[];
}

/** The moderation pages, in the order `/moderation` picks the first one an admin may open. */
export const moderationSections: readonly Section[] = [
  { path: 'moderation/people', label: 'nav.reviewPeople', icon: UserSearch, permission: 'moderation.read' },
  { path: 'moderation/photos', label: 'nav.photos', icon: ImageIcon, permission: 'moderation.read' },
  { path: 'moderation/videos', label: 'nav.videos', icon: Video, permission: 'moderation.read' },
  { path: 'moderation/faces', label: 'nav.faces', icon: ScanFace, permission: 'moderation.read' },
  { path: 'moderation/texts', label: 'nav.texts', icon: Type, permission: 'moderation.read' },
  ...app.reviewSections,
  { path: 'moderation/reports', label: 'nav.reports', icon: Flag, permission: 'reports.read' },
  { path: 'moderation/appeals', label: 'nav.appeals', icon: Scale, permission: 'appeals.read' },
  { path: 'moderation/holds', label: 'nav.holds', icon: Lock, permission: 'reports.hold' },
  { path: 'moderation/terms', label: 'nav.terms', icon: Ban, permission: 'moderation.read' },
  { path: 'moderation/device-bans', label: 'nav.deviceBans', icon: Smartphone, permission: 'moderation.read' },
];

/** Every page with a line in the menu: the areas' own (`pages/<area>/area.tsx`), and those whose routes `routes.tsx` holds itself. */
export const sections: readonly Section[] = [
  ...dashboard.sections,
  ...control.sections,
  ...content.sections,
  ...app.sections,
  ...growth.sections,
  ...moderationSections,
  ...support.sections,
  ...revenue.sections,
  ...system.sections,
  { path: 'users', label: 'nav.users', icon: Users, permission: 'users.read' },
  { path: 'revenue/plans', label: 'nav.plans', icon: Layers, permission: 'billing.read' },
  { path: 'revenue/products', label: 'nav.products', icon: ShoppingBag, permission: 'billing.read' },
  { path: 'app/appearance', label: 'nav.appearance', icon: Contrast, permission: 'config.read' },
  { path: 'system/admins', label: 'nav.admins', icon: UserCog, permission: 'admins.read' },
  { path: 'system/audit', label: 'nav.audit', icon: ScrollText, permission: 'audit.read' },
  { path: 'hosts', label: 'nav.hosts', icon: Globe, owner: true },
];

const at = new Map(sections.map((section) => [section.path, section]));

function place(key: PlaceKey, icon: LucideIcon, paths: readonly string[], short?: MessageKey): Place {
  return { key, label: `place.${key}`, icon, ...(short !== undefined && { short }), sections: paths.flatMap((path) => at.get(path) ?? []) };
}

/**
 * The map of the panel: eight places by what a thing is for, and the
 * technical rest in one of its own at the end. Each page is in exactly one
 * (test/areas.test.tsx).
 */
export const places: readonly Place[] = [
  place('today', House, ['']),
  place(
    'control',
    SlidersVertical,
    [
      'control',
      'control/brakes',
      'control/changes',
      // What the app looks like and says.
      'content/pictures',
      'content/i18n',
      'app/appearance',
      'app/brand',
      // What a profile holds, and what Discover shows of it.
      'content/fields',
      'content/prompts',
      'content/explore',
      'content/collections',
      'growth/deck',
      'growth/referrals',
      'growth/social',
      'app/config',
    ],
    'place.control.short',
  ),
  place('review', ShieldCheck, [
    'moderation/people',
    'moderation/photos',
    'moderation/videos',
    'moderation/faces',
    'moderation/texts',
    'moderation/reports',
    'moderation/appeals',
    // Seldom: a new profile is judged on its person's card.
    'moderation/profiles',
    'moderation/terms',
    'moderation/device-bans',
    'moderation/holds',
  ]),
  place('people', Users, ['users']),
  place('support', LifeBuoy, ['support', 'support/settings', 'content/help']),
  place('money', Wallet, ['revenue/plans', 'revenue/products', 'revenue/purchases', 'revenue/grants']),
  place('news', Megaphone, ['growth/campaigns', 'growth/announcements'], 'place.news.short'),
  place('stats', ChartNoAxesColumn, ['stats', 'stats/now']),
  place('system', ServerCog, ['system/jobs', 'system/crashes', 'app/providers', 'hosts', 'system/admins', 'system/roles', 'system/audit', 'growth/flags'], 'place.system.short'),
];

/** Whether the admin may open a page (the API asks again). */
export function mayOpen(me: AdminMe | null, section: Section): boolean {
  if (section.owner) return isOwner(me);
  return section.permission === undefined || can(me, section.permission);
}

/** The places with what this admin may open in them; one with nothing is left out. */
export function placesOf(me: AdminMe | null): Place[] {
  return places.map((it) => ({ ...it, sections: it.sections.filter((section) => mayOpen(me, section)) })).filter((it) => it.sections.length > 0);
}

/** Where a path is: its place and its page; null on a page outside the map (the admin's own security page). */
export function whereIs(pathname: string, among: readonly Place[]): { place: Place; section: Section } | null {
  const section = sectionOf(
    pathname,
    among.flatMap((it) => it.sections),
  );
  const found = section && among.find((it) => it.sections.includes(section));
  return section && found ? { place: found, section } : null;
}
