import { History, OctagonPause, SlidersVertical } from 'lucide-react';
import type { ReactNode } from 'react';
import type { RouteObject } from 'react-router';
import { RequirePermission } from '@/components/layout/RequireAdmin';
import type { Section } from '@/lib/sections';
import { Loading } from '@/pages/lazy';
import { BrakesPage, ChangesPage, ControlCentrePage } from './lazy';

/** The control centre of the panel: its navigation items and its routes (`/control`, `/control/<place of the app>`, the brakes and the changes). */

export const sections: readonly Section[] = [
  { path: 'control', label: 'nav.control', short: 'nav.control.all', icon: SlidersVertical, permission: 'config.read' },
  { path: 'control/brakes', label: 'nav.control.brakes', icon: OctagonPause, permission: 'config.read' },
  { path: 'control/changes', label: 'nav.control.changes', icon: History, permission: 'config.read' },
];

const page = (element: ReactNode) => (
  <RequirePermission permission="config.read">
    <Loading>{element}</Loading>
  </RequirePermission>
);
const centre = page(<ControlCentrePage />);

export const routes: readonly RouteObject[] = [
  { path: 'control', element: centre },
  { path: 'control/brakes', element: page(<BrakesPage />) },
  { path: 'control/changes', element: page(<ChangesPage />) },
  { path: 'control/:screen', element: centre },
];
