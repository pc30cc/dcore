import { Gift, Megaphone, PanelTop, SlidersHorizontal, ToggleRight, UsersRound } from 'lucide-react';
import type { ReactNode } from 'react';
import type { RouteObject } from 'react-router';
import { RequirePermission } from '@/components/layout/RequireAdmin';
import type { Section } from '@/lib/sections';
import { Loading } from '@/pages/lazy';
import { GrowthIndex } from './GrowthIndex';
import { AnnouncementPage, AnnouncementsPage, CampaignPage, CampaignsPage, DeckPage, FlagsPage, ReferralsPage, SocialPage } from './lazy';

/**
 * The growth area of the panel: its navigation items (spread into the
 * Product group by `lib/sections.ts`) and its routes (spread by
 * `routes.tsx`). Its pages are declared here, lazily, so the sign-in page
 * stays small. `new` is a static segment, matched before a campaign's or an
 * announcement's id.
 */

export const sections: readonly Section[] = [
  { path: 'growth/campaigns', label: 'nav.campaigns', icon: Megaphone, permission: 'campaigns.read' },
  { path: 'growth/announcements', label: 'nav.announcements', icon: PanelTop, permission: 'campaigns.read' },
  { path: 'growth/flags', label: 'nav.flags', icon: ToggleRight, permission: 'config.read' },
  { path: 'growth/deck', label: 'nav.deck', icon: SlidersHorizontal, permission: 'config.read' },
  { path: 'growth/referrals', label: 'nav.referrals', icon: Gift, permission: 'campaigns.read' },
  { path: 'growth/social', label: 'nav.social', icon: UsersRound, permission: 'campaigns.read' },
];

const page = (permission: 'campaigns.read' | 'campaigns.write' | 'config.read', element: ReactNode) => (
  <RequirePermission permission={permission}>
    <Loading>{element}</Loading>
  </RequirePermission>
);

export const routes: readonly RouteObject[] = [
  { path: 'growth', element: <GrowthIndex /> },
  { path: 'growth/campaigns', element: page('campaigns.read', <CampaignsPage />) },
  { path: 'growth/campaigns/new', element: page('campaigns.write', <CampaignPage />) },
  { path: 'growth/campaigns/:id', element: page('campaigns.read', <CampaignPage />) },
  { path: 'growth/announcements', element: page('campaigns.read', <AnnouncementsPage />) },
  { path: 'growth/announcements/new', element: page('campaigns.write', <AnnouncementPage />) },
  { path: 'growth/announcements/:id', element: page('campaigns.read', <AnnouncementPage />) },
  { path: 'growth/flags', element: page('config.read', <FlagsPage />) },
  { path: 'growth/deck', element: page('config.read', <DeckPage />) },
  { path: 'growth/referrals', element: page('campaigns.read', <ReferralsPage />) },
  { path: 'growth/social', element: page('campaigns.read', <SocialPage />) },
];
