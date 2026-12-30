import { ADMIN_CONFIG_BOUNDS, CRASH_REPORTS_DEFAULT, NEWS_SETTINGS_DEFAULT, type AdminConfigItem, type AppConfig, type Locale } from '@app/shared';
import { Bug, RadioTower } from 'lucide-react';
import { useId, useState } from 'react';
import { Field } from '@/components/form/Field';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import {
  CRASH_KEEP_DAYS_FIELD,
  CRASH_PER_DAY_FIELD,
  crashReportsCheck,
  crashReportsFormOf,
  inDigitsOf,
  NEWS_MINUTES_FIELD,
  newsCheck,
  newsFormOf,
  numberInput,
  useDigitsFollowLocale,
  type CrashReportsForm,
  type NewsForm,
  type Problems,
} from '@/lib/appConfigForm';
import { latestChange } from '@/lib/appSettings';
import { asciiDigits, formatPlain } from '@/lib/format';
import { problemOf, SwitchRow, useSaver, useWritable, type CardNotice } from './ConfigCards';
import { SettingsCard } from './SettingsCard';

/** The cards of `/app/config` about how the app and the server keep in touch: news without Google, and crash reports. */

const same = (a: string, b: string) => asciiDigits(a.trim()) === asciiDigits(b);

const newsInDigitsOf = (form: NewsForm, locale: Locale): NewsForm => ({ ...form, checkMinutes: inDigitsOf(form.checkMinutes, locale) });

/**
 * News without Google: the switch (off, pushes go by FCM alone), how often
 * a phone asks (a higher number slows every phone down at once), and
 * whether a phone may keep a quiet connection that tells it right away.
 */
export function NewsSettingsCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  // No stored row (an older database): what the server goes by without one.
  const stored = (item.value ?? NEWS_SETTINGS_DEFAULT) as AppConfig['news.settings'];
  const [initial, setInitial] = useState(() => newsFormOf(stored, (n) => formatPlain(n, locale)));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, newsInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item);
  const dirty = form.enabled !== initial.enabled || form.live !== initial.live || !same(form.checkMinutes, initial.checkMinutes);
  const { min, max } = ADMIN_CONFIG_BOUNDS.news.checkMinutes;
  const { saving, save } = useSaver(notice, setFieldErrors, (_, path) => (path === NEWS_MINUTES_FIELD ? { min, max } : null));

  function edit(next: NewsForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function submit() {
    const checked = newsCheck(form);
    setProblems(checked.problems);
    if (!checked.value) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    void save([{ item, value: checked.value }]);
  }

  return (
    <SettingsCard
      icon={RadioTower}
      title={t('appConfig.news.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => edit(initial)}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.news.about')}</p>
      <SwitchRow id={`${id}-enabled`} label={t('appConfig.news.switch')} checked={form.enabled} onChange={(enabled) => edit({ ...form, enabled })} />
      <Field
        id={`${id}-minutes`}
        label={t('appConfig.news.minutes')}
        hint={`${t('appConfig.news.minutesHint')} ${t('appConfig.range', { min: formatPlain(min, locale), max: formatPlain(max, locale) })}`}
        error={problemOf(problems, t, NEWS_MINUTES_FIELD) ?? problemOf(fieldErrors, t, NEWS_MINUTES_FIELD)}
      >
        {(control) => <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.checkMinutes} onChange={(event) => edit({ ...form, checkMinutes: event.target.value })} />}
      </Field>
      <div className="grid gap-2">
        <SwitchRow id={`${id}-live`} label={t('appConfig.news.live')} checked={form.live} onChange={(live) => edit({ ...form, live })} />
        <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.news.liveHint')}</p>
      </div>
    </SettingsCard>
  );
}

const crashReportsInDigitsOf = (form: CrashReportsForm, locale: Locale): CrashReportsForm => ({
  ...form,
  perDay: inDigitsOf(form.perDay, locale),
  keepDays: inDigitsOf(form.keepDays, locale),
});

/** The app's crash reports: the switch (off, the app sends and keeps none), a phone's reports a day, and how long a fault stays. */
export function CrashReportsCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = (item.value ?? CRASH_REPORTS_DEFAULT) as AppConfig['crash.reports'];
  const [initial, setInitial] = useState(() => crashReportsFormOf(stored, (n) => formatPlain(n, locale)));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, crashReportsInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item);
  const dirty = form.enabled !== initial.enabled || !same(form.perDay, initial.perDay) || !same(form.keepDays, initial.keepDays);
  const bounds = ADMIN_CONFIG_BOUNDS.crashReports;
  const { saving, save } = useSaver(notice, setFieldErrors, (_, path) => (path === CRASH_PER_DAY_FIELD ? bounds.perDay : path === CRASH_KEEP_DAYS_FIELD ? bounds.keepDays : null));
  const range = ({ min, max }: { min: number; max: number }) => t('appConfig.range', { min: formatPlain(min, locale), max: formatPlain(max, locale) });
  const errorAt = (field: string) => problemOf(problems, t, field) ?? problemOf(fieldErrors, t, field);

  function edit(next: CrashReportsForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function submit() {
    const checked = crashReportsCheck(form);
    setProblems(checked.problems);
    if (!checked.value) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    void save([{ item, value: checked.value }]);
  }

  return (
    <SettingsCard
      icon={Bug}
      title={t('appConfig.crash.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => edit(initial)}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.crash.about')}</p>
      <SwitchRow id={`${id}-enabled`} label={t('appConfig.crash.switch')} checked={form.enabled} onChange={(enabled) => edit({ ...form, enabled })} />
      <div className="grid gap-5 sm:grid-cols-2">
        <Field id={`${id}-per-day`} label={t('appConfig.crash.perDay')} hint={`${t('appConfig.crash.perDayHint')} ${range(bounds.perDay)}`} error={errorAt(CRASH_PER_DAY_FIELD)}>
          {(control) => <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.perDay} onChange={(event) => edit({ ...form, perDay: event.target.value })} />}
        </Field>
        <Field id={`${id}-keep-days`} label={t('appConfig.crash.keepDays')} hint={`${t('appConfig.crash.keepDaysHint')} ${range(bounds.keepDays)}`} error={errorAt(CRASH_KEEP_DAYS_FIELD)}>
          {(control) => <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.keepDays} onChange={(event) => edit({ ...form, keepDays: event.target.value })} />}
        </Field>
      </div>
    </SettingsCard>
  );
}
