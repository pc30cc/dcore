import { lazy } from 'react';

/** The control centre, the brakes and the changes, each loaded on its first visit. */
export const ControlCentrePage = lazy(() => import('./ControlCentrePage').then((m) => ({ default: m.ControlCentrePage })));
export const BrakesPage = lazy(() => import('./BrakesPage').then((m) => ({ default: m.BrakesPage })));
export const ChangesPage = lazy(() => import('./ChangesPage').then((m) => ({ default: m.ChangesPage })));
