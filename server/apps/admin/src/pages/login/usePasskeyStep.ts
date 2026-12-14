import { useState } from 'react';
import { useNavigate } from 'react-router';
import type { MessageKey } from '@/i18n/messages';
import { useWording } from '@/i18n/useWording';
import { verifyPasskey } from '@/lib/auth';
import { asApiError } from '@/lib/http';
import { PasskeyCeremonyError, type CeremonyFailure } from '@/lib/passkeys';
import { clearPendingSignIn, type PendingSignIn } from '@/lib/signIn';
import { signInProblem } from './authErrors';
import { leaveTicket } from './useCodeStep';

const CEREMONY_TEXT: Readonly<Record<CeremonyFailure, MessageKey>> = {
  cancelled: 'totp.passkey.cancelled',
  exists: 'totp.passkey.failed',
  failed: 'totp.passkey.failed',
};

/**
 * The code step's passkey: asks the browser for one of the account's
 * passkeys, opens the panel when the API takes it, and goes back to the
 * password step when the ticket is over, as a code does. A passkey the
 * browser could not give leaves the code field to use.
 */
export function usePasskeyStep(ticket: PendingSignIn) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useWording();

  async function start() {
    if (busy) return;
    if (ticket.expiresAtMs <= Date.now()) {
      await leaveTicket(navigate, ticket, 'ticket');
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await verifyPasskey(ticket.mfaToken);
      clearPendingSignIn();
      await navigate(ticket.returnTo, { replace: true });
    } catch (error) {
      if (error instanceof PasskeyCeremonyError) {
        const key = CEREMONY_TEXT[error.failure];
        setProblem((t) => t(key));
        return;
      }
      const failure = asApiError(error);
      if (failure.code === 'unauthorized' || failure.code === 'otp_locked') {
        await leaveTicket(navigate, ticket, failure.code === 'otp_locked' ? 'locked' : 'ticket');
        return;
      }
      const found = signInProblem(failure, 'code');
      setProblem((t) => t(found.key, found.values));
    } finally {
      setBusy(false);
    }
  }

  return { start, busy, problem };
}
