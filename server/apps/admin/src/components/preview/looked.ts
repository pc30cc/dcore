import type { ControlId, ControlValues } from '@app/shared';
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

/**
 * The call over the phone: only while a control of the calls' own is looked
 * at, as a call comes over whatever a phone is doing, and only one of a kind
 * that is on.
 */
export function callShown(looked: Looked | null, values: ControlValues): 'video' | 'ring' | null {
  if (looked?.id === 'calls.video_buttons_seconds' && values['calls.video'] !== false) return 'video';
  if (looked?.id === 'calls.replies' && (values['calls.voice'] !== false || values['calls.video'] !== false)) return 'ring';
  return null;
}

/** The page of the invitation: only while what goes along with it is looked at, as it lies behind a card of Home. */
export const inviteShown = (looked: Looked | null): boolean => looked?.id === 'invite.words';

/** Discover's last page, when everybody near has been seen: only while the line that stands there is looked at. */
export const deckOver = (looked: Looked | null): boolean => looked?.id === 'invite.deck_line';
