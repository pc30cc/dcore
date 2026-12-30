import { LifeBuoy, MessageSquareReply } from 'lucide-react';
import type { RouteObject } from 'react-router';
import { RequirePermission } from '@/components/layout/RequireAdmin';
import type { Section } from '@/lib/sections';
import { Loading } from '@/pages/lazy';
import { SupportInboxPage, SupportSettingsPage, TicketPage } from './lazy';

/**
 * The support area of the panel: its navigation items (spread into their
 * group by `lib/sections.ts`) and its routes (spread by `routes.tsx`). Its
 * pages are declared here, lazily, so the sign-in page stays small. The
 * settings path is a static segment, matched before a request's id.
 */

export const sections: readonly Section[] = [
  { path: 'support', label: 'nav.support', short: 'nav.support.requests', icon: LifeBuoy, permission: 'support.read' },
  { path: 'support/settings', label: 'nav.support.settings', icon: MessageSquareReply, permission: 'support.read' },
];

export const routes: readonly RouteObject[] = [
  {
    path: 'support',
    element: (
      <RequirePermission permission="support.read">
        <Loading>
          <SupportInboxPage />
        </Loading>
      </RequirePermission>
    ),
  },
  {
    path: 'support/settings',
    element: (
      <RequirePermission permission="support.read">
        <Loading>
          <SupportSettingsPage />
        </Loading>
      </RequirePermission>
    ),
  },
  {
    path: 'support/:id',
    element: (
      <RequirePermission permission="support.read">
        <Loading>
          <TicketPage />
        </Loading>
      </RequirePermission>
    ),
  },
];
