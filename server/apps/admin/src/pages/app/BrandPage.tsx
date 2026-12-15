import { BRAND_APP_NAME_MAX, locales, welcomeTextKeys, welcomeTextLimits, type AdminBrand, type BrandValueKey, type Locale, type WelcomeTextKey } from '@app/shared';
import {
  ArrowDown,
  ArrowUp,
  AtSign,
  Clock,
  ExternalLink,
  Image as ImageIcon,
  Info,
  Link2,
  Lock,
  Package,
  Palette,
  Plus,
  Save,
  Sparkles,
  Trash2,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { appKeys, useBrandSettings } from '@/lib/appSettings';
import {
  brandBody,
  brandFormOf,
  brandLabel,
  brandProblems,
  brandServerProblems,
  brandUrlKeys,
  changedBrandFields,
  changesLegal,
  effectiveGradient,
  gradientStops,
  lowContrastStops,
  newImageRow,
  previewable,
  WELCOME_IMAGES_MAX,
  type BrandForm,
  type GradientStop,
} from '@/lib/brandForm';
import { formatDateTime, languageName, listOf } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { runtimeConfig } from '@/lib/runtimeConfig';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { PendingPage } from './PendingPage';

/** `/app/brand`: the app's name, support e-mail, legal links, welcome pictures and the welcome's texts and colours as the app reads them at run time. */
export function BrandPage() {
  const { t } = useI18n();
  const brand = useBrandSettings();
  if (brand.isPending || brand.isError) return <PendingPage title={t('brand.title')} description={t('brand.intro')} width="max-w-6xl" query={brand} />;
  return <BrandEditor key={brand.data.version} view={brand.data} />;
}

function BrandEditor({ view }: { view: AdminBrand }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const id = useId();
  const [initial] = useState<BrandForm>(() => brandFormOf(view));
  const [form, setForm] = useState<BrandForm>(initial);
  const [problems, setProblems] = useState<Record<string, MessageKey>>({});
  const [notice, setNotice] = useWording();
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const canWrite = can(me, 'config.write') && !mismatch;
  // The support e-mail and the legal links need config.legal (and the second factor while one is required).
  const canLegal = canWrite && can(me, 'config.legal');
  const changed = changedBrandFields(form, initial);
  const dirty = changed.length > 0;
  const config = runtimeConfig();
  const cdnOrigin = config.ok ? config.config.cdnOrigin : null;

  function update(next: BrandForm) {
    setForm(next);
    setProblems({});
    setNotice(null);
  }
  const setValue = (key: BrandValueKey, value: string) => update({ ...form, values: { ...form.values, [key]: value } });
  const setImages = (images: BrandForm['images']) => update({ ...form, images });
  const setText = (key: WelcomeTextKey, language: Locale, value: string) => update({ ...form, welcome: { ...form.welcome, [key]: { ...form.welcome[key], [language]: value } } });
  const setStop = (stop: GradientStop, value: string) => update({ ...form, gradient: { ...form.gradient, [stop]: value } });

  function submit() {
    if (!canWrite || !dirty || saving) return;
    if (!canLegal && changesLegal(form, initial)) return;
    const found = brandProblems(form, view);
    setProblems(found);
    if (Object.keys(found).length > 0) {
      setNotice((t) => t('form.fixMarked'));
      return;
    }
    setConfirming(true);
  }

  async function save() {
    setSaving(true);
    try {
      const saved = await apiRequest<AdminBrand>('/v1/admin/brand', {
        method: 'PUT',
        body: brandBody(form, view.version),
      });
      setConfirming(false);
      showToast((t) => t('common.saved'));
      queryClient.setQueryData(appKeys.brand, saved);
    } catch (error) {
      setConfirming(false);
      const failure = asApiError(error);
      if (failure.code === 'conflict' && failure.reason === 'settings_changed') {
        showToast((t) => t('settings.conflict'), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: appKeys.brand });
        return;
      }
      if (failure.code === 'conflict' && failure.reason === 'brand_mismatch') {
        setMismatch(true);
        return;
      }
      if (failure.code === 'field_invalid' || failure.code === 'validation_failed') {
        const found = brandServerProblems(failure.errors);
        if (Object.keys(found).length > 0) {
          setProblems(found);
          setNotice((t) => t('form.fixMarked'));
          return;
        }
      }
      setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setSaving(false);
    }
  }

  const effective = (key: BrandValueKey) => form.values[key].trim() || view.build[key];
  const appName = effective('appName');

  return (
    <form
      className="mx-auto grid max-w-6xl grid-cols-1 gap-6 pb-24"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <PageHeader
        icon={Palette}
        title={t('brand.title')}
        description={t('brand.intro')}
        meta={
          view.updatedAt && (
            <span className="inline-flex items-center gap-1.5">
              <Clock className="size-3.5 shrink-0" aria-hidden="true" />
              {view.updatedBy ? (
                <Worded
                  text={(t) =>
                    t('settings.changedBy', {
                      time: formatDateTime(view.updatedAt!, locale),
                      name: view.updatedBy?.displayName ?? '',
                    })
                  }
                />
              ) : (
                t('settings.changedAt', {
                  time: formatDateTime(view.updatedAt, locale),
                })
              )}
            </span>
          )
        }
      />
      {mismatch && (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>{t('brand.mismatch')}</AlertDescription>
        </Alert>
      )}
      {!can(me, 'config.write') && (
        <Alert>
          <Info aria-hidden="true" />
          <AlertDescription>{t('brand.readOnly')}</AlertDescription>
        </Alert>
      )}

      <fieldset disabled={!canWrite || saving} className="grid min-w-0 grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <Section icon={AtSign} title={t('brand.name.title')}>
          <Field
            id={`${id}-appName`}
            label={
              <span className="flex w-full items-center gap-2">
                <span className="flex-1">{t('brand.appName')}</span>
                <span className="text-xs font-normal text-muted-foreground tabular-nums">
                  {t('form.counter', {
                    count: [...form.values.appName].length,
                    max: BRAND_APP_NAME_MAX,
                  })}
                </span>
              </span>
            }
            error={problems['appName'] && t(problems['appName'])}
          >
            {(control) => (
              <Input
                {...control}
                dir="auto"
                autoComplete="off"
                maxLength={BRAND_APP_NAME_MAX}
                placeholder={view.build.appName}
                value={form.values.appName}
                onChange={(event) => setValue('appName', event.target.value)}
              />
            )}
          </Field>
          <Field id={`${id}-supportEmail`} label={t('brand.supportEmail')} error={problems['supportEmail'] && t(problems['supportEmail'])}>
            {(control) => (
              <Input
                {...control}
                disabled={!canLegal}
                type="email"
                dir="ltr"
                autoComplete="off"
                placeholder={view.build.supportEmail}
                value={form.values.supportEmail}
                onChange={(event) => setValue('supportEmail', event.target.value)}
              />
            )}
          </Field>
        </Section>

        <Section icon={Link2} title={t('brand.legal.title')} badge={canWrite && !canLegal ? <LegalLock /> : undefined}>
          {brandUrlKeys.map((key) => (
            <Field key={key} id={`${id}-${key}`} label={t(brandLabel[key])} error={problems[key] && t(problems[key])}>
              {(control) => (
                <div className="flex items-center gap-2">
                  <Input
                    {...control}
                    disabled={!canLegal}
                    type="url"
                    dir="ltr"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={view.build[key]}
                    value={form.values[key]}
                    onChange={(event) => setValue(key, event.target.value)}
                  />
                  <Button asChild variant="outline" size="icon" className="shrink-0 text-muted-foreground hover:text-foreground">
                    <a href={effective(key)} target="_blank" rel="noreferrer" aria-label={t('brand.open', { name: t(brandLabel[key]) })} title={t('brand.open', { name: t(brandLabel[key]) })}>
                      <ExternalLink aria-hidden="true" />
                    </a>
                  </Button>
                </div>
              )}
            </Field>
          ))}
        </Section>

        <Section icon={ImageIcon} title={t('brand.welcome.title')} className="lg:col-span-2">
          {form.images.length === 0 ? (
            <p className="flex items-center gap-2 rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">
              <ImageIcon className="size-4 shrink-0" aria-hidden="true" />
              {t('brand.welcome.empty')}
            </p>
          ) : (
            <ol className="grid divide-y overflow-hidden rounded-xl border">
              {form.images.map((row, i) => {
                const error = problems[`images/${i}`];
                const inputId = `${id}-image-${row.rowId}`;
                const label = t('brand.welcome.url', { n: i + 1 });
                return (
                  <li key={row.rowId} className="grid gap-1 bg-card px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-3 sm:flex-nowrap">
                      <span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted text-muted-foreground ring-1 ring-border ring-inset">
                        {previewable(row.url.trim(), cdnOrigin) ? <img src={row.url.trim()} alt="" className="size-full object-cover" /> : <ImageIcon className="size-4" aria-hidden="true" />}
                      </span>
                      <Input
                        id={inputId}
                        type="url"
                        dir="ltr"
                        autoComplete="off"
                        spellCheck={false}
                        aria-label={label}
                        aria-invalid={Boolean(error)}
                        aria-describedby={error ? `${inputId}-error` : undefined}
                        className="min-w-0 flex-1 basis-48"
                        value={row.url}
                        onChange={(event) => setImages(form.images.map((held, j) => (j === i ? { ...held, url: event.target.value } : held)))}
                      />
                      <div className="ms-auto flex shrink-0 gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8"
                          disabled={i === 0}
                          aria-label={t('brand.welcome.up', { n: i + 1 })}
                          onClick={() => setImages(swap(form.images, i, i - 1))}
                        >
                          <ArrowUp aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8"
                          disabled={i === form.images.length - 1}
                          aria-label={t('brand.welcome.down', { n: i + 1 })}
                          onClick={() => setImages(swap(form.images, i, i + 1))}
                        >
                          <ArrowDown aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8 text-muted-foreground hover:text-destructive"
                          aria-label={t('brand.welcome.remove', { n: i + 1 })}
                          onClick={() => setImages(form.images.filter((_, j) => j !== i))}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                    {error && (
                      <p id={`${inputId}-error`} className="ps-15 text-sm text-destructive">
                        {t(error)}
                      </p>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          {canWrite && (
            <Button type="button" variant="outline" size="sm" className="w-fit" disabled={form.images.length >= WELCOME_IMAGES_MAX} onClick={() => setImages([...form.images, newImageRow()])}>
              <Plus aria-hidden="true" />
              {t('brand.welcome.add')}
            </Button>
          )}
        </Section>
        <GreetingSection form={form} view={view} problems={problems} appName={appName} onText={setText} onStop={setStop} />
      </fieldset>

      <Section icon={Package} title={t('brand.build.title')} badge={<Badge variant="muted">{t('brand.build.badge')}</Badge>}>
        <dl className="grid text-sm">
          <div className="grid gap-1 border-b pb-4 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-center sm:gap-6">
            <dt className="text-muted-foreground">{t('brand.build.id')}</dt>
            <dd dir="ltr" className="justify-self-start font-mono text-[0.8125rem] font-medium">
              {view.brandId}
            </dd>
          </div>
          <div className="grid gap-3 border-b py-4 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-start sm:gap-6">
            <dt className="text-muted-foreground sm:pt-2">{t('brand.build.colors')}</dt>
            {/* One swatch per colour: its role on the first line, its theme and value under it (no dot between them). */}
            <dd className="grid grid-cols-2 gap-2 md:grid-cols-4">
              {COLOR_ROLES.flatMap((role) =>
                THEMES.map((theme) => (
                  <span key={`${role}-${theme}`} className="flex min-w-0 items-center gap-2.5 rounded-lg border bg-card p-2">
                    <span aria-hidden="true" className="size-8 shrink-0 rounded-md ring-1 ring-black/10 ring-inset dark:ring-white/15" style={{ background: view.colors[role][theme] }} />
                    <span className="grid min-w-0 leading-tight">
                      <span className="truncate text-xs font-medium">{t(role === 'brand' ? 'brand.color.brand' : 'brand.color.onBrand')}</span>
                      <span className="truncate text-xs text-muted-foreground">{t(theme === 'light' ? 'brand.color.light' : 'brand.color.dark')}</span>
                      <bdi dir="ltr" className="font-mono text-[0.6875rem] text-muted-foreground uppercase">
                        {view.colors[role][theme]}
                      </bdi>
                    </span>
                  </span>
                )),
              )}
            </dd>
          </div>
          <div className="grid gap-2 pt-4 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-center sm:gap-6">
            <dt className="text-muted-foreground">{t('brand.build.fonts')}</dt>
            <dd dir="ltr" className="flex flex-wrap justify-self-start gap-1.5">
              <Badge variant="outline">{view.fonts.latin}</Badge>
              <Badge variant="outline">{view.fonts.persian}</Badge>
            </dd>
          </div>
        </dl>
      </Section>

      {canWrite && (
        <div className="sticky bottom-0 z-20 -mx-4 border-t bg-background/90 px-4 py-3 shadow-[0_-10px_24px_-18px_rgb(17_17_20/0.25)] backdrop-blur lg:-mx-8 lg:px-8">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1 text-sm" aria-live="polite">
              {notice ? (
                <span className="flex items-center gap-2 text-destructive">
                  <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
                  <Worded text={notice} />
                </span>
              ) : (
                <span className="hidden text-muted-foreground sm:inline">{dirty ? t('form.unsaved') : t('form.noChanges')}</span>
              )}
            </div>
            <Button
              type="button"
              variant="ghost"
              disabled={!dirty || saving}
              onClick={() => {
                setForm(initial);
                setProblems({});
                setNotice(null);
              }}
            >
              {t('form.discard')}
            </Button>
            <Button type="submit" variant={dirty ? 'default' : 'outline'} gradient={dirty} disabled={!dirty || saving}>
              <Save aria-hidden="true" />
              {saving ? t('common.saving') : t('form.save')}
            </Button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => !open && !saving && setConfirming(false)}
        title={t('brand.confirm.title')}
        description={
          <ul className="grid list-disc gap-1 ps-5 font-medium text-foreground">
            {changed.map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
        }
        confirmLabel={t('settings.save')}
        busy={saving}
        onConfirm={() => void save()}
      />
    </form>
  );
}

const STOP_LABEL: Readonly<Record<GradientStop, MessageKey>> = { top: 'brand.greeting.top', middle: 'brand.greeting.middle', bottom: 'brand.greeting.bottom' };
const TEXT_LABEL: Readonly<Record<WelcomeTextKey, MessageKey>> = { eyebrow: 'brand.greeting.eyebrow', headline: 'brand.greeting.headline', subtitle: 'brand.greeting.subtitle' };

/** A headline's `*emphasis*` as the app draws it (each pair of stars around emphasised words). */
function Emphasised({ text }: { text: string }) {
  return (
    <>
      {text.split('*').map((part, i) => (i % 2 === 1 ? <em key={i} className="font-extrabold not-italic underline decoration-white/60 underline-offset-4">{part}</em> : <span key={i}>{part}</span>))}
    </>
  );
}

/**
 * The welcome's words (three texts per language; an empty one is
 * brand.json's, shown as its placeholder) and its three background colours
 * (all empty: brand.json's), with a preview of the welcome's top in the
 * chosen language. White text under 4.5:1 on a colour is a warning, never a
 * refusal.
 */
function GreetingSection({
  form,
  view,
  problems,
  appName,
  onText,
  onStop,
}: {
  form: BrandForm;
  view: AdminBrand;
  problems: Record<string, MessageKey>;
  appName: string;
  onText: (key: WelcomeTextKey, language: Locale, value: string) => void;
  onStop: (stop: GradientStop, value: string) => void;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const [language, setLanguage] = useState<Locale>(locale);
  // A refused text in a language not on screen: on new problems, that language is shown, so its mark is seen.
  const refusedIn = (l: Locale) => welcomeTextKeys.some((key) => problems[`welcome/${key}/${l}`] !== undefined);
  const [seenProblems, setSeenProblems] = useState(problems);
  if (seenProblems !== problems) {
    setSeenProblems(problems);
    const refused = locales.find(refusedIn);
    if (refused !== undefined && !refusedIn(language)) setLanguage(refused);
  }
  const gradient = effectiveGradient(form, view);
  const low = lowContrastStops(gradient);
  const shown = (key: WelcomeTextKey) => (form.welcome[key][language].trim() || view.buildWelcome[key][language] || '').replaceAll('{appName}', appName);
  const eyebrow = shown('eyebrow');
  const headline = shown('headline');
  const subtitle = shown('subtitle');
  const textDir = language === 'fa' ? 'rtl' : 'ltr';
  return (
    <Section icon={Sparkles} title={t('brand.greeting.title')} className="lg:col-span-2">
      <p className="text-sm text-muted-foreground">{t('brand.greeting.intro')}</p>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 gap-5">
          <Segmented label={t('brand.greeting.language')} value={language} options={locales} text={(option) => languageName(option, locale)} onChange={setLanguage} className="w-full sm:w-fit" />
          {welcomeTextKeys.map((key) => {
            const fieldId = `${id}-${key}-${language}`;
            const value = form.welcome[key][language];
            const error = problems[`welcome/${key}/${language}`] ?? problems[`welcome/${key}`];
            const control = {
              lang: language,
              dir: textDir,
              autoComplete: 'off',
              maxLength: welcomeTextLimits[key],
              placeholder: view.buildWelcome[key][language] ?? '',
              value,
            } as const;
            return (
              <Field
                key={fieldId}
                id={fieldId}
                label={
                  <span className="flex w-full items-center gap-2">
                    <span className="flex-1">{t(TEXT_LABEL[key], { language: languageName(language, locale) })}</span>
                    <span className="text-xs font-normal text-muted-foreground tabular-nums">{t('form.counter', { count: [...value].length, max: welcomeTextLimits[key] })}</span>
                  </span>
                }
                hint={key === 'headline' ? t('brand.greeting.headline.hint') : undefined}
                error={error && t(error)}
              >
                {(props) =>
                  key === 'subtitle' ? (
                    <Textarea {...props} {...control} rows={3} onChange={(event) => onText(key, language, event.target.value)} />
                  ) : (
                    <Input {...props} {...control} onChange={(event) => onText(key, language, event.target.value)} />
                  )
                }
              </Field>
            );
          })}
          <fieldset className="grid gap-3">
            <legend className="mb-1 text-sm font-medium">{t('brand.greeting.colors')}</legend>
            <p className="text-xs leading-relaxed text-muted-foreground">{t('brand.greeting.colors.hint')}</p>
            <div className="grid gap-3 sm:grid-cols-3">
              {gradientStops.map((stop) => {
                const fieldId = `${id}-${stop}`;
                const error = problems[`gradient/${stop}`];
                const swatch = gradient?.[stop];
                return (
                  <Field key={stop} id={fieldId} label={t(STOP_LABEL[stop])} error={error && t(error)}>
                    {(props) => (
                      <div className="flex items-center gap-2">
                        <span aria-hidden="true" className="size-9 shrink-0 rounded-md bg-muted ring-1 ring-black/10 ring-inset dark:ring-white/15" style={swatch ? { background: swatch } : undefined} />
                        <Input
                          {...props}
                          dir="ltr"
                          autoComplete="off"
                          spellCheck={false}
                          maxLength={7}
                          className="font-mono"
                          placeholder={view.buildWelcome.gradient?.[stop] ?? '#000000'}
                          value={form.gradient[stop]}
                          onChange={(event) => onStop(stop, event.target.value)}
                        />
                      </div>
                    )}
                  </Field>
                );
              })}
            </div>
            {low.length > 0 && (
              <Alert role="status">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription>{t('brand.greeting.contrast', { stops: listOf(low.map((stop) => t(STOP_LABEL[stop])), locale) })}</AlertDescription>
              </Alert>
            )}
          </fieldset>
        </div>
        <figure className="grid content-start gap-2">
          <figcaption className="text-sm font-medium">{t('brand.greeting.preview')}</figcaption>
          <div
            data-testid="welcome-preview"
            lang={language}
            dir={textDir}
            className="grid min-h-64 content-end gap-2 overflow-hidden rounded-2xl bg-neutral-800 p-5 text-white ring-1 ring-black/10 ring-inset"
            style={gradient ? { background: `linear-gradient(to bottom, ${gradient.top}, ${gradient.middle}, ${gradient.bottom})` } : undefined}
          >
            {eyebrow && <p className="text-sm font-medium opacity-90">{eyebrow}</p>}
            {headline && (
              <p className="text-2xl leading-tight font-bold">
                <Emphasised text={headline} />
              </p>
            )}
            {subtitle && <p className="text-sm leading-relaxed opacity-90">{subtitle}</p>}
          </div>
        </figure>
      </div>
    </Section>
  );
}

const COLOR_ROLES = ['brand', 'onBrand'] as const;
const THEMES = ['light', 'dark'] as const;

function swap<T>(list: readonly T[], a: number, b: number): T[] {
  const next = [...list];
  [next[a], next[b]] = [next[b]!, next[a]!];
  return next;
}

function LegalLock() {
  const { t } = useI18n();
  return (
    <Badge variant="muted">
      <Lock aria-hidden="true" />
      {t('settings.readOnlyBadge')}
    </Badge>
  );
}

/** A card of the page: a subtle header with its icon chip and pill, then its fields. */
function Section({ icon, title, badge, className, children }: { icon: LucideIcon; title: string; badge?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <Card className={cn('gap-0 py-0', className)}>
      <CardHead icon={icon} title={title} actions={badge} />
      <CardBody className="grid gap-5 pb-6">{children}</CardBody>
    </Card>
  );
}
