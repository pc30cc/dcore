import { ownValue, type ControlValues } from '@app/shared';

/** What can stand between the pass and the like on a person's photo. */
export type Middle = 'message' | 'superLike';

const middles: Readonly<Record<string, readonly Middle[]>> = {
  pass_message_like: ['message'],
  pass_super_like: ['superLike'],
  pass_message_super_like: ['message', 'superLike'],
  pass_like: [],
};

/** The buttons the panel puts between the pass and the like, from left to right as the app draws them. */
export function middleOf(values: ControlValues): readonly Middle[] {
  const chosen = values['discover.buttons'] ?? ownValue('discover.buttons');
  return (typeof chosen === 'string' ? middles[chosen] : undefined) ?? [];
}
