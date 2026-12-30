import { SUPPORT_SETTINGS_BOUNDS, type AdminSupportSettings, type SupportCategory } from '@app/shared';
import { ChevronDown, Info, X } from 'lucide-react';
import { useId, useState } from 'react';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { saveSupportSettings, supportCategories, supportKeys, useSupportSettings } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { SettingsCard } from '../app/SettingsCard';
import { RowStepper } from '../users/gift/Stepper';

type TimesForm = Pick<AdminSupportSettings, 'defaultHours' | 'categoryHours' | 'autoCloseDays' | 'maxOpen'>;
type Main = 'defaultHours' | 'autoCloseDays' | 'maxOpen';
type Range = { min: number; max: number };

/** The three questions, in their order. */
const QUESTIONS: readonly { field: Main; ask: MessageKey; hint: MessageKey; unit: 'supportSettings.hours' | 'supportSettings.days' | 'supportSettings.requests'; bounds: Range }[] = [
  { field: 'defaultHours', ask: 'supportSettings.defaultHours', hint: 'supportSettings.defaultHours.hint', unit: 'supportSettings.hours', bounds: SUPPORT_SETTINGS_BOUNDS.hours },
  { field: 'autoCloseDays', ask: 'supportSettings.autoClose', hint: 'supportSettings.autoClose.hint', unit: 'supportSettings.days', bounds: SUPPORT_SETTINGS_BOUNDS.autoCloseDays },
  { field: 'maxOpen', ask: 'supportSettings.maxOpen', hint: 'supportSettings.maxOpen.hint', unit: 'supportSettings.requests', bounds: SUPPORT_SETTINGS_BOUNDS.maxOpen },
];

const formOf = ({ defaultHours, categoryHours, autoCloseDays, maxOpen }: AdminSupportSettings): TimesForm => ({ defaultHours, categoryHours, autoCloseDays, maxOpen });

/** A form in one spelling: the topics in their own order, whatever order they were chosen in. */
const spelled = (form: TimesForm): string => JSON.stringify([form.defaultHours, form.autoCloseDays, form.maxOpen, supportCategories.map((code) => form.categoryHours[code] ?? null)]);

/** The fields a refusal names, each with the bounds it is held to; `placed` when every one has a place here. */
function problemsOf(issues: readonly { pointer: string }[]): { problems: Partial<Record<Main | SupportCategory, Range>>; placed: boolean } {
  const problems: Partial<Record<Main | SupportCategory, Range>> = {};
  let placed = issues.length > 0;
  for (const { pointer } of issues) {
    const [top, sub] = pointer.split('/').slice(1);
    const question = QUESTIONS.find((it) => it.field === top);
    const topic = top === 'categoryHours' ? supportCategories.find((code) => code === sub) : undefined;
    if (question) problems[question.field] = question.bounds;
    else if (topic) problems[topic] = SUPPORT_SETTINGS_BOUNDS.hours;
    else placed = false;
  }
  return { problems, placed };
}

/** How soon the team answers, when a quiet talk closes, how many one person may have open: a question and a number each. */
export function TimesCard({ manager }: { manager: boolean }) {
  const settings = useSupportSettings();
  if (settings.isPending)
    return (
      <div className="overflow-hidden rounded-2xl border bg-card shadow-card">
        <TableSkeleton rows={3} />
      </div>
    );
  // Read once, they stay with what is being typed when reading them again fails.
  if (settings.isError && !settings.data) return <LoadError error={settings.error} onRetry={() => void settings.refetch()} />;
  // A new version (a save here, a read again after a conflict) starts the form again from it.
  return <Times key={settings.data.version} settings={settings.data} manager={manager} />;
}

function Times({ settings, manager }: { settings: AdminSupportSettings; manager: boolean }) {
  const { t, locale } = useI18n();
  const id = useId();
  const initial = formOf(settings);
  const [form, setForm] = useState(initial);
  const [problems, setProblems] = useState<Partial<Record<Main | SupportCategory, Range>>>({});
  const [notice, setNotice] = useWording();
  const [saving, setSaving] = useState(false);
  // Whoever only reads them has them open: a card that cannot be changed has no button that works.
  const [topics, setTopics] = useState(!manager);
  const own = supportCategories.filter((code) => form.categoryHours[code] !== undefined);

  function change(next: Partial<TimesForm>, field: Main | SupportCategory) {
    setProblems(({ [field]: _gone, ...rest }) => rest);
    setForm((current) => ({ ...current, ...next }));
  }

  async function save() {
    setNotice(null);
    setSaving(true);
    try {
      const saved = await saveSupportSettings({ baseVersion: settings.version, ...form });
      queryClient.setQueryData(supportKeys.settings, saved);
      showToast((t) => t('common.saved'));
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict') {
        // Changed meanwhile: the card starts again from what is kept now.
        showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: supportKeys.settings });
      } else {
        // A number past the server's bounds (they may be newer than this page's) is said at its own place.
        const found = problemsOf(failure.code === 'field_invalid' || failure.code === 'validation_failed' ? failure.errors : []);
        setProblems(found.problems);
        if (Object.keys(found.problems).some((field) => (supportCategories as readonly string[]).includes(field))) setTopics(true);
        if (!found.placed) setNotice((t, lang) => problemText(failure, t, lang));
      }
    } finally {
      setSaving(false);
    }
  }

  const problemId = (field: Main | SupportCategory) => (problems[field] ? `${id}-${field}` : undefined);
  const problem = (field: Main | SupportCategory) =>
    problems[field] && (
      <p id={problemId(field)} role="alert" className="text-sm text-destructive">
        {t('supportSettings.range', problems[field])}
      </p>
    );
  return (
    <SettingsCard
      className="rounded-2xl"
      title={t('supportSettings.times')}
      writable={manager}
      dirty={spelled(form) !== spelled(initial)}
      saving={saving}
      notice={notice}
      changed={{ updatedAt: settings.updatedAt, updatedBy: settings.updatedBy }}
      onSubmit={() => void save()}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setNotice(null);
      }}
    >
      {QUESTIONS.map(({ field, ask, hint, unit, bounds }) => (
        <div key={field} className="grid gap-2.5">
          <div className="grid gap-0.5">
            <h3 className="text-[0.9375rem] leading-6 font-semibold">{t(ask)}</h3>
            <p className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{t(hint)}</p>
          </div>
          <RowStepper label={t(ask)} value={form[field]} text={t(unit, { count: form[field] })} {...bounds} disabled={!manager || saving} problem={problemId(field)} onChange={(value) => change({ [field]: value }, field)} className="w-full sm:w-52" />
          {problem(field)}
        </div>
      ))}
      <div className="-mx-5 border-y">
        <button
          type="button"
          aria-expanded={topics}
          aria-controls={`${id}-topics`}
          onClick={() => setTopics(!topics)}
          className="flex min-h-13 w-full items-center gap-3 px-5 py-2.5 text-start transition-colors duration-160 ease-standard hover:bg-accent"
        >
          <span className="grid min-w-0 flex-1">
            <span className="text-sm leading-6 font-medium">{t('supportSettings.categoryHours')}</span>
            {!topics && own.length > 0 && (
              <span className="truncate text-[0.8125rem] leading-[1.6] text-muted-foreground">{own.map((code) => `${t(`supportCategory.${code}`)}: ${t('supportSettings.hours', { count: form.categoryHours[code] ?? 0 })}`).join(locale === 'fa' ? '، ' : ', ')}</span>
            )}
          </span>
          <ChevronDown className={cn('size-5 shrink-0 text-muted-foreground transition-transform duration-240 ease-standard', topics && 'rotate-180')} aria-hidden="true" />
        </button>
        {topics && (
          <ul id={`${id}-topics`} className="grid animate-in gap-3 px-5 pt-1.5 pb-4 duration-240 ease-enter fade-in-0">
            {supportCategories.map((code) => {
              const hours = form.categoryHours[code];
              const name = t(`supportCategory.${code}`);
              return (
                <li key={code} className="grid gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 text-sm">{name}</span>
                    {hours !== undefined && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={!manager || saving}
                        onClick={() => {
                          const { [code]: _gone, ...rest } = form.categoryHours;
                          change({ categoryHours: rest }, code);
                        }}
                        aria-label={t('supportSettings.sameAsRestFor', { name })}
                        title={t('supportSettings.sameAsRest')}
                      >
                        <X aria-hidden="true" />
                      </Button>
                    )}
                    <RowStepper
                      label={name}
                      value={hours ?? null}
                      text={hours === undefined ? t('supportSettings.sameAsRest') : t('supportSettings.hours', { count: hours })}
                      {...SUPPORT_SETTINGS_BOUNDS.hours}
                      start={form.defaultHours}
                      disabled={!manager || saving}
                      problem={problemId(code)}
                      onChange={(value) => change({ categoryHours: { ...form.categoryHours, [code]: value } }, code)}
                      className="w-44 shrink-0"
                    />
                  </div>
                  {problem(code)}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <p className="flex items-start gap-2 text-[0.8125rem] leading-[1.6] text-muted-foreground">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {t('supportSettings.retention', { days: settings.retentionDays })}
      </p>
    </SettingsCard>
  );
}
