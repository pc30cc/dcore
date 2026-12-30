import { ADMIN_CONFIG_BOUNDS, PHOTO_RULES_DEFAULT, type AdminConfigItem, type AdminReasons, type AppConfig, type Locale } from '@app/shared';
import { TriangleAlert } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { inDigitsOf, numberInput, typedNumber, useDigitsFollowLocale } from '@/lib/appConfigForm';
import { appKeys, PHOTO_RULES_KEY, putConfig, storeConfigItem, usePhotoRules } from '@/lib/appSettings';
import { formatPlain } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys } from '@/lib/queries';
import { showToast } from '@/lib/toast';

/**
 * The photo rules, beside the queue they shape (for `content.write`):
 * whether a photo or a profile video can be refused for its dress, and the
 * minutes the oldest photo may wait before the team is warned.
 */
export function PhotoRulesDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const rules = usePhotoRules();
  const item = rules.data?.items.find((held) => held.key === PHOTO_RULES_KEY);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('photos.rules')}</DialogTitle>
          <DialogDescription className="sr-only">{t('photos.rules')}</DialogDescription>
        </DialogHeader>
        {rules.isPending ? (
          <TableSkeleton rows={2} />
        ) : rules.isError ? (
          <LoadError error={rules.error} onRetry={() => void rules.refetch()} />
        ) : (
          item && <RulesForm key={item.version} item={item} onClose={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface RulesFormState {
  dress: boolean;
  minutes: string;
}

const redigit = (form: RulesFormState, locale: Locale): RulesFormState => ({ ...form, minutes: inDigitsOf(form.minutes, locale) });

function RulesForm({ item, onClose }: { item: AdminConfigItem; onClose: () => void }) {
  const { t, locale } = useI18n();
  const id = useId();
  const [form, setForm] = useState<RulesFormState>(() => {
    // Without a row (a database older than the setting), what the servers go by.
    const stored = (item.value as AppConfig['photos.rules'] | null) ?? PHOTO_RULES_DEFAULT;
    return { dress: stored.dress, minutes: formatPlain(stored.alert_minutes, locale) };
  });
  const [refused, setRefused] = useState(false);
  const [notice, setNotice] = useWording();
  const [saving, setSaving] = useState(false);
  useDigitsFollowLocale(locale, redigit, setForm);
  const { min, max } = ADMIN_CONFIG_BOUNDS.photoAlertMinutes;
  const range = t('appConfig.range', { min: formatPlain(min, locale), max: formatPlain(max, locale) });

  async function save(event: FormEvent) {
    event.preventDefault();
    const minutes = typedNumber(form.minutes);
    const fits = minutes !== null && minutes >= min && minutes <= max;
    setRefused(!fits);
    if (!fits || saving) return;
    setNotice(null);
    setSaving(true);
    try {
      storeConfigItem(await putConfig(PHOTO_RULES_KEY, { dress: form.dress, alert_minutes: minutes }, item.version));
      // The reasons this browser offers follow at once; another reviewer's follow when theirs are read again.
      queryClient.setQueryData<AdminReasons>(queryKeys.reasons, (held) => (held ? { ...held, photoRules: { dress: form.dress, alertMinutes: minutes } } : held));
      showToast((t) => t('common.saved'));
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict' && failure.reason === 'settings_changed') {
        showToast((t) => t('settings.conflict'), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: appKeys.photoRules });
      } else setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void save(event)} noValidate className="grid gap-5">
      <fieldset disabled={saving} className="grid min-w-0 gap-5">
        <div className="flex items-start justify-between gap-4 rounded-lg border bg-muted/40 p-4">
          <div className="grid gap-1">
            <label htmlFor={`${id}-dress`} className="text-sm font-medium">
              {t('photos.rules.dress')}
            </label>
            <p id={`${id}-dress-help`} className="text-xs leading-relaxed text-muted-foreground">
              {t('photos.rules.dress.help')}
            </p>
          </div>
          <Switch id={`${id}-dress`} className="mt-0.5" checked={form.dress} aria-describedby={`${id}-dress-help`} onCheckedChange={(dress) => setForm((held) => ({ ...held, dress }))} />
        </div>
        <Field
          id={`${id}-minutes`}
          label={t('photos.rules.minutes')}
          hint={`${t('photos.rules.minutes.hint')} ${range}`}
          error={refused ? t('appConfig.error.range', { min: formatPlain(min, locale), max: formatPlain(max, locale) }) : undefined}
        >
          {(control) => (
            <Input
              {...control}
              {...numberInput}
              className="w-28 tabular-nums"
              value={form.minutes}
              onChange={(event) => {
                setRefused(false);
                setForm((held) => ({ ...held, minutes: inDigitsOf(event.target.value, locale) }));
              }}
            />
          )}
        </Field>
      </fieldset>
      {notice && (
        <p className="flex items-start gap-2 text-sm text-destructive" role="alert">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <Worded text={notice} />
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={saving}>
          {saving ? t('common.saving') : t('settings.save')}
        </Button>
      </DialogFooter>
    </form>
  );
}
