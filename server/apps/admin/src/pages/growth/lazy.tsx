import { lazy } from 'react';

/** The growth area's pages, each loaded on its first visit. */

export const CampaignsPage = lazy(() => import('./CampaignsPage').then((m) => ({ default: m.CampaignsPage })));
export const CampaignPage = lazy(() => import('./CampaignPage').then((m) => ({ default: m.CampaignPage })));
export const AnnouncementsPage = lazy(() => import('./AnnouncementsPage').then((m) => ({ default: m.AnnouncementsPage })));
export const AnnouncementPage = lazy(() => import('./AnnouncementPage').then((m) => ({ default: m.AnnouncementPage })));
export const FlagsPage = lazy(() => import('./FlagsPage').then((m) => ({ default: m.FlagsPage })));
export const DeckPage = lazy(() => import('./DeckPage').then((m) => ({ default: m.DeckPage })));
export const ReferralsPage = lazy(() => import('./ReferralsPage').then((m) => ({ default: m.ReferralsPage })));
export const SocialPage = lazy(() => import('./SocialPage').then((m) => ({ default: m.SocialPage })));
