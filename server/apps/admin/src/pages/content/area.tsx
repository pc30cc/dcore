import { Languages, ListChecks, MessageSquareQuote } from 'lucide-react';
import { Navigate, type RouteObject } from 'react-router';
import { RequirePermission } from '@/components/layout/RequireAdmin';
import type { Section } from '@/lib/sections';
import { Loading } from '@/pages/lazy';
import { AppTextsPage, FieldsPage, PromptsPage } from './lazy';

/**
 * The content area of the panel: its navigation items (spread into the
 * Product group by `lib/sections.ts`) and its routes (spread by
 * `routes.tsx`). Its pages are declared here, lazily, so the sign-in page
 * stays small.
 */

export const sections: readonly Section[] = [
  { path: 'content/fields', label: 'nav.fields', icon: ListChecks, permission: 'content.read' },
  { path: 'content/prompts', label: 'nav.prompts', icon: MessageSquareQuote, permission: 'content.read' },
  { path: 'content/i18n', label: 'nav.appTexts', icon: Languages, permission: 'content.read' },
];

export const routes: readonly RouteObject[] = [
  { path: 'content', element: <Navigate to="/content/fields" replace /> },
  {
    path: 'content/fields',
    element: (
      <RequirePermission permission="content.read">
        <Loading>
          <FieldsPage />
        </Loading>
      </RequirePermission>
    ),
  },
  {
    path: 'content/prompts',
    element: (
      <RequirePermission permission="content.read">
        <Loading>
          <PromptsPage />
        </Loading>
      </RequirePermission>
    ),
  },
  {
    path: 'content/i18n',
    element: (
      <RequirePermission permission="content.read">
        <Loading>
          <AppTextsPage />
        </Loading>
      </RequirePermission>
    ),
  },
];
