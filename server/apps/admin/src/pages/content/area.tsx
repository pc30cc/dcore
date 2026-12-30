import { Compass, Images, Languages, LifeBuoy, ListChecks, MessageSquareQuote, Sparkles } from 'lucide-react';
import { Navigate, type RouteObject } from 'react-router';
import { RequirePermission } from '@/components/layout/RequireAdmin';
import type { Section } from '@/lib/sections';
import { Loading } from '@/pages/lazy';
import { AppTextsPage, CollectionsPage, ExploreTabsPage, FieldsPage, HelpArticlePage, HelpPage, PicturesPage, PromptsPage } from './lazy';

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
  // The app's own pictures: read with content.read, written with content.write.
  { path: 'content/pictures', label: 'nav.pictures', icon: Images, permission: 'content.read' },
  // A setting of the app (`explore.tabs`): read with config.read, written with content.write.
  { path: 'content/explore', label: 'nav.explore', icon: Compass, permission: 'config.read' },
  // Explore's weekly collections (`explore.collections`): read with content.read, written with content.write.
  { path: 'content/collections', label: 'nav.collections', icon: Sparkles, permission: 'content.read' },
  // The app's help page (`/v1/help`): read with content.read, written with content.write.
  { path: 'content/help', label: 'nav.help', icon: LifeBuoy, permission: 'content.read' },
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
  {
    path: 'content/pictures',
    element: (
      <RequirePermission permission="content.read">
        <Loading>
          <PicturesPage />
        </Loading>
      </RequirePermission>
    ),
  },
  {
    path: 'content/explore',
    element: (
      <RequirePermission permission="config.read">
        <Loading>
          <ExploreTabsPage />
        </Loading>
      </RequirePermission>
    ),
  },
  {
    path: 'content/collections',
    element: (
      <RequirePermission permission="content.read">
        <Loading>
          <CollectionsPage />
        </Loading>
      </RequirePermission>
    ),
  },
  {
    path: 'content/help',
    element: (
      <RequirePermission permission="content.read">
        <Loading>
          <HelpPage />
        </Loading>
      </RequirePermission>
    ),
  },
  {
    path: 'content/help/new',
    element: (
      <RequirePermission permission="content.write">
        <Loading>
          <HelpArticlePage />
        </Loading>
      </RequirePermission>
    ),
  },
  {
    path: 'content/help/:id',
    element: (
      <RequirePermission permission="content.read">
        <Loading>
          <HelpArticlePage />
        </Loading>
      </RequirePermission>
    ),
  },
];
