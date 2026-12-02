import type { AdminTotpEnrollment } from '@app/shared';
import { Check, Copy, Smartphone, TriangleAlert } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router';
import { CodeInput } from '@/components/auth/CodeInput';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { IconChip } from '@/components/ui/icon-chip';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { confirmCode, enroll } from '@/lib/auth';
import { formatNumber } from '@/lib/format';
import { asApiError, isAbort } from '@/lib/http';
import { groupSecret, pendingSignIn, type PendingSignIn } from '@/lib/signIn';
import { signInProblem } from './authErrors';
import { AUTH_BODY, AUTH_CARD, AUTH_HEAD, AUTH_TITLE } from './parts';
import { useCodeStep } from './useCodeStep';

const STEPS = ['enroll.step1', 'enroll.step2', 'enroll.step3'] as const;

/**
 * First sign-in: sets up the authenticator app. The API makes a secret for
 * this ticket (asked once, shown once): the QR code is drawn here, in the
 * page, from its otpauth URI (nothing is sent anywhere to draw it), with the
 * same key in groups of four for typing in by hand. The first code turns it
 * on and signs in.
 */
export function EnrollPage() {
  const [ticket] = useState(() => pendingSignIn());
  if (!ticket) return <Navigate to="/login" replace state={{ notice: 'ticket' }} />;
  if (!ticket.enrollRequired) return <Navigate to="/login/totp" replace />;
  return <EnrollStep ticket={ticket} />;
}

type Secret = { state: 'loading' } | { state: 'ready'; enrollment: AdminTotpEnrollment } | { state: 'failed'; message: Wording; alreadySet: boolean };

function EnrollStep({ ticket }: { ticket: PendingSignIn }) {
  const { t, locale } = useI18n();
  const [secret, setSecret] = useState<Secret>({ state: 'loading' });
  const [copied, setCopied] = useState(false);
  const step = useCodeStep(ticket, confirmCode);

  useEffect(() => {
    let live = true;
    enroll(ticket.mfaToken).then(
      (enrollment) => {
        if (live) setSecret({ state: 'ready', enrollment });
      },
      (error: unknown) => {
        if (!live || isAbort(error)) return;
        const failure = asApiError(error);
        const found = signInProblem(failure, 'code');
        // Worded when drawn: a language switch neither keeps the old words nor sends the request again.
        setSecret({ state: 'failed', message: (say) => say(found.key, found.values), alreadySet: failure.code === 'already_set' });
      },
    );
    return () => {
      live = false;
    };
  }, [ticket.mfaToken]);

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2_000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <AuthLayout step={2} total={2}>
      <Card className={AUTH_CARD}>
        <CardHeader className={AUTH_HEAD}>
          <IconChip icon={Smartphone} tone="violet" size="lg" className="mb-2" />
          <CardTitle className={AUTH_TITLE} role="heading" aria-level={1}>
            {t('enroll.title')}
          </CardTitle>
          <CardDescription className="leading-relaxed">{t('enroll.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent className={AUTH_BODY}>
          {/* The list numbers the steps (a chip in the panel's digits); the words carry none. */}
          <ol role="list" className="grid gap-2.5 rounded-xl border bg-muted/40 px-4 py-3 text-sm leading-relaxed text-secondary-foreground">
            {STEPS.map((step, index) => (
              <li key={step} className="flex items-start gap-2.5">
                <span aria-hidden="true" className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-card text-xs font-semibold text-foreground tabular-nums ring-1 ring-border">
                  {formatNumber(index + 1, locale)}
                </span>
                <span className="min-w-0">{t(step)}</span>
              </li>
            ))}
          </ol>

          {secret.state === 'loading' && (
            <div className="flex flex-col items-center gap-3">
              <Skeleton className="size-56 rounded-2xl" />
              <Skeleton className="h-5 w-64" />
            </div>
          )}
          {secret.state === 'failed' && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>
                <span className="block">{secret.alreadySet ? t('enroll.alreadySet') : <Worded text={secret.message} />}</span>
                <Link to={secret.alreadySet ? '/login/totp' : '/login'} replace className="font-medium underline underline-offset-4">
                  {secret.alreadySet ? t('enroll.useCode') : t('login.restart')}
                </Link>
              </AlertDescription>
            </Alert>
          )}
          {secret.state === 'ready' && (
            <div className="grid gap-4">
              <figure className="mx-auto grid justify-items-center gap-3">
                <div className="rounded-2xl border bg-white p-3 shadow-raised">
                  <QRCodeSVG
                    value={secret.enrollment.otpauthUri}
                    size={192}
                    level="M"
                    marginSize={2}
                    bgColor="#FFFFFF"
                    fgColor="#000000"
                    title={t('enroll.qrLabel')}
                    role="img"
                    aria-label={t('enroll.qrLabel')}
                  />
                </div>
                <figcaption className="text-xs text-muted-foreground">{t('enroll.qrCaption')}</figcaption>
              </figure>
              <div className="grid gap-2">
                <Label htmlFor="secret">{t('enroll.manual')}</Label>
                <div className="flex gap-2">
                  <code id="secret" dir="ltr" className="flex min-h-9 flex-1 items-center rounded-lg border border-border-strong bg-muted/50 px-3 py-1.5 font-mono text-sm font-medium tracking-wide break-normal select-all">
                    {groupSecret(secret.enrollment.secret)}
                  </code>
                  <Button type="button" variant="outline" size="icon" onClick={() => void copy(secret.enrollment.secret)} aria-label={copied ? t('common.copied') : t('enroll.copy')}>
                    {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                  </Button>
                </div>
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
              <Label htmlFor="otp">{t('enroll.code')}</Label>
              <CodeInput id="otp" value={step.code} onValueChange={step.change} disabled={step.busy || secret.state !== 'ready'} aria-invalid={Boolean(step.problem)} />
            </div>
            {step.problem && (
              <Alert variant="destructive">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription>
                  <Worded text={step.problem} />
                </AlertDescription>
              </Alert>
            )}
            <Button type="submit" size="lg" gradient className="w-full" disabled={step.busy || secret.state !== 'ready'}>
              {step.busy ? t('totp.checking') : t('enroll.submit')}
            </Button>
          </form>
        </CardContent>
      </Card>
    </AuthLayout>
  );
}
