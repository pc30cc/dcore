import { isBrakeId, ownValue, type AdminChange, type ControlId } from '@app/shared';
import { useState } from 'react';
import { undoChange } from '@/lib/changes';
import { asApiError, type ApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { showToast } from '@/lib/toast';
import { sayTakenBack } from './undo';

interface Asked {
  change: AdminChange;
  ids: readonly ControlId[];
}

/**
 * Taking parts of a change back, for a list of changes: at once, but for
 * one thing. What would close something for everybody again is asked first.
 * A refusal, because somebody was faster, is kept to be said with a way to
 * look at what they did (`TakeBackDialogs`).
 */
export function useTakeBack() {
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [refused, setRefused] = useState<{ failure: ApiError; id: ControlId } | null>(null);

  async function send({ change, ids }: Asked) {
    setBusy(true);
    try {
      sayTakenBack(await undoChange(change.id, ids));
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict') setRefused({ failure, id: ids[0]! });
      else showToast((t, locale) => problemText(failure, t, locale), 'error', 6_000);
    } finally {
      setBusy(false);
      setAsked(null);
    }
  }

  return {
    busy,
    asked,
    refused,
    back: (change: AdminChange, ids: readonly ControlId[]) => {
      const closes = change.parts.some(({ id, before }) => ids.includes(id) && isBrakeId(id) && before !== null && before !== ownValue(id));
      if (closes) setAsked({ change, ids });
      else void send({ change, ids });
    },
    confirm: () => {
      if (asked) void send(asked);
    },
    dismiss: () => {
      setAsked(null);
      setRefused(null);
    },
  };
}

export type TakeBack = ReturnType<typeof useTakeBack>;
