import { Fingerprint, KeyRound, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { CodeInput } from '@/components/auth/CodeInput';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { IconChip } from '@/components/ui/icon-chip';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { verifyCode } from '@/lib/auth';
import { passkeysSupported } from '@/lib/passkeys';
import { pendingSignIn } from '@/lib/signIn';
import { AUTH_BODY, AUTH_CARD, AUTH_HEAD, AUTH_TITLE } from './parts';
import { useCodeStep } from './useCodeStep';
import { usePasskeyStep } from './usePasskeyStep';

/**
 * Sign-in, second step: the 6-digit code of the admin's authenticator app,
 * or, first, a passkey when the account has one for this host and the
 * browser can use it.
 */
export function TotpPage() {
  const [ticket] = useState(() => pendingSignIn());
  if (!ticket) return <Navigate to="/login" replace state={{ notice: 'ticket' }} />;
  if (ticket.enrollRequired) return <Navigate to="/login/enroll" replace />;
  return <TotpStep ticket={ticket} />;
}

function TotpStep({ ticket }: { ticket: NonNullable<ReturnType<typeof pendingSignIn>> }) {
  const { t } = useI18n();
  const step = useCodeStep(ticket, verifyCode);
  const passkey = usePasskeyStep(ticket);
  const [offerPasskey] = useState(() => ticket.passkey && passkeysSupported());
  const busy = step.busy || passkey.busy;
  return (
    <AuthLayout step={2} total={2}>
      <Card className={AUTH_CARD}>
        <CardHeader className={AUTH_HEAD}>
          <IconChip icon={KeyRound} tone="violet" size="lg" className="mb-2" />
          <CardTitle className={AUTH_TITLE} role="heading" aria-level={1}>
            {t('totp.title')}
          </CardTitle>
          <CardDescription className="leading-relaxed">
            <Worded text={(say) => say('totp.subtitle', { email: ticket.email })} />
          </CardDescription>
        </CardHeader>
        <CardContent className={AUTH_BODY}>
          {offerPasskey && (
            <div className="grid gap-4">
              <Button type="button" size="lg" gradient className="w-full" autoFocus disabled={busy} onClick={() => void passkey.start()}>
                <Fingerprint aria-hidden="true" />
                {passkey.busy ? t('totp.passkey.waiting') : t('totp.passkey')}
              </Button>
              {passkey.problem && (
                <Alert variant="destructive">
                  <TriangleAlert aria-hidden="true" />
                  <AlertDescription>
                    <Worded text={passkey.problem} />
                  </AlertDescription>
                </Alert>
              )}
              <div className="flex items-center gap-3 text-xs text-muted-foreground" aria-hidden="true">
                <span className="h-px flex-1 bg-border" />
                {t('totp.passkey.or')}
                <span className="h-px flex-1 bg-border" />
              </div>
            </div>
          )}
          <form
            className="grid gap-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void step.submit();
            }}
          >
            <div className="grid gap-2">
              <Label htmlFor="otp">{t('totp.code')}</Label>
              <CodeInput id="otp" autoFocus={!offerPasskey} value={step.code} onValueChange={step.change} disabled={busy} aria-invalid={Boolean(step.problem)} />
            </div>
            {step.problem && (
              <Alert variant="destructive">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription>
                  <Worded text={step.problem} />
                </AlertDescription>
              </Alert>
            )}
            <Button type="submit" size="lg" variant={offerPasskey ? 'outline' : 'default'} gradient={!offerPasskey} className="w-full" disabled={busy}>
              {step.busy ? t('totp.checking') : t('totp.submit')}
            </Button>
            <p className="rounded-lg bg-muted/60 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">{t('totp.lostDevice')}</p>
            <Button asChild variant="link" className="h-auto justify-self-center p-0">
              <Link to="/login" replace>
                {t('totp.otherAccount')}
              </Link>
            </Button>
          </form>
        </CardContent>
      </Card>
    </AuthLayout>
  );
}
