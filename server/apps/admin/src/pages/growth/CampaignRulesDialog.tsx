import { CAMPAIGN_DAY, CAMPAIGN_RATE, type AdminCampaignSettings, type Locale } from '@app/shared';
import { Lock, TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { useWording } from '@/i18n/useWording';
import { inDigitsOf, numberInput, typedNumber, useDigitsFollowLocale } from '@/lib/appConfigForm';
import { campaignKeys, saveCampaignSettings, useCampaignSettings } from '@/lib/campaigns';
import { focusFirstTypingInput } from '@/lib/dialogFocus';
import { formatPlain } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { TimeSelect } from './parts';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';

/**
 * The sending rules of every campaign: the quiet hours (local time), the
 * pushes a minute and the campaigns that may start in a day. Changed with
 * `campaigns.send`; the rate also needs `config.write` (it weighs on the
 * whole service).
 */
export function CampaignRulesDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const settings = useCampaignSettings();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* Read already (a dialog opened again): the first field that takes typing, the cursor after its text, nothing selected. */}
      <DialogContent onOpenAutoFocus={focusFirstTypingInput}>
        <DialogHeader>
          <DialogTitle>{t('campaigns.rules')}</DialogTitle>
          <DialogDescription className="sr-only">{t('campaigns.rules')}</DialogDescription>
        </DialogHeader>
        {settings.isPending ? (
          <TableSkeleton rows={3} />
        ) : settings.isError ? (
          <LoadError error={settings.error} onRetry={() => void settings.refetch()} />
        ) : (
          <RulesForm key={settings.data.version} settings={settings.data} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface RulesForm {
  quiet: boolean;
  start: string;
  end: string;
  rate: string;
  maxPerDay: string;
}

function formOf(settings: AdminCampaignSettings, locale: Locale): RulesForm {
  return {
    quiet: settings.quietHours !== null,
    start: settings.quietHours?.start ?? '22:00',
    end: settings.quietHours?.end ?? '09:00',
    rate: formatPlain(settings.ratePerMinute, locale),
    maxPerDay: formatPlain(settings.maxPerDay, locale),
  };
}

const redigit = (form: RulesForm, locale: Locale): RulesForm => ({ ...form, rate: inDigitsOf(form.rate, locale), maxPerDay: inDigitsOf(form.maxPerDay, locale) });

type RulesProblems = Partial<Record<'quiet' | 'rate' | 'maxPerDay', string>>;

function RulesForm({ settings, onClose }: { settings: AdminCampaignSettings; onClose: () => void }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const sender = can(me, 'campaigns.send');
  const rateWriter = sender && can(me, 'config.write');
  const [form, setForm] = useState(() => formOf(settings, locale));
  const [problems, setProblems] = useState<RulesProblems>({});
  const [notice, setNotice] = useWording();
  const [saving, setSaving] = useState(false);
  useDigitsFollowLocale(locale, redigit, setForm);
  const set = (patch: Partial<RulesForm>) => setForm((current) => ({ ...current, ...patch }));

  async function save(event: FormEvent) {
    event.preventDefault();
    const found: RulesProblems = {};
    if (form.quiet && form.start === form.end) found.quiet = t('campaignRules.error.empty');
    const rate = typedNumber(form.rate);
    if (rate === null || rate < CAMPAIGN_RATE.min || rate > CAMPAIGN_RATE.max) found.rate = t('campaign.error.range', { min: formatPlain(CAMPAIGN_RATE.min, locale), max: formatPlain(CAMPAIGN_RATE.max, locale) });
    const maxPerDay = typedNumber(form.maxPerDay);
    if (maxPerDay === null || maxPerDay < CAMPAIGN_DAY.min || maxPerDay > CAMPAIGN_DAY.max) found.maxPerDay = t('campaign.error.range', { min: CAMPAIGN_DAY.min, max: CAMPAIGN_DAY.max });
    setProblems(found);
    if (Object.keys(found).length > 0) return;
    setNotice(null);
    setSaving(true);
    try {
      const saved = await saveCampaignSettings({
        baseVersion: settings.version,
        quietHours: form.quiet ? { start: form.start, end: form.end } : null,
        ratePerMinute: rate,
        maxPerDay,
      });
      queryClient.setQueryData(campaignKeys.settings, saved);
      showToast((t) => t('campaignRules.saved'));
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict') {
        showToast((t) => t('campaignRules.conflict'), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: campaignKeys.settings });
      } else setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void save(event)} noValidate className="grid gap-5">
      {!sender && (
        <Badge variant="muted" className="justify-self-start">
          <Lock aria-hidden="true" />
          {t('settings.readOnlyBadge')}
        </Badge>
      )}
      <fieldset disabled={!sender || saving} className="grid min-w-0 gap-5">
        <div className="grid gap-3 rounded-lg border bg-muted/40 p-4">
          <label className="flex items-center justify-between gap-3 text-sm font-medium">
            <span id="rules-quiet">{t('campaignRules.quiet')}</span>
            <Switch checked={form.quiet} onCheckedChange={(quiet) => set({ quiet })} aria-labelledby="rules-quiet" />
          </label>
          {form.quiet && (
            <div className="grid grid-cols-2 gap-3">
              <Field id="rules-from" label={t('campaignRules.from')} error={problems.quiet}>
                {(control) => <TimeSelect {...control} className="w-full" value={form.start} onChange={(start) => set({ start })} />}
              </Field>
              <Field id="rules-to" label={t('campaignRules.to')}>
                {(control) => <TimeSelect {...control} className="w-full" value={form.end} onChange={(end) => set({ end })} />}
              </Field>
            </div>
          )}
        </div>
        <div className="grid gap-5 sm:grid-cols-2 sm:gap-y-2">
          <Field
            id="rules-rate"
            className="sm:row-span-3 sm:grid-rows-subgrid sm:[&>label]:self-end"
            label={
              // Read-only for a sender without config.write: the lock says why it does not take typing.
              sender && !rateWriter ? (
                <span className="inline-flex flex-wrap items-center gap-2">
                  {t('campaignRules.rate')}
                  <Badge variant="muted" className="font-normal">
                    <Lock aria-hidden="true" />
                    {t('settings.readOnlyBadge')}
                  </Badge>
                </span>
              ) : (
                t('campaignRules.rate')
              )
            }
            error={problems.rate}
          >
            {(control) => (
              <Input {...control} {...numberInput} disabled={!rateWriter} value={form.rate} onChange={(event) => set({ rate: inDigitsOf(event.target.value, locale) })} />
            )}
          </Field>
          <Field id="rules-day" className="sm:row-span-3 sm:grid-rows-subgrid sm:[&>label]:self-end" label={t('campaignRules.maxPerDay')} error={problems.maxPerDay}>
            {(control) => <Input {...control} {...numberInput} value={form.maxPerDay} onChange={(event) => set({ maxPerDay: inDigitsOf(event.target.value, locale) })} />}
          </Field>
        </div>
      </fieldset>
      {notice && (
        <p className="flex items-start gap-2 text-sm text-destructive" role="alert">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <Worded text={notice} />
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          {sender ? t('common.cancel') : t('common.close')}
        </Button>
        {sender && (
          <Button type="submit" disabled={saving}>
            {saving ? t('common.saving') : t('settings.save')}
          </Button>
        )}
      </DialogFooter>
    </form>
  );
}
