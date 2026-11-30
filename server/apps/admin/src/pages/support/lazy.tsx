import { lazy } from 'react';

/** The support area's pages, each loaded on its first visit. */

export const SupportInboxPage = lazy(() => import('./SupportInboxPage').then((m) => ({ default: m.SupportInboxPage })));
export const TicketPage = lazy(() => import('./TicketPage').then((m) => ({ default: m.TicketPage })));
export const SupportSettingsPage = lazy(() => import('./SupportSettingsPage').then((m) => ({ default: m.SupportSettingsPage })));
