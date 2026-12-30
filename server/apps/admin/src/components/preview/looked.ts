import type { ControlId } from '@app/shared';
import { createContext } from 'react';

/** The control the page's attention is on, and the part of it when it is one part of an order. */
export interface Looked {
  id: ControlId;
  part?: string | undefined;
}

export const LookedContext = createContext<Looked | null>(null);

/** Whether the app draws the verified badge at all: only while the face check is on. */
export const BadgesContext = createContext(true);

/** Whether the spot of a control (or of one part of it) is the one being looked at. */
export function isLooked(looked: Looked | null, id: ControlId, part?: string): boolean {
  return looked?.id === id && looked.part === part;
}
