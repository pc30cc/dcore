import { lazy } from 'react';

/** The control centre, loaded on its first visit. */
export const ControlCentrePage = lazy(() => import('./ControlCentrePage').then((m) => ({ default: m.ControlCentrePage })));
