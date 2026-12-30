import { PENALTY_MAX_DAYS, type AdminDeviceBanCreate, type DeviceBanKind } from '@app/shared';
import { useId, useState, type FormEvent } from 'react';
import { DayField } from '@/components/form/DayField';
import { Field } from '@/components/form/Field';
import { ChoiceChips } from '@/components/moderation/ChoiceChips';
import { PersonPick } from '@/components/moderation/PersonPick';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { banExpiries, banExpiry, banKinds, fullNumber, lacksCountryCode, type BanExpiry } from '@/lib/deviceBans';
import { todayDay } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { usePersonPick } from '@/lib/personPick';
import { problemText } from '@/lib/problemText';
import { showToast } from '@/lib/toast';
import { TickList } from './ChoiceList';

type From = 'user' | 'phone';
const FROM: Readonly<Record<From, MessageKey>> = { user: 'deviceBans.from.user', phone: 'deviceBans.from.phone' };
const LENGTHS: Readonly<Record<BanExpiry, MessageKey>> = { permanent: 'action.permanent', '30d': 'action.preset.30d', '1y': 'deviceBans.preset.1y', date: 'action.preset.date' };
const REASON_MAX = 500;

/** What is wrong, by the field it is said at (keys, worded when drawn: a language switch words them again). */
type Problems = Partial<Record<'who' | 'kinds' | 'phone' | 'date' | 'reason', MessageKey>>;
const REFUSED: Readonly<Record<string, Problems>> = {
  nothing_to_ban: { kinds: 'deviceBans.error.nothing' },
  phone_invalid: { phone: 'deviceBans.error.phone' },
  ends_in_past: { date: 'action.error.untilPast' },
  ends_too_far: { date: 'action.error.untilFar' },
};

/**
 * Closing the app to a person's phone, number and Google account, or to a
 * number alone: whose, until when and why. `number`: one that was looked
 * up and is not blocked, filled in already.
 */
export function BlockDialog({ number, onDone, onClose }: { number?: string | undefined; onDone: () => void; onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const person = usePersonPick();
  const [from, setFrom] = useState<From>(number === undefined ? 'user' : 'phone');
  const [kinds, setKinds] = useState<DeviceBanKind[]>([...banKinds]);
  const [phone, setPhone] = useState(number ?? '');
  const [expiry, setExpiry] = useState<BanExpiry>('permanent');
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const say = (key: MessageKey | undefined) => key && t(key, { years: Math.floor(PENALTY_MAX_DAYS / 365) });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const full = fullNumber(phone);
    const end = banExpiry(expiry, date, Date.now());
    const found: Problems = {
      ...(from === 'user' && person.id === undefined ? { who: 'deviceBans.error.user' as const } : {}),
      ...(from === 'user' && kinds.length === 0 ? { kinds: 'deviceBans.error.kinds' as const } : {}),
      ...(from === 'phone' && !full ? { phone: 'form.required' as const } : from === 'phone' && lacksCountryCode(full) ? { phone: 'deviceBans.error.phone' as const } : {}),
      ...(end.error ? { date: end.error } : {}),
      ...(reason.trim() ? {} : { reason: 'form.required' as const }),
    };
    setProblems(found);
    if (Object.keys(found).length > 0 || busy || (from === 'user' && (person.looking || person.nobody))) return;
    setBusy(true);
    try {
      const rest = { ...(end.expiresAt ? { expiresAt: end.expiresAt } : {}), reason: reason.trim() };
      const body: AdminDeviceBanCreate = from === 'user' ? { from, user: person.id!, kinds, ...rest } : { from, phone: full, ...rest };
      await apiRequest('/v1/admin/device-bans', { method: 'POST', body });
      showToast((t) => t('deviceBans.created'));
      onDone();
    } catch (error) {
      const failure = asApiError(error);
      const refused = failure.code === 'not_found' && !person.who ? { who: 'deviceBans.error.noUser' as const } : REFUSED[failure.errors[0]?.code ?? ''];
      if (refused) setProblems(refused);
      else showToast((t, locale) => problemText(failure, t, locale), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('deviceBans.new')}</DialogTitle>
          <DialogDescription>{t('deviceBans.new.hint')}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={(event) => void submit(event)} noValidate>
          <Segmented
            label={t('deviceBans.from')}
            value={from}
            options={['user', 'phone'] as const}
            text={(option) => t(FROM[option])}
            onChange={(option) => {
              setFrom(option);
              setProblems({});
            }}
            className="w-full"
          />
          {from === 'user' ? (
            <>
              <PersonPick person={person} label={t('deviceBans.who')} error={say(problems.who)} onType={() => setProblems({})} />
              {/* Which of theirs: asked once somebody is chosen. */}
              {person.id !== undefined && !person.nobody && (
                <TickList
                  label={t('deviceBans.field.kinds')}
                  values={kinds}
                  options={banKinds.map((kind) => ({ value: kind, label: t(`banKind.${kind}` as MessageKey) }))}
                  error={say(problems.kinds)}
                  onChange={(next) => {
                    setKinds(next);
                    setProblems({});
                  }}
                />
              )}
            </>
          ) : (
            <Field id={`${id}-phone`} label={t('deviceBans.field.phone')} error={say(problems.phone)}>
              {(control) => (
                <Input
                  {...control}
                  type="tel"
                  dir="ltr"
                  inputMode="tel"
                  className="rtl:text-right"
                  value={phone}
                  onChange={(event) => {
                    setPhone(event.target.value);
                    setProblems({});
                  }}
                  autoComplete="off"
                />
              )}
            </Field>
          )}
          <div className="grid gap-2.5">
            <ChoiceChips label={t('deviceBans.field.expires')} value={expiry} options={banExpiries} text={(choice) => t(LENGTHS[choice])} onChange={setExpiry} />
            {expiry === 'date' && (
              <Field id={`${id}-date`} label={t('action.date')} error={say(problems.date)}>
                {(control) => <DayField {...control} value={date} min={todayDay()} onChange={setDate} />}
              </Field>
            )}
          </div>
          <Field id={`${id}-reason`} label={t('deviceBans.field.reason')} hint={t('deviceBans.field.reason.hint')} error={say(problems.reason)}>
            {(control) => <Textarea {...control} dir="auto" rows={2} maxLength={REASON_MAX} value={reason} onChange={(event) => setReason(event.target.value)} />}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="destructive" disabled={busy}>
              {busy ? t('common.saving') : t('deviceBans.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
