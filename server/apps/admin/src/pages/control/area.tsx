import { SlidersVertical } from 'lucide-react';
import type { RouteObject } from 'react-router';
import { RequirePermission } from '@/components/layout/RequireAdmin';
import type { Section } from '@/lib/sections';
import { Loading } from '@/pages/lazy';
import { ControlCentrePage } from './lazy';

/** The control centre of the panel: its navigation item and its routes (`/control`, and `/control/<place of the app>`). */

export const sections: readonly Section[] = [{ path: 'control', label: 'nav.control', short: 'nav.control.all', icon: SlidersVertical, permission: 'config.read' }];

const page = (
  <RequirePermission permission="config.read">
    <Loading>
      <ControlCentrePage />
    </Loading>
  </RequirePermission>
);

export const routes: readonly RouteObject[] = [
  { path: 'control', element: page },
  { path: 'control/:screen', element: page },
];
