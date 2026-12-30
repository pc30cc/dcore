import type { AdminFlag, FlagRuleName } from '@app/shared';
import { Server, TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { useWording } from '@/i18n/useWording';
import { numberInput, useDigitsFollowLocale } from '@/lib/appConfigForm';
import { digitsTyped, usePlanChoices } from '@/lib/campaigns';
import { flagBody, flagFormOf, flagKeys, flagServerProblems, newFlagForm, redigitFlag, storeFlag, useFlags, writeFlag, type FlagField, type FlagForm, type FlagProblems } from '@/lib/flags';
import { focusFirstTypingInput } from '@/lib/dialogFocus';
import { formatPlain } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { onlyCountry } from '@/lib/market';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { CountryPicker } from './CountryPicker';
import { CheckPills } from './parts';

const SHARES = [0, 10, 50, 100] as const;


/**
 * A new flag (its key fixed once saved), or a flag's change: the note, on or
 * off, the share of people, and who it reaches. A flag the server reads
 * takes only the rules the server can check (`rules`); the others are not
 * offered.
 */
export function FlagDialog({
  flag,
  createKey,
  rules,
  onClose,
  onCloseAutoFocus,
}: {
  /** The flag to change; null for a new one. */
  flag: AdminFlag | null;
  /** A new flag of the server's catalogue: its key is given. */
  createKey?: string | undefined;
  /** The rules a server flag accepts; null for an app flag (every rule). */
  rules: readonly FlagRuleName[] | null;
  onClose: () => void;
  /** Where focus goes once it closes (the row's menu it was opened from). */
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const { t, locale } = useI18n();
  const creating = flag === null;
  const [form, setForm] = useState<FlagForm>(() => (flag ? flagFormOf(flag, locale) : newFlagForm(locale, createKey)));
  useDigitsFollowLocale(locale, redigitFlag, setForm);
  const [problems, setProblems] = useState<FlagProblems>({});
  const [notice, setNotice] = useWording();
  const [busy, setBusy] = useState(false);
  const plans = usePlanChoices(form.plans, locale, useFlags().data?.plans);
  const allows = (rule: FlagRuleName) => rules === null || rules.includes(rule);
  const set = (patch: Partial<FlagForm>) => setForm((current) => ({ ...current, ...patch }));
  const err = (field: FlagField) => (problems[field] ? t(problems[field].key, problems[field].values) : undefined);
  const server = rules !== null;

  async function save(event: FormEvent) {
    event.preventDefault();
    const checked = flagBody(form, { creating, serverRules: rules, ...(flag ? { baseRev: flag.rev } : {}) });
    if ('problems' in checked) {
      setProblems(checked.problems);
      return;
    }
    setProblems({});
    setNotice(null);
    setBusy(true);
    try {
      const answer = await writeFlag(form.key.trim(), checked.body);
      storeFlag(answer.flag);
      showToast((t) => t(answer.sideEffects === 'failed' ? 'common.sideEffectsLate' : 'flags.saved'));
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict' && failure.reason === 'stale') {
        showToast((t) => t('flags.conflict'), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: flagKeys.list });
        onClose();
      } else if (failure.code === 'conflict' && failure.reason === 'flag_exists') {
        setProblems({ key: { key: 'flags.error.keyTaken' } });
      } else if (failure.code === 'field_invalid' || failure.code === 'validation_failed') {
        const placed = flagServerProblems(failure.errors);
        setProblems(placed.problems);
        if (placed.unplaced) setNotice((t, lang) => problemText(failure, t, lang));
      } else setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent wide onOpenAutoFocus={focusFirstTypingInput} {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}>
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {creating ? t('flags.dialog.new') : t('flags.dialog.edit')}
            {server && (
              <Badge variant="info">
                <Server aria-hidden="true" />
                {t('flags.server')}
              </Badge>
            )}
          </DialogTitle>
          <DialogDescription className="sr-only">{creating ? t('flags.dialog.new') : t('flags.dialog.edit')}</DialogDescription>
        </DialogHeader>
        <form id="flag-form" onSubmit={(event) => void save(event)} noValidate className="grid gap-5">
          <fieldset disabled={busy} className="grid min-w-0 gap-5">
            <div className="grid gap-5 sm:grid-cols-2">
              <Field id="flag-key" label={t('flags.key')} error={err('key')}>
                {(control) =>
                  creating && createKey === undefined ? (
                    <Input {...control} dir="ltr" className="font-mono" autoComplete="off" spellCheck={false} maxLength={64} value={form.key} onChange={(event) => set({ key: event.target.value.toLowerCase() })} />
                  ) : (
                    <Input {...control} dir="ltr" readOnly className="bg-muted/50 font-mono" value={form.key} />
                  )
                }
              </Field>
              <Field id="flag-note" label={t('flags.note')}>
                {(control) => <Input {...control} maxLength={200} autoComplete="off" value={form.description} onChange={(event) => set({ description: event.target.value })} />}
              </Field>
            </div>
            <label className={cn('flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm font-medium transition-colors', form.enabled && 'border-primary-line bg-primary-soft')}>
              <span id="flag-on">{t('flags.on')}</span>
              <Switch checked={form.enabled} onCheckedChange={(enabled) => set({ enabled })} aria-labelledby="flag-on" />
            </label>
            <Field id="flag-share" label={t('flags.share')} error={err('percent')}>
              {(control) => (
                <div className="flex flex-wrap items-center gap-2">
                  <Input {...control} {...numberInput} className="w-24" value={form.percent} onChange={(event) => set({ percent: digitsTyped(event.target.value, locale) })} />
                  {SHARES.map((share) => (
                    <Button key={share} type="button" size="sm" variant="outline" onClick={() => set({ percent: formatPlain(share, locale) })}>
                      {t('flags.percent', { value: share })}
                    </Button>
                  ))}
                </div>
              )}
            </Field>
            <div className="grid gap-5 border-t pt-5">
              {onlyCountry === null && allows('countries') && <CountryPicker id="flag-countries" label={t('flags.countries')} value={form.countries} onChange={(countries) => set({ countries })} />}
              {allows('stores') && (
                <div className="grid gap-2">
                  <span className="text-sm font-medium">{t('flags.stores')}</span>
                  <CheckPills label={t('flags.stores')} options={['play', 'bazaar'] as const} value={form.stores} text={(store) => t(`store.${store}`)} onChange={(stores) => set({ stores })} />
                </div>
              )}
              {allows('versions') && (
                <div className="grid grid-cols-2 gap-3 sm:max-w-md">
                  <Field id="flag-min" label={t('flags.minVersion')} error={err('minVersion')}>
                    {(control) => <Input {...control} {...numberInput} value={form.minVersion} onChange={(event) => set({ minVersion: digitsTyped(event.target.value, locale) })} />}
                  </Field>
                  <Field id="flag-max" label={t('flags.maxVersion')} error={err('maxVersion')}>
                    {(control) => <Input {...control} {...numberInput} value={form.maxVersion} onChange={(event) => set({ maxVersion: digitsTyped(event.target.value, locale) })} />}
                  </Field>
                </div>
              )}
              {allows('plans') && plans.keys.length > 0 && (
                <div className="grid gap-2">
                  <span className="text-sm font-medium">{t('flags.plans')}</span>
                  <CheckPills label={t('flags.plans')} options={plans.keys} value={form.plans} text={plans.name} onChange={(chosen) => set({ plans: chosen })} />
                  {err('plans') && <p className="text-sm text-destructive">{err('plans')}</p>}
                </div>
              )}
            </div>
          </fieldset>
          {notice && (
            <p className="flex items-start gap-2 text-sm text-destructive" role="alert">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <Worded text={notice} />
            </p>
          )}
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="flag-form" disabled={busy}>
            {busy ? t('common.saving') : creating ? t('flags.create') : t('settings.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
