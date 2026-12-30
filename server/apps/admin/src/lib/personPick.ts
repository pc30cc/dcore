import { PUBLIC_UID_PATTERN, type AdminUserRef } from '@app/shared';
import { useState } from 'react';
import { asciiDigits } from './format';
import { asApiError } from './http';
import { useUser } from './queries';
import { usePeople, type FoundUser } from './search';
import { can } from './session';
import { useSession } from './useSession';

export interface PersonPicked {
  /** Whom it is about, once known (from the page, a name that was pressed, or an ID that names somebody). */
  who: AdminUserRef | null;
  /** The ID to send: of `who`, or the one typed by a role that reads nobody's page. */
  id: string | undefined;
  typed: string;
  /** Those a typed name finds, to press one. */
  found: readonly FoundUser[];
  /** An ID was typed that nobody has. */
  nobody: boolean;
  /** An ID was typed and is being looked up. */
  looking: boolean;
  type: (text: string) => void;
  pick: (who: AdminUserRef) => void;
  /** Begins again with an empty box. */
  clear: () => void;
}

/**
 * Whom something is done to. Nobody has to know an ID: a name is typed and
 * the person is pressed; a typed ID shows the person it names at once, so
 * that nothing is done to somebody whose face was not seen.
 */
export function usePersonPick(given: AdminUserRef | null = null): PersonPicked {
  const { me } = useSession();
  const reads = can(me, 'users.read');
  const [picked, setPicked] = useState<AdminUserRef | null>(given);
  const [typed, setTyped] = useState('');
  // The digits of an ID (2 to 7) typed on a Persian keyboard count.
  const uid = asciiDigits(typed.trim().toLowerCase());
  const named = picked === null && PUBLIC_UID_PATTERN.test(uid) ? uid : undefined;
  const found = usePeople(typed, reads && picked === null && named === undefined);
  const owner = useUser(named ?? '', reads && named !== undefined);
  const who = picked ?? (named !== undefined ? (owner.data ?? null) : null);
  return {
    who,
    id: who?.id ?? named,
    typed,
    found,
    nobody: named !== undefined && owner.isError && asApiError(owner.error).code === 'not_found',
    looking: reads && named !== undefined && owner.isPending,
    type: setTyped,
    pick: setPicked,
    clear: () => {
      setPicked(null);
      setTyped('');
    },
  };
}
