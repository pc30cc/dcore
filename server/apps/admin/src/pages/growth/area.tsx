import { Megaphone, SlidersHorizontal, ToggleRight } from 'lucide-react';
import type { ReactNode } from 'react';
import type { RouteObject } from 'react-router';
import { RequirePermission } from '@/components/layout/RequireAdmin';
import type { Section } from '@/lib/sections';
import { Loading } from '@/pages/lazy';
import { GrowthIndex } from './GrowthIndex';
import { CampaignPage, CampaignsPage, DeckPage, FlagsPage } from './lazy';

/**
 * The growth area of the panel: its navigation items (spread into the
 * Product group by `lib/sections.ts`) and its routes (spread by
 * `routes.tsx`). Its pages are declared here, lazily, so the sign-in page
 * stays small. `new` is a static segment, matched before a campaign's id.
 */

export const sections: readonly Section[] = [
  { path: 'growth/campaigns', label: 'nav.campaigns', icon: Megaphone, permission: 'campaigns.read' },
  { path: 'growth/flags', label: 'nav.flags', icon: ToggleRight, permission: 'config.read' },
  { path: 'growth/deck', label: 'nav.deck', icon: SlidersHorizontal, permission: 'config.read' },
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
  { path: 'growth/flags', element: page('config.read', <FlagsPage />) },
  { path: 'growth/deck', element: page('config.read', <DeckPage />) },
];
