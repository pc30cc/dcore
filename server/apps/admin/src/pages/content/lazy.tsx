import { lazy } from 'react';

/** The content area's pages, each loaded on its first visit. */

export const FieldsPage = lazy(() => import('./FieldsPage').then((m) => ({ default: m.FieldsPage })));
export const PromptsPage = lazy(() => import('./PromptsPage').then((m) => ({ default: m.PromptsPage })));
export const AppTextsPage = lazy(() => import('./AppTextsPage').then((m) => ({ default: m.AppTextsPage })));
export const ExploreTabsPage = lazy(() => import('./ExploreTabsPage').then((m) => ({ default: m.ExploreTabsPage })));
export const CollectionsPage = lazy(() => import('./CollectionsPage').then((m) => ({ default: m.CollectionsPage })));
export const PicturesPage = lazy(() => import('./PicturesPage').then((m) => ({ default: m.PicturesPage })));
export const HelpPage = lazy(() => import('./HelpPage').then((m) => ({ default: m.HelpPage })));
export const HelpArticlePage = lazy(() => import('./HelpArticlePage').then((m) => ({ default: m.HelpArticlePage })));
