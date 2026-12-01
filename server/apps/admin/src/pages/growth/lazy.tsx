import { lazy } from 'react';

/** The growth area's pages, each loaded on its first visit. */

export const CampaignsPage = lazy(() => import('./CampaignsPage').then((m) => ({ default: m.CampaignsPage })));
export const CampaignPage = lazy(() => import('./CampaignPage').then((m) => ({ default: m.CampaignPage })));
export const FlagsPage = lazy(() => import('./FlagsPage').then((m) => ({ default: m.FlagsPage })));
export const DeckPage = lazy(() => import('./DeckPage').then((m) => ({ default: m.DeckPage })));
