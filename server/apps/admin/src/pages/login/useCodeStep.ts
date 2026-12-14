import type { AdminMe } from '@app/shared';
import { useState } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router';
import { useWording } from '@/i18n/useWording';
import { asApiError } from '@/lib/http';
import { clearPendingSignIn, type PendingSignIn } from '@/lib/signIn';
import { signInProblem } from './authErrors';

/**
 * The code step of both sign-in paths (a code, or the first code of a new
 * authenticator): sends the code once it has 6 digits, opens the panel when
 * it is right, and goes back to the password step when the ticket is over
 * (expired, used, or the account locked).
 */
export function useCodeStep(ticket: PendingSignIn, submitCode: (mfaToken: string, code: string) => Promise<AdminMe>) {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useWording();

  async function submit(value = code) {
    if (busy) return;
    if (value.length !== 6) {
      setProblem((t) => t('login.error.codeLength'));
      return;
    }
    if (ticket.expiresAtMs <= Date.now()) {
      await leaveTicket(navigate, ticket, 'ticket');
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await submitCode(ticket.mfaToken, value);
      clearPendingSignIn();
      await navigate(ticket.returnTo, { replace: true });
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'unauthorized' || failure.code === 'otp_locked') {
        await leaveTicket(navigate, ticket, failure.code === 'otp_locked' ? 'locked' : 'ticket');
        return;
      }
      const found = signInProblem(failure, 'code');
      setProblem((t) => t(found.key, found.values));
      setCode('');
    } finally {
      setBusy(false);
    }
  }

  function change(value: string) {
    setCode(value);
    if (problem) setProblem(null);
    if (value.length === 6 && code.length !== 6) void submit(value);
  }

  return { code, change, submit, busy, problem };
}

/** The ticket is over (expired, used, or the account locked): back to the password step, which says why. */
export async function leaveTicket(navigate: NavigateFunction, ticket: PendingSignIn, notice: 'ticket' | 'locked'): Promise<void> {
  clearPendingSignIn();
  await navigate('/login', { replace: true, state: { notice, from: ticket.returnTo } });
}
