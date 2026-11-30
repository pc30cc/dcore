import { lazy } from 'react';

/** The content area's pages, each loaded on its first visit. */

export const FieldsPage = lazy(() => import('./FieldsPage').then((m) => ({ default: m.FieldsPage })));
export const PromptsPage = lazy(() => import('./PromptsPage').then((m) => ({ default: m.PromptsPage })));
export const AppTextsPage = lazy(() => import('./AppTextsPage').then((m) => ({ default: m.AppTextsPage })));
