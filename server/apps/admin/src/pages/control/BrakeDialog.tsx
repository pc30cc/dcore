import { brakeEnd, brakeTimes, type AdminBrakeList, type BrakeId, type BrakeTime } from '@app/shared';
import { KeyRound, TriangleAlert, Users, Zap } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { brakeAbout, brakeSoon } from '@/components/control/brakes';
import { rowId } from '@/components/control/row';
import { namesOf } from '@/components/control/undo';
import { controlTitle } from '@/components/control/words';
import { Field } from '@/components/form/Field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { closeBrakes } from '@/lib/brakes';
import { formatNumber } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { momentText } from '@/lib/moments';
import { problemText } from '@/lib/problemText';
import { can } from '@/lib/session';
import { useStatsLive } from '@/lib/stats';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';

const MESSAGE_MAX = 500;

/**
 * On a phone the buttons stay at the foot of the sheet, at the thumb,
 * however long the question is and while the words are typed; what stands
 * over them passes under their edge. As wide as the sheet, and over the room
 * it leaves at its foot.
 */
const FOOT =
  'max-sm:sticky max-sm:-bottom-(--room) max-sm:z-10 max-sm:-mx-6 max-sm:-mb-(--room) max-sm:bg-popover max-sm:px-6 max-sm:pb-(--room) max-sm:[--room:calc(1.25rem+env(safe-area-inset-bottom))] ' +
  'max-sm:before:pointer-events-none max-sm:before:absolute max-sm:before:inset-x-0 max-sm:before:bottom-full max-sm:before:h-5 max-sm:before:bg-linear-to-t max-sm:before:from-popover max-sm:before:to-transparent';

/** A refusal comes into sight over that foot when it comes, wherever the sheet stands. */
const intoSight = (refusal: HTMLElement | null) => refusal?.scrollIntoView({ block: 'nearest' });

/**
 * Closing one thing: for how long is chosen before the button, never after
 * it, and nothing else ends it. What it does not do, and what it leaves
 * people in, is said here, where it is decided. For one that is closed
 * already it asks how much longer.
 */
export function BrakeDialog({
  id,
  open,
  closed,
  list,
  nowMs,
  onClose,
}: {
  id: BrakeId;
  open: boolean;
  /** It is closed when this is asked. */
  closed: boolean;
  list: AdminBrakeList;
  /** By the server's clock. */
  nowMs: number;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const online = useStatsLive(can(me, 'dashboard.read')).data?.online;
  const baseId = useId();
  // As it was asked: the answer to the button arrives before the dialog is gone.
  const [longer] = useState(closed);
  const [time, setTime] = useState<BrakeTime>('three_hours');
  const [signupsToo, setSignupsToo] = useState(false);
  const [message, setMessage] = useState(list.message.fa ?? '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useWording();
  const name = controlTitle(t, id);
  const signupsOpen = list.items.some((item) => item.id === 'open.signups' && !item.closed);
  const [offersSignups] = useState(id === 'open.uploads' && signupsOpen);

  async function close() {
    const ids: BrakeId[] = [id, ...(signupsToo && signupsOpen ? (['open.signups'] as const) : [])];
    setBusy(true);
    setNotice(null);
    try {
      await closeBrakes(ids, time, id === 'app.closed' ? { fa: message.trim() } : undefined);
      showToast((t, locale) => t(longer ? 'brakes.done.longer' : 'brakes.done.closed', { name: namesOf(ids)(t, locale) }));
      onClose();
    } catch (error) {
      setNotice((t, locale) => problemText(asApiError(error), t, locale));
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent
        // A column on a phone: in a grid the foot could not leave its own row.
        className="max-sm:flex max-sm:scroll-pb-44 max-sm:flex-col max-sm:*:shrink-0"
        onCloseAutoFocus={(event) => {
          // The button that opened it may be another one now: the row's first hand takes the keyboard.
          event.preventDefault();
          document.getElementById(rowId(id))?.querySelector('button')?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t(longer ? 'brakes.ask.longer' : 'brakes.ask', { name })}</DialogTitle>
          <DialogDescription className="text-pretty">{brakeAbout(t, id)}</DialogDescription>
        </DialogHeader>

        <fieldset disabled={busy} className="grid min-w-0 gap-2.5">
          <legend className={cn('mb-2.5 text-sm font-semibold', longer && 'sr-only')}>{t('brakes.for')}</legend>
          <div className="grid grid-cols-2 gap-2.5">
            {brakeTimes.map((option) => {
              const ends = brakeEnd(option, nowMs);
              return (
                <label
                  key={option}
                  className={cn(
                    'grid min-h-16 cursor-pointer content-center gap-0.5 rounded-xl border px-3.5 py-2.5 transition-colors duration-160 ease-standard has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
                    time === option ? 'border-primary-line bg-primary-soft' : 'border-border-strong hover:bg-muted',
                  )}
                >
                  <input type="radio" name={`${baseId}-for`} value={option} checked={time === option} onChange={() => setTime(option)} className="sr-only" />
                  <span className={cn('text-[0.9375rem] leading-6 font-semibold', time === option && 'text-primary')}>{t(`brakes.for.${option}`)}</span>
                  <span className="text-xs leading-5 text-muted-foreground">{ends === null ? t('brakes.for.ends.open') : momentText(t, ends, nowMs, locale)}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {offersSignups && (
          <label htmlFor={`${baseId}-signups`} className="flex cursor-pointer items-start gap-3 rounded-xl bg-warning-soft px-4 py-3">
            <input id={`${baseId}-signups`} type="checkbox" checked={signupsToo} disabled={busy} onChange={(event) => setSignupsToo(event.target.checked)} aria-labelledby={`${baseId}-signups-name`} aria-describedby={`${baseId}-signups-why`} className="mt-1 size-4.5 shrink-0 accent-[var(--warning)]" />
            <span className="grid gap-0.5">
              <span id={`${baseId}-signups-name`} className="text-sm leading-6 font-semibold text-warning">
                {t('brakes.also.signups')}
              </span>
              <span id={`${baseId}-signups-why`} className="text-[0.8125rem] leading-[1.7] text-warning">
                {t('brakes.also.signups.why')}
              </span>
            </span>
          </label>
        )}

        {id === 'open.signups' && !longer && (
          <div className="flex items-start gap-3 rounded-xl bg-warning-soft px-4 py-3 text-warning">
            <KeyRound className="mt-1 size-4.5 shrink-0" strokeWidth={1.9} aria-hidden="true" />
            <div className="grid gap-1 text-[0.8125rem] leading-[1.7] text-pretty">
              <p>{t('brakes.codes')}</p>
              <p>{t('brakes.codes.caps', { phone: formatNumber(list.codes.numberDaily, locale), hour: formatNumber(list.codes.iranHourly, locale) })}</p>
              {can(me, 'config.providers') && (
                <Link to="/app/providers" className="inline-flex w-fit items-center font-semibold underline underline-offset-4 max-lg:min-h-10">
                  {t('brakes.codes.link')}
                </Link>
              )}
            </div>
          </div>
        )}

        {id === 'app.closed' && !longer && typeof online === 'number' && online > 0 && (
          <p className="flex items-center gap-3 rounded-xl bg-warning-soft px-4 py-3 text-sm leading-6 font-medium text-warning">
            <Users className="size-4.5 shrink-0" strokeWidth={1.9} aria-hidden="true" />
            {t('brakes.online', { n: formatNumber(online, locale) })}
          </p>
        )}

        {id === 'app.closed' && (
          <Field id={`${baseId}-message`} label={t('brakes.message')} hint={t('brakes.message.hint')}>
            {(control) => <Textarea {...control} lang="fa" dir="auto" rows={3} maxLength={MESSAGE_MAX} disabled={busy} value={message} onChange={(event) => setMessage(event.target.value)} />}
          </Field>
        )}

        {notice && (
          <Alert ref={intoSight} variant="destructive">
            <TriangleAlert aria-hidden="true" />
            <AlertDescription>
              <Worded text={notice} />
            </AlertDescription>
          </Alert>
        )}

        <DialogFooter className={cn('sm:items-center', FOOT)}>
          <p className="flex items-center gap-2 text-[0.8125rem] leading-[1.7] text-muted-foreground sm:me-auto">
            <Zap className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="text-balance">{brakeSoon(t, id)}</span>
          </p>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="button" variant="destructive" disabled={busy} onClick={() => void close()} aria-label={longer || busy ? undefined : t('brakes.close.for', { name })} className="min-w-20 dark:bg-destructive-dot dark:text-background dark:hover:bg-destructive-dot/90">
            {busy ? t('brakes.busy') : t(longer ? 'brakes.keep' : 'brakes.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
