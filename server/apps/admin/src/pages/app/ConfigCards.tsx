import {
  ADMIN_CONFIG_BOUNDS,
  EMERGENCY_NUMBERS_MAX,
  emergencyKinds,
  DECK_QUICK_PASS_MS_DEFAULT,
  HIDDEN_CONTACTS_DEFAULT,
  PROFILE_LINKS_DEFAULT,
  profileLinkKinds,
  OPENER_DEFAULT,
  OPENER_IDEAS_COUNT,
  OPENER_MAX,
  SAFETY_COUNTRIES_MAX,
  type AdminConfigItem,
  type AdminConfigKey,
  type AppConfig,
  type EmergencyKind,
  type Locale,
} from '@app/shared';
import { Archive, ArrowLeft, ArrowRight, BellRing, Earth, Eye, EyeOff, Gauge, ImagePlay, Link2, Lock, MessageCircleQuestionMark, Phone, Plus, Scale, ScanFace, ShieldAlert, Siren, Smartphone, Timer, Trash2, UserPlus, Video, Wrench } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Field } from '@/components/form/Field';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import type { Translate, Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import {
  closedBySave,
  countriesCheck,
  countriesFormOf,
  countryCode,
  emergencyCheck,
  emergencyFormOf,
  emergencyInDigitsOf,
  emergencyNumberRow,
  emergencyServerProblems,
  emergencyShape,
  FACE_CHECK_DAYS_FIELD,
  faceCheckCheck,
  faceCheckFormOf,
  fieldsInDigitsOf,
  gifCheck,
  gifFormOf,
  hideCheck,
  hideFormOf,
  hideLimitNames,
  inDigitsOf,
  legalCheck,
  legalFormOf,
  legalInDigitsOf,
  legalTexts,
  limitNames,
  limitsCheck,
  limitsFormOf,
  MAINTENANCE_MESSAGE_MAX,
  maintenanceFormOf,
  maintenanceProblems,
  maintenanceValue,
  newRowId,
  NUDGE_HOURS_FIELD,
  nudgeCheck,
  nudgeFormOf,
  numberInput,
  PROFILE_VIDEO_SECONDS_FIELD,
  profileVideoCheck,
  profileVideoFormOf,
  QUICK_PASS_MS_FIELD,
  quickPassCheck,
  quickPassFormOf,
  raisedRequired,
  raisedTexts,
  retentionCheck,
  retentionKeys,
  retentionUnit,
  serverProblems,
  SPAM_FIELDS,
  SPAM_RATIO_PERCENT,
  spamBounds,
  spamCheck,
  spamFormOf,
  spamInDigitsOf,
  storeOfVersionKey,
  typedNumber,
  units,
  useDigitsFollowLocale,
  versionsCheck,
  versionsFormOf,
  versionsInDigitsOf,
  versionStores,
  VIEW_ONCE_DAYS_FIELD,
  viewOnceCheck,
  viewOnceFormOf,
  wordedProblems,
  type CountriesForm,
  type EmergencyForm,
  type EmergencyNumberRow,
  type FaceCheckForm,
  type GifForm,
  type HideForm,
  type HideLimitName,
  type LegalForm,
  type LegalText,
  type LimitName,
  type NudgeForm,
  type ProfileVideoForm,
  type Problem,
  type Problems,
  type RetentionKey,
  type SpamForm,
  type QuickPassForm,
  type StoredSpam,
  type Stores,
  type ViewOnceForm,
} from '@/lib/appConfigForm';
import { appKeys, latestChange, putConfig, storeConfigItem } from '@/lib/appSettings';
import { asciiDigits, formatPlain, languageName, listOf, regionName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { onlyCountry } from '@/lib/market';
import { openerFormOf, openerIdeaRow, openerIdeasCheck, sameIdeas, type OpenerForm, type OpenerIdeaRow } from '@/lib/openerForm';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { LocalizedInputs } from '../content/CatalogParts';
import { SettingsCard } from './SettingsCard';

/**
 * The cards of `/app/config`. Each holds one form over its settings and
 * saves only those, with the versions they were read at. A save the API
 * refuses at a field shows there; one refused because another admin saved
 * meanwhile reloads the card. The page keys each card by its versions, so a
 * save (or a newer read) starts it again from the stored values; a change of
 * the panel's language redraws the numbers in its digits, keeping edits.
 */

export interface CardNotice {
  notice: Wording | null;
  setNotice: (notice: Wording | null) => void;
}

type Items = Partial<Record<AdminConfigKey, AdminConfigItem>>;

interface Pending {
  title: string;
  body: ReactNode;
  action: string;
  destructive?: boolean;
  run: () => void;
}

/** Whether the admin may write a setting (the API checks it again). */
// eslint-disable-next-line react-refresh/only-export-components
export function useWritable(...items: AdminConfigItem[]): boolean {
  const { me } = useSession();
  return items.length > 0 && items.every((item) => item.write !== null && can(me, item.write));
}

/** A card without fields of its own: a refusal at a field is said in the footer alone. */
const ignoreFields = (_fields: Problems): void => undefined;

/** A field's problem worded in the panel's language of this render (problems are kept as data). */
// eslint-disable-next-line react-refresh/only-export-components
export const problemOf = (problems: Problems, t: Translate, field: string): string | undefined => {
  const problem = problems[field];
  return problem ? t(problem.key, problem.values) : undefined;
};

/**
 * Saves settings one after another, stopping at the first refusal; what was
 * saved is stored at the end (the card then starts again from it).
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useSaver({ setNotice }: CardNotice, onFields: (fields: Problems) => void, bounds?: (key: AdminConfigKey, path: string) => { min: number; max: number } | null) {
  const [saving, setSaving] = useState(false);
  async function save(
    entries: readonly {
      item: AdminConfigItem;
      value: unknown;
      prefix?: string;
    }[],
  ): Promise<boolean> {
    setSaving(true);
    setNotice(null);
    const saved: AdminConfigItem[] = [];
    try {
      for (const entry of entries) saved.push(await putConfig(entry.item.key, entry.value, entry.item.version));
      showToast((t) => t('common.saved'));
      return true;
    } catch (error) {
      const failure = asApiError(error);
      const entry = entries[saved.length];
      if (failure.code === 'conflict' && failure.reason === 'settings_changed') {
        showToast((t) => t('settings.conflict'), 'error', 6_000);
        for (const key of [appKeys.config, appKeys.profileVideo, appKeys.opener]) void queryClient.invalidateQueries({ queryKey: key });
      } else if (failure.code === 'field_invalid' && entry) {
        onFields(serverProblems(failure.errors, entry.prefix ?? '', (path) => bounds?.(entry.item.key, path) ?? null));
        setNotice((t) => t('form.fixMarked'));
      } else {
        setNotice((t, lang) => problemText(failure, t, lang));
      }
      return false;
    } finally {
      setSaving(false);
      for (const item of saved) storeConfigItem(item);
    }
  }
  return { saving, save };
}

function ConfirmPending({ pending, saving, onClose, children, confirmDisabled }: { pending: Pending | null; saving: boolean; onClose: () => void; children?: ReactNode; confirmDisabled?: boolean }) {
  return (
    <ConfirmDialog
      open={pending !== null}
      onOpenChange={(open) => !open && !saving && onClose()}
      title={pending?.title ?? ''}
      description={pending?.body}
      confirmLabel={pending?.action ?? ''}
      destructive={pending?.destructive ?? false}
      busy={saving}
      confirmDisabled={confirmDisabled ?? false}
      onConfirm={() => pending?.run()}
    >
      {children}
    </ConfirmDialog>
  );
}

/** A switch with its label on the start side, as one bordered row that takes the brand's soft tint while on. */
export function SwitchRow({ id, label, checked, onChange, children }: { id: string; label: string; checked: boolean; onChange: (on: boolean) => void; children?: ReactNode }) {
  return (
    <div className={cn('flex min-h-12 items-center gap-3 rounded-lg border px-4 py-2.5 transition-colors', checked ? 'border-primary-line bg-primary-soft' : 'bg-card')}>
      <label htmlFor={id} className="min-w-0 flex-1 text-sm font-medium">
        {label}
      </label>
      {children}
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

/** The small semibold heading of a group inside a card (a legend). */
const GROUP = 'text-[0.8125rem] font-semibold text-secondary-foreground';

const VERSION_FIELDS = ['required', 'recommended'] as const;
const CALL_KINDS = ['audio', 'video'] as const;
/** The maintenance message's languages, Persian first. */
const MESSAGE_LOCALES: readonly Locale[] = ['fa', 'en', 'tr'];

// ─── App versions ─────────────────────────────────────────────────────────

export function VersionsCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = item.value as AppConfig['app.min_version'];
  const plain = (n: number) => formatPlain(n, locale);
  const [initial, setInitial] = useState(() => versionsFormOf(stored, plain));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, versionsInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const [pending, setPending] = useState<{
    value: AppConfig['app.min_version'];
    raised: { store: Stores; code: number }[];
  } | null>(null);
  const [typed, setTyped] = useState<Partial<Record<Stores, string>>>({});
  const writable = useWritable(item);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const { saving, save } = useSaver(notice, setFieldErrors, () => ({
    min: 0,
    max: ADMIN_CONFIG_BOUNDS.versionCodeMax,
  }));
  const storeName = (store: Stores) => t(`store.${storeOfVersionKey[store]}`);

  function set(store: Stores, field: 'required' | 'recommended', value: string) {
    setForm({ ...form, [store]: { ...form[store], [field]: value } });
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function submit() {
    const checked = versionsCheck(form);
    setProblems(checked.problems);
    if (!checked.value) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    const raised = raisedRequired(stored, checked.value);
    if (raised.length > 0) {
      setTyped({});
      setPending({ value: checked.value, raised });
    } else void save([{ item, value: checked.value }]);
  }

  const confirmed = pending?.raised.every((r) => typedNumber(typed[r.store] ?? '') === r.code) ?? false;

  return (
    <SettingsCard
      className="lg:col-span-2"
      icon={Smartphone}
      title={t('appConfig.versions.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <div className="grid divide-y">
        {versionStores.map((store) => (
          <div key={store} className="grid items-start gap-3 py-4 first:pt-0 last:pb-0 sm:grid-cols-[minmax(7rem,10rem)_minmax(0,12rem)_minmax(0,12rem)]">
            <span className="text-sm font-semibold sm:pt-8">{storeName(store)}</span>
            <div className="grid grid-cols-2 gap-3 sm:contents">
              {VERSION_FIELDS.map((field) => {
                const key = `${store}/${field}`;
                return (
                  <Field
                    key={field}
                    id={`${id}-${key}`}
                    label={t(field === 'required' ? 'appConfig.versions.required' : 'appConfig.versions.suggested')}
                    error={problemOf(problems, t, key) ?? problemOf(fieldErrors, t, key)}
                  >
                    {(control) => (
                      <Input
                        {...control}
                        {...numberInput}
                        aria-label={t(field === 'required' ? 'appConfig.versions.requiredOf' : 'appConfig.versions.suggestedOf', { store: storeName(store) })}
                        className="tabular-nums"
                        value={form[store][field]}
                        onChange={(event) => set(store, field, event.target.value)}
                      />
                    )}
                  </Field>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => !open && !saving && setPending(null)}
        title={t('appConfig.versions.confirm.title')}
        description={
          <ul className="grid gap-2">
            {pending?.raised.map((r) => (
              <li key={r.store}>
                {t('appConfig.versions.confirm', {
                  code: formatPlain(r.code, locale),
                  store: storeName(r.store),
                })}
              </li>
            ))}
          </ul>
        }
        confirmLabel={t('appConfig.versions.confirm.action')}
        destructive
        busy={saving}
        confirmDisabled={!confirmed}
        onConfirm={() => {
          if (!pending || !confirmed) return;
          void save([{ item, value: pending.value }]).then(() => setPending(null));
        }}
      >
        <div className="grid gap-3">
          {pending?.raised.map((r) => (
            <Field
              key={r.store}
              id={`${id}-type-${r.store}`}
              label={t('appConfig.versions.confirm.type', {
                code: formatPlain(r.code, locale),
                store: storeName(r.store),
              })}
            >
              {(control) => <Input {...control} {...numberInput} className="tabular-nums" value={typed[r.store] ?? ''} onChange={(event) => setTyped({ ...typed, [r.store]: event.target.value })} />}
            </Field>
          ))}
        </div>
      </ConfirmDialog>
    </SettingsCard>
  );
}

// ─── Maintenance ──────────────────────────────────────────────────────────

export function MaintenanceCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = item.value as AppConfig['app.maintenance'];
  const [initial] = useState(() => maintenanceFormOf(stored));
  const [form, setForm] = useState(initial);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const writable = useWritable(item);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const { saving, save } = useSaver(notice, setFieldErrors);

  function submit() {
    const found = maintenanceProblems(form);
    setProblems(found);
    if (Object.keys(found).length > 0) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    const value = maintenanceValue(form);
    if (value.enabled && !stored.enabled) {
      setPending({
        title: t('appConfig.maintenance.confirm.title'),
        body: t('appConfig.maintenance.confirm'),
        action: t('settings.turnOn'),
        destructive: true,
        run: () => void save([{ item, value }]).then(() => setPending(null)),
      });
    } else void save([{ item, value }]);
  }

  return (
    <SettingsCard
      className="lg:col-span-2"
      icon={Wrench}
      tone={stored.enabled ? 'red' : 'neutral'}
      title={t('appConfig.maintenance.title')}
      badges={
        stored.enabled && (
          <Badge variant="destructive" dot>
            {t('appConfig.maintenance.on')}
          </Badge>
        )
      }
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <SwitchRow
        id={`${id}-on`}
        label={t('appConfig.maintenance.switch')}
        checked={form.enabled}
        onChange={(enabled) => {
          setForm({ ...form, enabled });
          notice.setNotice(null);
        }}
      />
      <div className="grid gap-4 lg:grid-cols-3">
        {MESSAGE_LOCALES.map((lang) => {
          const field = `message/${lang}`;
          return (
            <Field
              key={lang}
              id={`${id}-${lang}`}
              label={
                <span className="flex w-full items-center gap-2">
                  <span className="flex-1">
                    {t('appConfig.maintenance.message', {
                      language: languageName(lang, locale),
                    })}
                  </span>
                  <span className="text-xs font-normal text-muted-foreground tabular-nums">
                    {t('form.counter', {
                      count: [...form.message[lang]].length,
                      max: MAINTENANCE_MESSAGE_MAX,
                    })}
                  </span>
                </span>
              }
              error={problemOf(problems, t, field) ?? problemOf(fieldErrors, t, field)}
            >
              {(control) => (
                <Textarea
                  {...control}
                  lang={lang}
                  dir={lang === 'fa' ? 'rtl' : 'ltr'}
                  rows={3}
                  placeholder={t('appConfig.maintenance.placeholder')}
                  value={form.message[lang]}
                  onChange={(event) => {
                    setForm({
                      ...form,
                      message: { ...form.message, [lang]: event.target.value },
                    });
                    setProblems({});
                    notice.setNotice(null);
                  }}
                />
              )}
            </Field>
          );
        })}
      </div>
      <ConfirmPending pending={pending} saving={saving} onClose={() => setPending(null)} />
    </SettingsCard>
  );
}

// ─── Sign-up ──────────────────────────────────────────────────────────────

export function SignupCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, dir } = useI18n();
  const Onward = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const { me } = useSession();
  const id = useId();
  const stored = item.value as AppConfig['onboarding.waitlist'];
  const [enabled, setEnabled] = useState(stored.enabled);
  const [pending, setPending] = useState<Pending | null>(null);
  const writable = useWritable(item);
  const { saving, save } = useSaver(notice, ignoreFields);

  function submit() {
    const value = { enabled };
    if (enabled && !stored.enabled) {
      setPending({
        title: t('appConfig.signup.confirm.title'),
        body: t('appConfig.signup.confirm'),
        action: t('settings.turnOn'),
        run: () => void save([{ item, value }]).then(() => setPending(null)),
      });
    } else void save([{ item, value }]);
  }

  return (
    <SettingsCard
      icon={UserPlus}
      title={t('appConfig.signup.title')}
      writable={writable}
      dirty={enabled !== stored.enabled}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setEnabled(stored.enabled);
        notice.setNotice(null);
      }}
    >
      <SwitchRow
        id={`${id}-waitlist`}
        label={t('appConfig.signup.waitlist')}
        checked={enabled}
        onChange={(on) => {
          setEnabled(on);
          notice.setNotice(null);
        }}
      />
      {can(me, 'moderation.read') && (
        <Link to="/moderation/profiles" className="inline-flex w-fit items-center gap-1.5 rounded-sm text-[0.8125rem] font-semibold text-primary hover:underline">
          {t('nav.profiles')}
          <Onward className="size-3.5" aria-hidden="true" />
        </Link>
      )}
      <ConfirmPending pending={pending} saving={saving} onClose={() => setPending(null)} />
    </SettingsCard>
  );
}

// ─── Calls ────────────────────────────────────────────────────────────────

export function CallsCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t } = useI18n();
  const id = useId();
  const stored = item.value as AppConfig['calls.enabled'];
  const [form, setForm] = useState(stored);
  const [pending, setPending] = useState<Pending | null>(null);
  const writable = useWritable(item);
  const { saving, save } = useSaver(notice, ignoreFields);

  function submit() {
    const off = CALL_KINDS.filter((kind) => stored[kind] && !form[kind]);
    if (off.length > 0) {
      const which = off.length === 2 ? 'both' : off[0] === 'audio' ? 'audio' : 'video';
      const kind = t(`appConfig.calls.kind.${which}`);
      setPending({
        title: t(`appConfig.calls.confirm.title.${which}`),
        body: t('appConfig.calls.confirm', { kind }),
        action: t('settings.turnOff'),
        destructive: true,
        run: () => void save([{ item, value: form }]).then(() => setPending(null)),
      });
    } else void save([{ item, value: form }]);
  }

  return (
    <SettingsCard
      icon={Phone}
      title={t('appConfig.calls.title')}
      writable={writable}
      dirty={form.audio !== stored.audio || form.video !== stored.video}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(stored);
        notice.setNotice(null);
      }}
    >
      {CALL_KINDS.map((kind) => (
        <SwitchRow
          key={kind}
          id={`${id}-${kind}`}
          label={t(kind === 'audio' ? 'appConfig.calls.audio' : 'appConfig.calls.video')}
          checked={form[kind]}
          onChange={(on) => {
            setForm({ ...form, [kind]: on });
            notice.setNotice(null);
          }}
        />
      ))}
      <ConfirmPending pending={pending} saving={saving} onClose={() => setPending(null)} />
    </SettingsCard>
  );
}

// ─── Profile links ────────────────────────────────────────────────────────

/** `profile.links`: which links the app shows and takes; a missing row reads as both on, as the API serves it. */
export function ProfileLinksCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t } = useI18n();
  const id = useId();
  const stored = (item.value as AppConfig['profile.links'] | null) ?? PROFILE_LINKS_DEFAULT;
  const [form, setForm] = useState(stored);
  const writable = useWritable(item);
  const { saving, save } = useSaver(notice, ignoreFields);

  return (
    <SettingsCard
      icon={Link2}
      title={t('appConfig.profileLinks.title')}
      writable={writable}
      dirty={profileLinkKinds.some((kind) => form[kind] !== stored[kind])}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={() => void save([{ item, value: { instagram: form.instagram, spotify: form.spotify } }])}
      onDiscard={() => {
        setForm(stored);
        notice.setNotice(null);
      }}
    >
      {profileLinkKinds.map((kind) => (
        <SwitchRow
          key={kind}
          id={`${id}-${kind}`}
          label={t(kind === 'instagram' ? 'appConfig.profileLinks.instagram' : 'appConfig.profileLinks.spotify')}
          checked={form[kind]}
          onChange={(on) => {
            setForm({ ...form, [kind]: on });
            notice.setNotice(null);
          }}
        />
      ))}
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.profileLinks.hint')}</p>
    </SettingsCard>
  );
}

// ─── Countries ────────────────────────────────────────────────────────────

const UNIT_LABEL: Record<(typeof units)[number], MessageKey> = {
  km: 'appConfig.countries.unit.km',
  mi: 'appConfig.countries.unit.mi',
};

export function CountriesCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = item.value as AppConfig['signup.countries'];
  const [initial] = useState(() => countriesFormOf(stored));
  const [form, setForm] = useState<CountriesForm>(initial);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const writable = useWritable(item);
  const strip = (f: CountriesForm) =>
    JSON.stringify({
      ...f,
      countries: f.countries.map(({ rowId: _, ...row }) => ({
        ...row,
        code: countryCode(row.code),
      })),
    });
  const dirty = strip(form) !== strip(initial);
  const { saving, save } = useSaver(notice, setFieldErrors);
  const name = (code: string) => (/^[A-Z]{2}$/.test(countryCode(code)) ? regionName(countryCode(code), locale) : '');

  function update(next: CountriesForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function setRow(index: number, patch: Partial<CountriesForm['countries'][number]>) {
    update({
      ...form,
      countries: form.countries.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    });
  }

  function submit() {
    const checked = countriesCheck(form);
    setProblems(checked.problems);
    if (!checked.value) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    const value = checked.value;
    const closed = closedBySave(stored, value);
    const places = [...closed.codes.map((code) => regionName(code, locale)), ...(closed.others ? [t('appConfig.countries.confirm.others')] : [])];
    if (places.length > 0) {
      setPending({
        title: t('appConfig.countries.confirm.title'),
        body: t('appConfig.countries.confirm', {
          places: listOf(places, locale),
        }),
        action: t('appConfig.countries.confirm.action'),
        destructive: true,
        run: () => void save([{ item, value }]).then(() => setPending(null)),
      });
    } else void save([{ item, value }]);
  }

  return (
    <SettingsCard
      className="lg:col-span-2"
      icon={Earth}
      title={t('appConfig.countries.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <SwitchRow id={`${id}-others`} label={t('appConfig.countries.others')} checked={form.defaultAllowed} onChange={(on) => update({ ...form, defaultAllowed: on })}>
        <span className="text-sm text-muted-foreground">{t(form.defaultAllowed ? 'appConfig.countries.open' : 'appConfig.countries.closed')}</span>
      </SwitchRow>
      {form.countries.length > 0 && (
        <div className="overflow-hidden rounded-xl border">
          <div className="hidden grid-cols-[minmax(0,1fr)_8rem_9rem_2.25rem] gap-3 border-b bg-muted px-4 py-2 text-xs font-medium text-muted-foreground md:grid" aria-hidden="true">
            <span>{t('appConfig.countries.col.country')}</span>
            <span>{t('appConfig.countries.col.unit')}</span>
            <span>{t('appConfig.countries.col.signup')}</span>
            <span />
          </div>
          <ul className="grid divide-y">
            {form.countries.map((row, i) => {
              const error = problemOf(problems, t, `countries/${i}/code`) ?? problemOf(fieldErrors, t, `countries/${i}/code`) ?? problemOf(fieldErrors, t, `countries/${i}`);
              const label = name(row.code) || t('appConfig.countries.code');
              return (
                <li key={row.rowId} className="grid grid-cols-[minmax(0,1fr)_6.5rem] items-center gap-3 p-3 md:grid-cols-[minmax(0,1fr)_8rem_9rem_2.25rem] md:items-start md:px-4 md:py-2.5">
                  <div className="grid gap-1">
                    <div className="flex items-center gap-3">
                      <Input
                        dir="ltr"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={2}
                        aria-label={t('appConfig.countries.code')}
                        aria-invalid={Boolean(error)}
                        aria-describedby={error ? `${id}-${row.rowId}-error` : undefined}
                        className="w-16 shrink-0 text-center font-mono uppercase"
                        value={row.code}
                        onChange={(event) => setRow(i, { code: event.target.value.toUpperCase() })}
                      />
                      <span dir="auto" className="min-w-0 flex-1 truncate text-sm font-medium">
                        {name(row.code)}
                      </span>
                    </div>
                    {error && (
                      <p id={`${id}-${row.rowId}-error`} className="text-sm text-destructive">
                        {error}
                      </p>
                    )}
                  </div>
                  <NativeSelect
                    className="h-9 text-sm"
                    aria-label={t('appConfig.countries.unitIn', {
                      country: label,
                    })}
                    value={row.unit}
                    onChange={(event) => setRow(i, { unit: event.target.value as (typeof units)[number] })}
                  >
                    {units.map((unit) => (
                      <option key={unit} value={unit}>
                        {t(UNIT_LABEL[unit])}
                      </option>
                    ))}
                  </NativeSelect>
                  <label className="flex h-9 items-center gap-2 text-sm">
                    <Switch
                      checked={row.allowed}
                      onCheckedChange={(allowed) => setRow(i, { allowed })}
                      aria-label={t('appConfig.countries.signupIn', {
                        country: label,
                      })}
                    />
                    <span className={row.allowed ? 'text-secondary-foreground' : 'text-muted-foreground'}>{t(row.allowed ? 'appConfig.countries.open' : 'appConfig.countries.closed')}</span>
                  </label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="col-start-2 row-start-1 justify-self-end text-muted-foreground hover:text-destructive md:col-start-auto md:row-start-auto md:justify-self-auto"
                    aria-label={t('appConfig.countries.remove', {
                      country: label,
                    })}
                    onClick={() =>
                      update({
                        ...form,
                        countries: form.countries.filter((_, j) => j !== i),
                      })
                    }
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {writable && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          disabled={form.countries.length >= 300}
          onClick={() =>
            update({
              ...form,
              countries: [
                ...form.countries,
                {
                  rowId: newRowId(),
                  code: '',
                  allowed: !form.defaultAllowed,
                  unit: 'km',
                  language: '',
                },
              ],
            })
          }
        >
          <Plus aria-hidden="true" />
          {t('appConfig.countries.add')}
        </Button>
      )}
      <ConfirmPending pending={pending} saving={saving} onClose={() => setPending(null)} />
    </SettingsCard>
  );
}

// ─── Emergency numbers ────────────────────────────────────────────────────

const emergencyKindLabel: Readonly<Record<EmergencyKind, MessageKey>> = {
  emergency: 'appConfig.emergency.kind.emergency',
  police: 'appConfig.emergency.kind.police',
  ambulance: 'appConfig.emergency.kind.ambulance',
  fire: 'appConfig.emergency.kind.fire',
  helpline: 'appConfig.emergency.kind.helpline',
};

/**
 * One list of numbers (a country's or the fallback): each a kind and a
 * number, 1 to `EMERGENCY_NUMBERS_MAX` of them; the last one stays (a
 * country without numbers is removed instead). Without a `place` they are
 * the only list there is, and no country is named.
 */
function EmergencyNumbersEditor({
  id,
  place,
  rows,
  country,
  problems,
  writable,
  onChange,
}: {
  id: string;
  place: string | null;
  rows: readonly EmergencyNumberRow[];
  /** The country's row, or null for the fallback. */
  country: number | null;
  problems: readonly Problems[];
  writable: boolean;
  onChange: (rows: EmergencyNumberRow[]) => void;
}) {
  const { t } = useI18n();
  const at = country === null ? 'fallback' : `countries/${String(country)}/numbers`;
  const problemAt = (path: string) => problems.map((held) => problemOf(held, t, path)).find((text) => text !== undefined);
  const listError = problemAt(at);
  const setRow = (index: number, patch: Partial<EmergencyNumberRow>) => onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  return (
    <div className="grid gap-2">
      <ul className="grid gap-2">
        {rows.map((row, i) => {
          const error = problemAt(`${at}/${String(i)}/number`) ?? problemAt(`${at}/${String(i)}`);
          const errorId = `${id}-${String(row.rowId)}-error`;
          return (
            <li key={row.rowId} className="grid gap-1">
              <div className="flex items-center gap-2">
                <NativeSelect
                  className="h-9 w-40 shrink-0 text-sm"
                  aria-label={place === null ? t('appConfig.emergency.kindOf') : t('appConfig.emergency.kindIn', { place })}
                  value={row.kind}
                  disabled={!writable}
                  onChange={(event) => setRow(i, { kind: event.target.value as EmergencyKind })}
                >
                  {emergencyKinds.map((kind) => (
                    <option key={kind} value={kind}>
                      {t(emergencyKindLabel[kind])}
                    </option>
                  ))}
                </NativeSelect>
                <Input
                  {...numberInput}
                  inputMode="tel"
                  maxLength={15}
                  className="h-9 w-32 font-mono tabular-nums"
                  aria-label={place === null ? t('appConfig.emergency.number') : t('appConfig.emergency.numberIn', { place })}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? errorId : undefined}
                  readOnly={!writable}
                  value={row.number}
                  onChange={(event) => setRow(i, { number: event.target.value })}
                />
                {writable && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground hover:text-destructive"
                    disabled={rows.length <= 1}
                    aria-label={place === null ? t('appConfig.emergency.removeOne') : t('appConfig.emergency.removeNumber', { place })}
                    onClick={() => onChange(rows.filter((_, j) => j !== i))}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                )}
              </div>
              {error && (
                <p id={errorId} className="text-sm text-destructive">
                  {error}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {listError && <p className="text-sm text-destructive">{listError}</p>}
      {writable && rows.length < EMERGENCY_NUMBERS_MAX && (
        <Button type="button" variant="ghost" size="sm" className="w-fit" onClick={() => onChange([...rows, emergencyNumberRow('emergency')])}>
          <Plus aria-hidden="true" />
          {t('appConfig.emergency.addNumber')}
        </Button>
      )}
    </div>
  );
}

/**
 * `safety.emergency`: the numbers the app offers in an emergency, per
 * country, and those for every other country. Where the app is for one
 * country they are one list, saved as that country's and as everybody
 * else's: whoever the app could not place is offered the same.
 */
export function EmergencyCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = item.value as AppConfig['safety.emergency'];
  const [initial, setInitial] = useState(() => emergencyFormOf(onlyCountry === null ? stored : { numbers: {}, fallback: stored.numbers[onlyCountry] ?? stored.fallback }, locale));
  const [form, setForm] = useState<EmergencyForm>(initial);
  useDigitsFollowLocale(locale, emergencyInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item);
  const dirty = emergencyShape(form) !== emergencyShape(initial);
  const { saving, save } = useSaver(notice, (fields) => setFieldErrors(emergencyServerProblems(fields, form)));
  const name = (code: string) => (/^[A-Z]{2}$/.test(countryCode(code)) ? regionName(countryCode(code), locale) : '');

  function update(next: EmergencyForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function setCountry(index: number, patch: Partial<EmergencyForm['countries'][number]>) {
    update({ ...form, countries: form.countries.map((row, i) => (i === index ? { ...row, ...patch } : row)) });
  }

  function submit() {
    const checked = emergencyCheck(form);
    setProblems(checked.problems);
    if (!checked.value) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    const { fallback } = checked.value;
    void save([{ item, value: onlyCountry === null ? checked.value : { numbers: { ...stored.numbers, [onlyCountry]: fallback }, fallback } }]);
  }

  const listError = problemOf(fieldErrors, t, 'numbers');
  const discard = () => {
    setForm(initial);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  };
  if (onlyCountry !== null) {
    return (
      <SettingsCard icon={Siren} title={t('appConfig.emergency.title')} writable={writable} dirty={dirty} saving={saving} notice={notice.notice} changed={latestChange([item])} onSubmit={submit} onDiscard={discard}>
        <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.emergency.aboutOne')}</p>
        <EmergencyNumbersEditor id={id} place={null} rows={form.fallback} country={null} problems={[problems, fieldErrors]} writable={writable} onChange={(fallback) => update({ ...form, fallback })} />
        {listError && <p className="text-sm text-destructive">{listError}</p>}
      </SettingsCard>
    );
  }
  return (
    <SettingsCard
      className="lg:col-span-2"
      icon={Siren}
      title={t('appConfig.emergency.title')}
      badges={<Badge variant="secondary">{t('appConfig.emergency.count', { count: form.countries.length, max: SAFETY_COUNTRIES_MAX })}</Badge>}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={discard}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.emergency.about')}</p>
      {form.countries.length > 0 && (
        <div className="overflow-hidden rounded-xl border">
          <div className="hidden grid-cols-[14rem_minmax(0,1fr)_2.25rem] gap-3 border-b bg-muted px-4 py-2 text-xs font-medium text-muted-foreground md:grid" aria-hidden="true">
            <span>{t('appConfig.countries.col.country')}</span>
            <span>{t('appConfig.emergency.col.numbers')}</span>
            <span />
          </div>
          <ul className="grid divide-y">
            {form.countries.map((row, i) => {
              const error = problemOf(problems, t, `countries/${String(i)}/code`) ?? problemOf(fieldErrors, t, `countries/${String(i)}/code`);
              const place = name(row.code) || t('appConfig.countries.code');
              return (
                <li key={row.rowId} aria-label={place} className="grid grid-cols-[minmax(0,1fr)_2.25rem] items-start gap-3 p-3 md:grid-cols-[14rem_minmax(0,1fr)_2.25rem] md:px-4 md:py-2.5">
                  <div className="grid gap-1">
                    <div className="flex items-center gap-3">
                      <Input
                        dir="ltr"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={2}
                        aria-label={t('appConfig.countries.code')}
                        aria-invalid={Boolean(error)}
                        aria-describedby={error ? `${id}-${String(row.rowId)}-code-error` : undefined}
                        className="h-9 w-16 shrink-0 text-center font-mono uppercase"
                        readOnly={!writable}
                        value={row.code}
                        onChange={(event) => setCountry(i, { code: event.target.value.toUpperCase() })}
                      />
                      <span dir="auto" className="min-w-0 flex-1 truncate text-sm font-medium">
                        {name(row.code)}
                      </span>
                    </div>
                    {error && (
                      <p id={`${id}-${String(row.rowId)}-code-error`} className="text-sm text-destructive">
                        {error}
                      </p>
                    )}
                  </div>
                  <div className="col-span-2 row-start-2 md:col-span-1 md:row-start-auto">
                    <EmergencyNumbersEditor
                      id={`${id}-${String(row.rowId)}`}
                      place={place}
                      rows={row.numbers}
                      country={i}
                      problems={[problems, fieldErrors]}
                      writable={writable}
                      onChange={(numbers) => setCountry(i, { numbers })}
                    />
                  </div>
                  {writable && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="col-start-2 row-start-1 justify-self-end text-muted-foreground hover:text-destructive md:col-start-auto md:row-start-auto md:justify-self-auto"
                      aria-label={t('appConfig.countries.remove', { country: place })}
                      onClick={() => update({ ...form, countries: form.countries.filter((_, j) => j !== i) })}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {listError && <p className="text-sm text-destructive">{listError}</p>}
      {writable && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          disabled={form.countries.length >= SAFETY_COUNTRIES_MAX}
          onClick={() => update({ ...form, countries: [...form.countries, { rowId: newRowId(), code: '', numbers: [emergencyNumberRow('emergency')] }] })}
        >
          <Plus aria-hidden="true" />
          {t('appConfig.countries.add')}
        </Button>
      )}
      <fieldset className="grid gap-2 rounded-xl border p-4">
        <legend className={cn(GROUP, 'px-1')}>{t('appConfig.emergency.fallback')}</legend>
        <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.emergency.fallbackHint')}</p>
        <EmergencyNumbersEditor
          id={`${id}-fallback`}
          place={t('appConfig.emergency.fallbackPlace')}
          rows={form.fallback}
          country={null}
          problems={[problems, fieldErrors]}
          writable={writable}
          onChange={(fallback) => update({ ...form, fallback })}
        />
      </fieldset>
    </SettingsCard>
  );
}

// ─── Limits ───────────────────────────────────────────────────────────────

const limitLabel: Readonly<Record<LimitName, MessageKey>> = {
  swipes_per_hour: 'appConfig.limits.swipesPerHour',
  messages_per_minute: 'appConfig.limits.messagesPerMinute',
  messages_per_conversation: 'appConfig.limits.messagesPerConversation',
  reports_per_day: 'appConfig.limits.reportsPerDay',
};

export function LimitsCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = item.value as AppConfig['limits.rates'];
  const plain = (n: number) => formatPlain(n, locale);
  const [initial, setInitial] = useState(() => limitsFormOf(stored, plain));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, fieldsInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item);
  const dirty = limitNames.some((name) => asciiDigits(form[name].trim()) !== asciiDigits(initial[name]));
  const { saving, save } = useSaver(notice, setFieldErrors, (_, path) => ADMIN_CONFIG_BOUNDS.limits[path as LimitName] ?? null);

  function submit() {
    const checked = limitsCheck(form);
    setProblems(checked.problems);
    if (!checked.value) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    void save([{ item, value: checked.value }]);
  }

  return (
    <SettingsCard
      icon={Gauge}
      title={t('appConfig.limits.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <div className="grid gap-5 sm:grid-cols-2">
        {limitNames.map((name) => {
          const { min, max } = ADMIN_CONFIG_BOUNDS.limits[name];
          return (
            <Field
              key={name}
              // Side by side, a label that wraps keeps both inputs on one line.
              className="sm:row-span-3 sm:grid-rows-subgrid sm:[&>label]:self-end"
              id={`${id}-${name}`}
              label={t(limitLabel[name])}
              hint={t('appConfig.range', {
                min: formatPlain(min, locale),
                max: formatPlain(max, locale),
              })}
              error={problemOf(problems, t, name) ?? problemOf(fieldErrors, t, name)}
            >
              {(control) => (
                <Input
                  {...control}
                  {...numberInput}
                  className="w-32 tabular-nums"
                  value={form[name]}
                  onChange={(event) => {
                    setForm({ ...form, [name]: event.target.value });
                    setProblems({});
                    setFieldErrors({});
                    notice.setNotice(null);
                  }}
                />
              )}
            </Field>
          );
        })}
      </div>
    </SettingsCard>
  );
}

// ─── Hidden from people they know ─────────────────────────────────────────

const hideLabel: Readonly<Record<HideLimitName, MessageKey>> = {
  per_day: 'appConfig.hide.perDay',
  max: 'appConfig.hide.max',
};

const hideInDigitsOf = (form: HideForm, locale: Locale): HideForm => ({ ...form, per_day: inDigitsOf(form.per_day, locale), max: inDigitsOf(form.max, locale) });

/** Hiding from phone numbers: the switch, the new numbers a person may add in a day, and numbers in all. */
export function HideCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = (item.value as AppConfig['safety.hide'] | null) ?? HIDDEN_CONTACTS_DEFAULT;
  const [initial, setInitial] = useState(() => hideFormOf(stored, (n) => formatPlain(n, locale)));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, hideInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item);
  const dirty = form.enabled !== initial.enabled || hideLimitNames.some((name) => asciiDigits(form[name].trim()) !== asciiDigits(initial[name]));
  const { saving, save } = useSaver(notice, setFieldErrors, (_, path) => ADMIN_CONFIG_BOUNDS.hiddenContacts[path as HideLimitName] ?? null);

  function edit(next: HideForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function submit() {
    const checked = hideCheck(form);
    setProblems(checked.problems);
    if (!checked.value) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    void save([{ item, value: checked.value }]);
  }

  return (
    <SettingsCard
      icon={EyeOff}
      title={t('appConfig.hide.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.hide.about')}</p>
      <SwitchRow id={`${id}-enabled`} label={t('appConfig.hide.switch')} checked={form.enabled} onChange={(enabled) => edit({ ...form, enabled })} />
      <div className="grid gap-5 sm:grid-cols-2">
        {hideLimitNames.map((name) => {
          const { min, max } = ADMIN_CONFIG_BOUNDS.hiddenContacts[name];
          return (
            <Field
              key={name}
              // Side by side, a label that wraps keeps both inputs on one line.
              className="sm:row-span-3 sm:grid-rows-subgrid sm:[&>label]:self-end"
              id={`${id}-${name}`}
              label={t(hideLabel[name])}
              hint={t('appConfig.range', { min: formatPlain(min, locale), max: formatPlain(max, locale) })}
              error={problemOf(problems, t, name) ?? problemOf(fieldErrors, t, name)}
            >
              {(control) => <Input {...control} {...numberInput} className="w-32 tabular-nums" value={form[name]} onChange={(event) => edit({ ...form, [name]: event.target.value })} />}
            </Field>
          );
        })}
      </div>
    </SettingsCard>
  );
}

// ─── GIFs ─────────────────────────────────────────────────────────────────

const gifInDigitsOf = (form: GifForm, locale: Locale): GifForm => ({ ...form, dailySearchCap: inDigitsOf(form.dailySearchCap, locale) });
/** The cap's field name in the card's problems (and the API's pointer under `/value`). */
const GIF_CAP = 'dailySearchCap';

/** GIF search in chat: the switch and the day's provider searches before only answers already kept are served. */
export function GifCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = item.value as AppConfig['chat.gif'];
  const [initial, setInitial] = useState(() => gifFormOf(stored, (n) => formatPlain(n, locale)));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, gifInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item);
  const dirty = form.enabled !== initial.enabled || asciiDigits(form.dailySearchCap.trim()) !== asciiDigits(initial.dailySearchCap);
  const { saving, save } = useSaver(notice, setFieldErrors, (_, path) => (path === GIF_CAP ? ADMIN_CONFIG_BOUNDS.gifDailySearchCap : null));
  const { min, max } = ADMIN_CONFIG_BOUNDS.gifDailySearchCap;

  function edit(next: GifForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function submit() {
    const checked = gifCheck(form);
    setProblems(checked.problems);
    if (!checked.value) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    void save([{ item, value: checked.value }]);
  }

  return (
    <SettingsCard
      icon={ImagePlay}
      title={t('appConfig.gif.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <SwitchRow id={`${id}-enabled`} label={t('appConfig.gif.switch')} checked={form.enabled} onChange={(enabled) => edit({ ...form, enabled })} />
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.gif.provider')}</p>
      <Field
        id={`${id}-cap`}
        label={t('appConfig.gif.cap')}
        hint={`${t('appConfig.gif.capHint')} ${t('appConfig.range', { min: formatPlain(min, locale), max: formatPlain(max, locale) })}`}
        error={problemOf(problems, t, GIF_CAP) ?? problemOf(fieldErrors, t, GIF_CAP)}
      >
        {(control) => <Input {...control} {...numberInput} className="w-32 tabular-nums" value={form.dailySearchCap} onChange={(event) => edit({ ...form, dailySearchCap: event.target.value })} />}
      </Field>
    </SettingsCard>
  );
}

// ─── View-once photos ─────────────────────────────────────────────────────

const viewOnceInDigitsOf = (form: ViewOnceForm, locale: Locale): ViewOnceForm => ({ days: inDigitsOf(form.days, locale) });

/** View-once photos in chat: the days one waits to be opened before it expires and its file is deleted. */
export function ViewOnceCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = item.value as AppConfig['chat.view_once_days'];
  const [initial, setInitial] = useState(() => viewOnceFormOf(stored, (n) => formatPlain(n, locale)));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, viewOnceInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item);
  const dirty = asciiDigits(form.days.trim()) !== asciiDigits(initial.days);
  // The value is the number itself: the API's pointer is `/value`, read here as the days field.
  const { saving, save } = useSaver(
    notice,
    (fields) => setFieldErrors(Object.keys(fields).length > 0 ? { [VIEW_ONCE_DAYS_FIELD]: Object.values(fields)[0]! } : {}),
    () => ADMIN_CONFIG_BOUNDS.viewOnceDays,
  );
  const { min, max } = ADMIN_CONFIG_BOUNDS.viewOnceDays;

  function edit(next: ViewOnceForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function submit() {
    const checked = viewOnceCheck(form);
    setProblems(checked.problems);
    if (checked.value === null) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    void save([{ item, value: checked.value }]);
  }

  return (
    <SettingsCard
      icon={Eye}
      title={t('appConfig.viewOnce.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.viewOnce.about')}</p>
      <Field
        id={`${id}-days`}
        label={t('appConfig.viewOnce.days')}
        hint={`${t('appConfig.viewOnce.daysHint')} ${t('appConfig.range', { min: formatPlain(min, locale), max: formatPlain(max, locale) })}`}
        error={problemOf(problems, t, VIEW_ONCE_DAYS_FIELD) ?? problemOf(fieldErrors, t, VIEW_ONCE_DAYS_FIELD)}
      >
        {(control) => <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.days} onChange={(event) => edit({ days: event.target.value })} />}
      </Field>
    </SettingsCard>
  );
}

// ─── Quick passes ─────────────────────────────────────────────────────────

const quickPassInDigitsOf = (form: QuickPassForm, locale: Locale): QuickPassForm => ({ ms: inDigitsOf(form.ms, locale) });

/** Second Look's quick passes: how soon after a card reaches the top a pass counts as quick (0: off). */
export function QuickPassCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  // No stored row: the value the API serves without one.
  const stored = (item.value as AppConfig['deck.quick_pass_ms'] | null) ?? DECK_QUICK_PASS_MS_DEFAULT;
  const [initial, setInitial] = useState(() => quickPassFormOf(stored, (n) => formatPlain(n, locale)));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, quickPassInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item);
  const dirty = asciiDigits(form.ms.trim()) !== asciiDigits(initial.ms);
  // The value is the number itself: the API's pointer is `/value`, read here as the field.
  const { saving, save } = useSaver(
    notice,
    (fields) => setFieldErrors(Object.keys(fields).length > 0 ? { [QUICK_PASS_MS_FIELD]: Object.values(fields)[0]! } : {}),
    () => ADMIN_CONFIG_BOUNDS.quickPassMs,
  );
  const { min, max } = ADMIN_CONFIG_BOUNDS.quickPassMs;

  function edit(next: QuickPassForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function submit() {
    const checked = quickPassCheck(form);
    setProblems(checked.problems);
    if (checked.value === null) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    void save([{ item, value: checked.value }]);
  }

  return (
    <SettingsCard
      icon={Timer}
      title={t('appConfig.quickPass.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.quickPass.about')}</p>
      <Field
        id={`${id}-ms`}
        label={t('appConfig.quickPass.ms')}
        hint={`${t('appConfig.quickPass.msHint')} ${t('appConfig.range', { min: formatPlain(min, locale), max: formatPlain(max, locale) })}`}
        error={problemOf(problems, t, QUICK_PASS_MS_FIELD) ?? problemOf(fieldErrors, t, QUICK_PASS_MS_FIELD)}
      >
        {(control) => <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.ms} onChange={(event) => edit({ ms: event.target.value })} />}
      </Field>
    </SettingsCard>
  );
}

// ─── Quiet-turn reminders ─────────────────────────────────────────────────

const nudgeInDigitsOf = (form: NudgeForm, locale: Locale): NudgeForm => ({ ...form, afterHours: inDigitsOf(form.afterHours, locale) });

/** Reminders of quiet chats: the switch and the hours a turn waits before its one reminder. */
export function NudgeCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = item.value as AppConfig['chat.nudge'];
  const [initial, setInitial] = useState(() => nudgeFormOf(stored, (n) => formatPlain(n, locale)));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, nudgeInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item);
  const dirty = form.enabled !== initial.enabled || asciiDigits(form.afterHours.trim()) !== asciiDigits(initial.afterHours);
  const { saving, save } = useSaver(notice, setFieldErrors, (_, path) => (path === NUDGE_HOURS_FIELD ? ADMIN_CONFIG_BOUNDS.nudgeAfterHours : null));
  const { min, max } = ADMIN_CONFIG_BOUNDS.nudgeAfterHours;

  function edit(next: NudgeForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function submit() {
    const checked = nudgeCheck(form);
    setProblems(checked.problems);
    if (!checked.value) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    void save([{ item, value: checked.value }]);
  }

  return (
    <SettingsCard
      icon={BellRing}
      title={t('appConfig.nudge.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.nudge.about')}</p>
      <SwitchRow id={`${id}-enabled`} label={t('appConfig.nudge.switch')} checked={form.enabled} onChange={(enabled) => edit({ ...form, enabled })} />
      <Field
        id={`${id}-hours`}
        label={t('appConfig.nudge.hours')}
        hint={`${t('appConfig.nudge.hoursHint')} ${t('appConfig.range', { min: formatPlain(min, locale), max: formatPlain(max, locale) })}`}
        error={problemOf(problems, t, NUDGE_HOURS_FIELD) ?? problemOf(fieldErrors, t, NUDGE_HOURS_FIELD)}
      >
        {(control) => <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.afterHours} onChange={(event) => edit({ ...form, afterHours: event.target.value })} />}
      </Field>
    </SettingsCard>
  );
}

// ─── Face check ───────────────────────────────────────────────────────────

const faceCheckInDigitsOf = (form: FaceCheckForm, locale: Locale): FaceCheckForm => ({ ...form, keepDays: inDigitsOf(form.keepDays, locale) });

/**
 * The face check: the switch, how long a clip nobody looked at stays, and
 * whether a yes brings a super like. Off, the app shows neither the check,
 * nor the badges, nor the filter "verified people only", and its queue is
 * closed; badges already given are kept, and clips that wait are still
 * deleted in time. Fewer days apply to the clips sent from then on.
 */
export function FaceCheckCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = item.value as AppConfig['profile.face_check'];
  const [initial, setInitial] = useState(() => faceCheckFormOf(stored, (n) => formatPlain(n, locale)));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, faceCheckInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item);
  const dirty = form.enabled !== initial.enabled || form.superLike !== initial.superLike || asciiDigits(form.keepDays.trim()) !== asciiDigits(initial.keepDays);
  const { saving, save } = useSaver(notice, setFieldErrors, (_, path) => (path === FACE_CHECK_DAYS_FIELD ? ADMIN_CONFIG_BOUNDS.faceCheckKeepDays : null));
  const { min, max } = ADMIN_CONFIG_BOUNDS.faceCheckKeepDays;

  function edit(next: FaceCheckForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function submit() {
    const checked = faceCheckCheck(form);
    setProblems(checked.problems);
    if (!checked.value) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    void save([{ item, value: checked.value }]);
  }

  return (
    <SettingsCard
      icon={ScanFace}
      title={t('appConfig.faceCheck.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.faceCheck.about')}</p>
      <SwitchRow id={`${id}-enabled`} label={t('appConfig.faceCheck.switch')} checked={form.enabled} onChange={(enabled) => edit({ ...form, enabled })} />
      <Field
        id={`${id}-days`}
        label={t('appConfig.faceCheck.keepDays')}
        hint={`${t('appConfig.faceCheck.keepDaysHint')} ${t('appConfig.range', { min: formatPlain(min, locale), max: formatPlain(max, locale) })}`}
        error={problemOf(problems, t, FACE_CHECK_DAYS_FIELD) ?? problemOf(fieldErrors, t, FACE_CHECK_DAYS_FIELD)}
      >
        {(control) => <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.keepDays} onChange={(event) => edit({ ...form, keepDays: event.target.value })} />}
      </Field>
      <SwitchRow id={`${id}-super-like`} label={t('appConfig.faceCheck.superLike')} checked={form.superLike} onChange={(superLike) => edit({ ...form, superLike })} />
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.faceCheck.superLikeHint')}</p>
    </SettingsCard>
  );
}

// ─── Profile video ────────────────────────────────────────────────────────

const profileVideoInDigitsOf = (form: ProfileVideoForm, locale: Locale): ProfileVideoForm => ({ ...form, maxSeconds: inDigitsOf(form.maxSeconds, locale) });

/**
 * The profile video (on the profile fields page): the switch, and the
 * longest a clip may run. Off, the app offers no upload and no card shows
 * a video; what was uploaded stays, and shows again when it is turned back
 * on. A shorter length applies to the next uploads, not to those served.
 */
export function ProfileVideoCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = item.value as AppConfig['profile.video'];
  const [initial, setInitial] = useState(() => profileVideoFormOf(stored, (n) => formatPlain(n, locale)));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, profileVideoInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item);
  const dirty = form.enabled !== initial.enabled || asciiDigits(form.maxSeconds.trim()) !== asciiDigits(initial.maxSeconds);
  const { saving, save } = useSaver(notice, setFieldErrors, (_, path) => (path === PROFILE_VIDEO_SECONDS_FIELD ? ADMIN_CONFIG_BOUNDS.profileVideoMaxSeconds : null));
  const { min, max } = ADMIN_CONFIG_BOUNDS.profileVideoMaxSeconds;

  function edit(next: ProfileVideoForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function submit() {
    const checked = profileVideoCheck(form);
    setProblems(checked.problems);
    if (!checked.value) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    void save([{ item, value: checked.value }]);
  }

  return (
    <SettingsCard
      icon={Video}
      title={t('content.video.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t('content.video.about')}</p>
      <SwitchRow id={`${id}-enabled`} label={t('content.video.switch')} checked={form.enabled} onChange={(enabled) => edit({ ...form, enabled })} />
      <Field
        id={`${id}-seconds`}
        label={t('content.video.seconds')}
        hint={`${t('content.video.secondsHint')} ${t('appConfig.range', { min: formatPlain(min, locale), max: formatPlain(max, locale) })}`}
        error={problemOf(problems, t, PROFILE_VIDEO_SECONDS_FIELD) ?? problemOf(fieldErrors, t, PROFILE_VIDEO_SECONDS_FIELD)}
      >
        {(control) => <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.maxSeconds} onChange={(event) => edit({ ...form, maxSeconds: event.target.value })} />}
      </Field>
    </SettingsCard>
  );
}

// ─── The opening question ─────────────────────────────────────────────────

/**
 * The opening question (on the prompts page): its switch, and the questions
 * the app offers somebody who has none yet, each in three languages. Off,
 * the app shows nobody's question and takes no new one; what people wrote
 * stays, and shows again when it is turned back on.
 */
export function OpenerCard({ item, ideas, ...notice }: { item: AdminConfigItem; ideas: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const [initial] = useState(() =>
    openerFormOf(((item.value as AppConfig['profile.opener'] | null) ?? OPENER_DEFAULT).enabled, ideas.value as AppConfig['profile.opener_ideas'] | null),
  );
  const [form, setForm] = useState<OpenerForm>(initial);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item, ideas);
  const switched = form.enabled !== initial.enabled;
  const rewritten = !sameIdeas(form.ideas, initial.ideas);
  const { saving, save } = useSaver(notice, setFieldErrors);
  const { min, max } = OPENER_IDEAS_COUNT;

  function edit(next: OpenerForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }
  const setIdeas = (rows: OpenerIdeaRow[]) => edit({ ...form, ideas: rows });
  /** The refusal of one question: the panel's own check, or the API's at the question or one of its texts. */
  const problemAt = (index: number) => {
    const at = String(index);
    const refused = Object.keys(fieldErrors).find((path) => path === at || path.startsWith(`${at}/`));
    return problemOf(problems, t, at) ?? (refused === undefined ? undefined : problemOf(fieldErrors, t, refused));
  };

  function submit() {
    const checked = rewritten ? openerIdeasCheck(form.ideas) : null;
    if (checked && !checked.value) {
      setProblems(checked.problems);
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    void save([...(switched ? [{ item, value: { enabled: form.enabled } }] : []), ...(checked ? [{ item: ideas, value: checked.value }] : [])]);
  }

  return (
    <SettingsCard
      icon={MessageCircleQuestionMark}
      title={t('content.opener.title')}
      writable={writable}
      dirty={switched || rewritten}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item, ideas])}
      onSubmit={submit}
      onDiscard={() => edit(initial)}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t('content.opener.about')}</p>
      <SwitchRow id={`${id}-enabled`} label={t('content.opener.switch')} checked={form.enabled} onChange={(enabled) => edit({ ...form, enabled })} />
      <fieldset className="grid min-w-0 gap-3">
        <legend className={cn('float-start w-full', GROUP)}>{t('content.opener.ideas')}</legend>
        <p className="text-xs leading-relaxed text-muted-foreground">{t('content.opener.ideasHint', { min: formatPlain(min, locale), max: formatPlain(max, locale) })}</p>
        <ol className="grid gap-3">
          {form.ideas.map((row, index) => {
            const n = formatPlain(index + 1, locale);
            const error = problemAt(index);
            const errorId = `${id}-${String(row.rowId)}-error`;
            return (
              <li key={row.rowId} className="grid gap-2">
                <div className="flex min-h-8 items-center justify-between gap-3">
                  <span className="text-sm font-medium">{t('content.opener.idea.n', { n })}</span>
                  {writable && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-8 text-muted-foreground hover:text-destructive"
                      disabled={form.ideas.length <= min}
                      aria-label={t('content.opener.idea.remove', { n })}
                      onClick={() => setIdeas(form.ideas.filter((_, i) => i !== index))}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )}
                </div>
                <LocalizedInputs
                  id={`${id}-${String(row.rowId)}`}
                  value={row.texts}
                  max={OPENER_MAX}
                  readOnly={!writable}
                  multiline
                  compact
                  invalid={error !== undefined}
                  describedBy={error ? errorId : undefined}
                  label={(language) => t('content.opener.idea.label', { n, language })}
                  onChange={(texts) => setIdeas(form.ideas.map((held, i) => (i === index ? { ...held, texts } : held)))}
                />
                {error && (
                  <p id={errorId} className="text-sm text-destructive">
                    {error}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
        {writable && form.ideas.length < max && (
          <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setIdeas([...form.ideas, openerIdeaRow()])}>
            <Plus aria-hidden="true" />
            {t('content.opener.idea.add')}
          </Button>
        )}
      </fieldset>
    </SettingsCard>
  );
}

// ─── Automatic spam detectors ─────────────────────────────────────────────

const SPAM_NUMBER_FIELDS = ['minSwipes', 'ratioPercent', 'conversations', 'earlyConversations', 'earlyHours', 'sharedAccounts', 'sharedDays'] as const;

/**
 * The automatic spam reports: when a run of likes, one message copied
 * into many conversations, links or contacts sent into many new
 * conversations, or several accounts made on one phone file a report, and
 * whether a like burst also shadowbans until a moderator decides; and
 * whether a risky message asks its sender "are you sure?". A stored value
 * without the newer members shows their defaults.
 */
export function SpamCard({ item, ...notice }: { item: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const stored = item.value as StoredSpam;
  const [initial, setInitial] = useState(() => spamFormOf(stored, (n) => formatPlain(n, locale)));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, spamInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const writable = useWritable(item);
  const dirty =
    form.autoShadowban !== initial.autoShadowban ||
    form.confirmPatterns !== initial.confirmPatterns ||
    SPAM_NUMBER_FIELDS.some((name) => asciiDigits(form[name].trim()) !== asciiDigits(initial[name]));
  const { saving, save } = useSaver(notice, setFieldErrors, (_, path) => spamBounds(path));
  const plain = (n: number) => formatPlain(n, locale);
  const range = ({ min, max }: { min: number; max: number }) => t('appConfig.range', { min: plain(min), max: plain(max) });

  function edit(next: SpamForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function submit() {
    const checked = spamCheck(form, stored);
    setProblems(checked.problems);
    if (!checked.value) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    void save([{ item, value: checked.value }]);
  }

  const errorAt = (field: string) => problemOf(problems, t, field) ?? problemOf(fieldErrors, t, field);

  return (
    <SettingsCard
      icon={ShieldAlert}
      title={t('appConfig.spam.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([item])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.spam.about')}</p>
      <fieldset className="grid min-w-0 gap-4">
        <legend className={cn('mb-3', GROUP)}>{t('appConfig.spam.likeBurst')}</legend>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            id={`${id}-swipes`}
            label={t('appConfig.spam.minSwipes')}
            hint={`${t('appConfig.spam.minSwipesHint')} ${range(ADMIN_CONFIG_BOUNDS.spam.likeBurstMinSwipes)}`}
            error={errorAt(SPAM_FIELDS.minSwipes)}
          >
            {(control) => <Input {...control} {...numberInput} className="w-32 tabular-nums" value={form.minSwipes} onChange={(event) => edit({ ...form, minSwipes: event.target.value })} />}
          </Field>
          <Field id={`${id}-ratio`} label={t('appConfig.spam.ratio')} hint={`${t('appConfig.spam.ratioHint')} ${range(SPAM_RATIO_PERCENT)}`} error={errorAt(SPAM_FIELDS.ratio)}>
            {(control) => <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.ratioPercent} onChange={(event) => edit({ ...form, ratioPercent: event.target.value })} />}
          </Field>
        </div>
      </fieldset>
      <fieldset className="grid min-w-0 gap-4">
        <legend className={cn('mb-3', GROUP)}>{t('appConfig.spam.copied')}</legend>
        <Field
          id={`${id}-conversations`}
          label={t('appConfig.spam.conversations')}
          hint={`${t('appConfig.spam.conversationsHint')} ${range(ADMIN_CONFIG_BOUNDS.spam.copiedConversations)}`}
          error={errorAt(SPAM_FIELDS.conversations)}
        >
          {(control) => <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.conversations} onChange={(event) => edit({ ...form, conversations: event.target.value })} />}
        </Field>
      </fieldset>
      <fieldset className="grid min-w-0 gap-4">
        <legend className={cn('mb-3', GROUP)}>{t('appConfig.spam.earlyLinks')}</legend>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            id={`${id}-early-conversations`}
            label={t('appConfig.spam.earlyConversations')}
            hint={`${t('appConfig.spam.earlyConversationsHint')} ${range(ADMIN_CONFIG_BOUNDS.spam.earlyLinksConversations)}`}
            error={errorAt(SPAM_FIELDS.earlyConversations)}
          >
            {(control) => (
              <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.earlyConversations} onChange={(event) => edit({ ...form, earlyConversations: event.target.value })} />
            )}
          </Field>
          <Field
            id={`${id}-early-hours`}
            label={t('appConfig.spam.earlyHours')}
            hint={`${t('appConfig.spam.earlyHoursHint')} ${range(ADMIN_CONFIG_BOUNDS.spam.earlyLinksHours)}`}
            error={errorAt(SPAM_FIELDS.earlyHours)}
          >
            {(control) => <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.earlyHours} onChange={(event) => edit({ ...form, earlyHours: event.target.value })} />}
          </Field>
        </div>
      </fieldset>
      <fieldset className="grid min-w-0 gap-4">
        <legend className={cn('mb-3', GROUP)}>{t('appConfig.spam.sharedDevice')}</legend>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            id={`${id}-shared-accounts`}
            label={t('appConfig.spam.sharedAccounts')}
            hint={`${t('appConfig.spam.sharedAccountsHint')} ${range(ADMIN_CONFIG_BOUNDS.spam.sharedDeviceAccounts)}`}
            error={errorAt(SPAM_FIELDS.sharedAccounts)}
          >
            {(control) => (
              <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.sharedAccounts} onChange={(event) => edit({ ...form, sharedAccounts: event.target.value })} />
            )}
          </Field>
          <Field
            id={`${id}-shared-days`}
            label={t('appConfig.spam.sharedDays')}
            hint={`${t('appConfig.spam.sharedDaysHint')} ${range(ADMIN_CONFIG_BOUNDS.spam.sharedDeviceDays)}`}
            error={errorAt(SPAM_FIELDS.sharedDays)}
          >
            {(control) => <Input {...control} {...numberInput} className="w-24 tabular-nums" value={form.sharedDays} onChange={(event) => edit({ ...form, sharedDays: event.target.value })} />}
          </Field>
        </div>
      </fieldset>
      <SwitchRow id={`${id}-shadowban`} label={t('appConfig.spam.autoShadowban')} checked={form.autoShadowban} onChange={(autoShadowban) => edit({ ...form, autoShadowban })} />
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.spam.autoShadowbanHint')}</p>
      <SwitchRow
        id={`${id}-confirm-patterns`}
        label={t('appConfig.spam.confirmPatterns')}
        checked={form.confirmPatterns}
        onChange={(confirmPatterns) => edit({ ...form, confirmPatterns })}
      />
      <p className="text-xs leading-relaxed text-muted-foreground">{t('appConfig.spam.confirmPatternsHint')}</p>
    </SettingsCard>
  );
}

// ─── Legal ────────────────────────────────────────────────────────────────

const legalLabel: Readonly<Record<LegalText, MessageKey>> = {
  terms: 'appConfig.legal.terms',
  privacy: 'appConfig.legal.privacy',
  guidelines: 'appConfig.legal.guidelines',
};
const legalName: Readonly<Record<LegalText, MessageKey>> = {
  terms: 'appConfig.legal.name.terms',
  privacy: 'appConfig.legal.name.privacy',
  guidelines: 'appConfig.legal.name.guidelines',
};

export function LegalCard({ versions, contact, ...notice }: { versions: AdminConfigItem; contact: AdminConfigItem } & CardNotice) {
  const { t, locale } = useI18n();
  const id = useId();
  const storedVersions = versions.value as AppConfig['legal.versions'];
  const storedContact = contact.value as AppConfig['safety.child_safety_contact'];
  const [initial, setInitial] = useState<LegalForm>(() => legalFormOf(storedVersions, storedContact, (n) => formatPlain(n, locale)));
  const [form, setForm] = useState<LegalForm>(initial);
  useDigitsFollowLocale(locale, legalInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [fieldErrors, setFieldErrors] = useState<Problems>({});
  const fieldTexts = wordedProblems(fieldErrors, t);
  const [pending, setPending] = useState<Pending | null>(null);
  const writable = useWritable(versions, contact);
  const norm = (f: LegalForm) =>
    JSON.stringify({
      versions: Object.fromEntries(legalTexts.map((text) => [text, asciiDigits(f.versions[text].trim())])),
      name: f.name.trim(),
      email: f.email.trim(),
    });
  const dirty = norm(form) !== norm(initial);
  const { saving, save } = useSaver(notice, setFieldErrors, (key) => (key === 'legal.versions' ? { min: 1, max: ADMIN_CONFIG_BOUNDS.legalVersionMax } : null));

  function change(next: LegalForm) {
    setForm(next);
    setProblems({});
    setFieldErrors({});
    notice.setNotice(null);
  }

  function submit() {
    const checked = legalCheck(form, storedVersions);
    setProblems(checked.problems);
    if (!checked.versions || !checked.contact) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    const entries = [
      ...(JSON.stringify(checked.versions) !== JSON.stringify(storedVersions) ? [{ item: versions, value: checked.versions, prefix: 'versions/' }] : []),
      ...(JSON.stringify(checked.contact) !== JSON.stringify(storedContact) ? [{ item: contact, value: checked.contact, prefix: 'contact/' }] : []),
    ];
    if (entries.length === 0) return;
    const raised = raisedTexts(storedVersions, checked.versions);
    if (raised.length > 0) {
      setPending({
        title: t('appConfig.legal.confirm.title'),
        body: t('appConfig.legal.confirm', {
          names: listOf(
            raised.map((text) => t(legalName[text])),
            locale,
          ),
        }),
        action: t('settings.save'),
        run: () => void save(entries).then(() => setPending(null)),
      });
    } else void save(entries);
  }

  return (
    <SettingsCard
      icon={Scale}
      title={t('appConfig.legal.title')}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange([versions, contact])}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        setFieldErrors({});
        notice.setNotice(null);
      }}
    >
      <fieldset className="@container grid gap-3">
        <legend className={cn('mb-3', GROUP)}>{t('appConfig.legal.versions')}</legend>
        {/* Keyed to the card's width, not the viewport's (beside the limits card it is half as wide): one under another until the three names fit on a line each. */}
        <div className="grid grid-cols-1 gap-4 @lg:grid-cols-3 @lg:gap-x-3 @lg:gap-y-2">
          {legalTexts.map((text) => {
            const field = `versions/${text}`;
            return (
              <Field key={text} className="@lg:row-span-3 @lg:grid-rows-subgrid @lg:[&>label]:self-end" id={`${id}-${text}`} label={t(legalLabel[text])} error={problemOf(problems, t, field) ?? problemOf(fieldErrors, t, field)}>
                {(control) => (
                  <Input
                    {...control}
                    {...numberInput}
                    className="w-32 tabular-nums @lg:w-full"
                    value={form.versions[text]}
                    onChange={(event) =>
                      change({
                        ...form,
                        versions: {
                          ...form.versions,
                          [text]: event.target.value,
                        },
                      })
                    }
                  />
                )}
              </Field>
            );
          })}
        </div>
      </fieldset>
      <fieldset className="grid gap-3 border-t pt-5">
        <legend className={cn('float-start mb-3 w-full', GROUP)}>{t('appConfig.legal.contact')}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id={`${id}-name`} label={t('appConfig.legal.contactName')} error={problemOf(problems, t, 'contact/name') ?? fieldTexts['contact/name']}>
            {(control) => <Input {...control} dir="auto" autoComplete="off" value={form.name} onChange={(event) => change({ ...form, name: event.target.value })} />}
          </Field>
          <Field id={`${id}-email`} label={t('appConfig.legal.contactEmail')} error={problemOf(problems, t, 'contact/email') ?? fieldTexts['contact/email']}>
            {(control) => <Input {...control} type="email" dir="ltr" autoComplete="off" value={form.email} onChange={(event) => change({ ...form, email: event.target.value })} />}
          </Field>
        </div>
      </fieldset>
      <ConfirmPending pending={pending} saving={saving} onClose={() => setPending(null)} />
    </SettingsCard>
  );
}

// ─── Data retention ───────────────────────────────────────────────────────

const retentionLabel: Readonly<Record<RetentionKey, MessageKey>> = {
  'retention.deleted_account_days': 'appConfig.retention.deletedAccounts',
  'retention.unmatched_messages_days': 'appConfig.retention.unmatched',
  'retention.message_requests_days': 'appConfig.retention.messageRequests',
  'retention.unsent_body_hours': 'appConfig.retention.unsentBody',
  'retention.report_evidence_days': 'appConfig.retention.reportEvidence',
  'retention.support_closed_days': 'appConfig.retention.supportClosed',
};

export function RetentionCard({ items, ...notice }: { items: Items } & CardNotice) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const id = useId();
  const shown = retentionKeys.filter((key) => items[key] !== undefined);
  const may = (key: RetentionKey) => {
    const write = items[key]?.write ?? null;
    return write !== null && can(me, write);
  };
  const editable = shown.filter(may);
  const [initial, setInitial] = useState(() => Object.fromEntries(shown.map((key) => [key, formatPlain(items[key]!.value as number, locale)])) as Record<RetentionKey, string>);
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, fieldsInDigitsOf, setInitial, setForm);
  const [problems, setProblems] = useState<Problems>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const dirty = editable.some((key) => asciiDigits(form[key].trim()) !== asciiDigits(initial[key]));
  const { saving, save } = useSaver(notice, setProblems, (key) => ADMIN_CONFIG_BOUNDS.retention[key as RetentionKey] ?? null);

  function submit() {
    const found: Record<string, Problem> = {};
    const entries: { item: AdminConfigItem; value: number; prefix: string }[] = [];
    for (const key of editable) {
      if (asciiDigits(form[key].trim()) === asciiDigits(initial[key])) continue;
      const checked = retentionCheck(key, form[key]);
      if (checked.problem) found[key] = checked.problem;
      else
        entries.push({
          item: items[key]!,
          value: checked.value!,
          prefix: `${key}/`,
        });
    }
    setProblems(found);
    if (Object.keys(found).length > 0) {
      notice.setNotice((t) => t('form.fixMarked'));
      return;
    }
    if (entries.length === 0) return;
    // The privacy policy states these lengths: every change is confirmed.
    setPending({
      title: t('appConfig.retention.confirm.title'),
      body: t('appConfig.retention.confirm'),
      action: t('settings.save'),
      run: () => void save(entries).then(() => setPending(null)),
    });
  }

  return (
    <SettingsCard
      className="lg:col-span-2"
      icon={Archive}
      title={t('appConfig.retention.title')}
      writable={editable.length > 0}
      dirty={dirty}
      saving={saving}
      notice={notice.notice}
      changed={latestChange(shown.map((key) => items[key]!))}
      onSubmit={submit}
      onDiscard={() => {
        setForm(initial);
        setProblems({});
        notice.setNotice(null);
      }}
    >
      <ul className="grid gap-x-8 gap-y-4 md:grid-cols-2">
        {shown.map((key) => {
          const { min, max } = ADMIN_CONFIG_BOUNDS.retention[key];
          const locked = !may(key);
          const error = problemOf(problems, t, key) ?? problemOf(problems, t, `${key}/`);
          const inputId = `${id}-${key}`;
          return (
            <li key={key} className="grid gap-2">
              <label htmlFor={inputId} className="flex items-center gap-2 text-sm font-medium">
                {t(retentionLabel[key])}
                {locked && items[key]?.write === null && (
                  <span title={t('settings.readOnly')} className="text-muted-foreground">
                    <Lock className="size-3.5" aria-hidden="true" />
                    <span className="sr-only">{t('settings.readOnly')}</span>
                  </span>
                )}
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id={inputId}
                  {...numberInput}
                  disabled={locked}
                  aria-invalid={Boolean(error)}
                  aria-describedby={`${inputId}-hint`}
                  className="w-28 tabular-nums"
                  value={form[key]}
                  onChange={(event) => {
                    setForm({ ...form, [key]: event.target.value });
                    setProblems({});
                    notice.setNotice(null);
                  }}
                />
                <span className="text-sm text-muted-foreground">{t(retentionUnit(key) === 'hours' ? 'appConfig.unit.hours' : 'appConfig.unit.days')}</span>
              </div>
              <p id={`${inputId}-hint`} className={cn('text-xs', error ? 'text-sm text-destructive' : 'text-muted-foreground')}>
                {error ??
                  t('appConfig.range', {
                    min: formatPlain(min, locale),
                    max: formatPlain(max, locale),
                  })}
              </p>
            </li>
          );
        })}
      </ul>
      <ConfirmPending pending={pending} saving={saving} onClose={() => setPending(null)} />
    </SettingsCard>
  );
}
