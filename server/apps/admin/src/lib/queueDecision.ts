import type { Wording } from '@/i18n/translate';
import { decideLater, sendDecision } from './decisions';
import { asApiError } from './http';
import { queryClient, queryKeys } from './queries';
import { peopleKey } from './reviewPeople';

/**
 * One item of a queue decided: it waits its ten seconds, goes to its own
 * route, and leaves the lists that held it. The same item is another
 * queue's too (a photo of somebody judged as a whole): those are read again
 * when they are opened next.
 */
export function decideItem({
  key,
  uid,
  path,
  body,
  text,
  refusal = false,
  drop,
  onUndo,
}: {
  /** `kind:id`, as every queue names it (`partKey`). */
  key: string;
  /** Whose it is: their page shows it as decided on its next read. */
  uid: string;
  path: string;
  body: unknown;
  text: Wording;
  refusal?: boolean;
  /** Takes it out of its own list once it is settled. */
  drop: () => void;
  onUndo: () => void;
}): void {
  decideLater({
    covers: [key],
    text,
    refusal,
    onUndo,
    send: async () => {
      try {
        if (!(await sendDecision(path, body))) return [key];
      } catch (error) {
        // A reason that is not offered any more: the sheet shows the ones that are.
        if (asApiError(error).code === 'field_invalid') void queryClient.invalidateQueries({ queryKey: queryKeys.reasons });
        throw error;
      }
      drop();
      void queryClient.invalidateQueries({ queryKey: ['user', uid] });
      void queryClient.invalidateQueries({ queryKey: peopleKey });
      return [];
    },
  });
}
