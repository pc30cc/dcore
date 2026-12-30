import { ownValue, type ControlValues } from '@app/shared';

/** How much of the app moves and shines, as the panel has it: `light` leaves out the blur and what drifts, `still` every longer motion too. */
export type Effects = 'full' | 'light' | 'still';

export function effectsOf(values: ControlValues): Effects {
  return (values['look.effects'] ?? ownValue('look.effects')) as Effects;
}
