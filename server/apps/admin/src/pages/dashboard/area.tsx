import { ChartLine, House, Radio } from 'lucide-react';
import type { RouteObject } from 'react-router';
import { RequirePermission } from '@/components/layout/RequireAdmin';
import type { Section } from '@/lib/sections';
import { Loading } from '@/pages/lazy';
import { HomeIndex } from './HomeIndex';
import { DashboardPage, StatsPage } from './lazy';

/**
 * The first page and the statistics: their lines in the menu (placed by
 * `lib/sections.ts`) and their routes (spread by `routes.tsx`). The pages
 * load on their first visit (`./lazy`), so the sign-in page stays small.
 */

export const sections: readonly Section[] = [
  { path: '', label: 'nav.dashboard', icon: House, permission: 'dashboard.read' },
  { path: 'stats', label: 'nav.stats', short: 'nav.stats.days', icon: ChartLine, permission: 'dashboard.read' },
  { path: 'stats/now', label: 'nav.stats.now', icon: Radio, permission: 'dashboard.read' },
];

export const routes: readonly RouteObject[] = [
  { index: true, element: <HomeIndex /> },
  {
    path: 'stats',
    element: (
      <RequirePermission permission="dashboard.read">
        <Loading>
          <StatsPage />
        </Loading>
      </RequirePermission>
    ),
  },
  {
    path: 'stats/now',
    element: (
      <RequirePermission permission="dashboard.read">
        <Loading>
          <DashboardPage />
        </Loading>
      </RequirePermission>
    ),
  },
];
