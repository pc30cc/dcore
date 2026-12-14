import { locales, type AdminSocialSettings, type AdminSocialStats } from '@app/shared';
import { CalendarClock, Eye, Lock, Map as MapIcon, Plus, Save, Trash2, TriangleAlert, Users, UsersRound } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { localeNames } from '@/i18n/localeNames';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { useWording } from '@/i18n/useWording';
import { numberInput, useDigitsFollowLocale } from '@/lib/appConfigForm';
import { digitsTyped } from '@/lib/campaigns';
import { formatDate, formatDateTime, formatNumber } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import {
  newPurpose,
  nextPurposeId,
  redigitSocial,
  saveSocialSettings,
  socialFormOf,
  socialKeys,
  socialRangeOf,
  socialRanges,
  socialSaved,
  socialServerProblems,
  socialValues,
  tilePreviewUrls,
  useSocialSettings,
  useSocialStats,
  type SocialField,
  type SocialForm,
  type SocialNumberField,
  type SocialProblems,
  type SocialPurposeForm,
  type SocialRange,
} from '@/lib/social';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';

const RANGE_WORD: Readonly<Record<SocialRange, MessageKey>> = { '7': 'social.range.7', '30': 'social.range.30', '90': 'social.range.90' };

const ZOOM_FIELD: SocialNumberField = 'maxZoom';

/** The limits under the map, with their words. */
const LIMIT_FIELDS = [
  { field: 'dailyWaves', label: 'social.dailyWaves', hint: 'social.dailyWaves.hint' },
  { field: 'listRadiusKm', label: 'social.listRadiusKm', hint: 'social.listRadiusKm.hint' },
] as const satisfies readonly { field: SocialNumberField; label: MessageKey; hint: MessageKey }[];

/** The limits of plans, with their words. */
const PLAN_FIELDS = [
  { field: 'plansMaxOpen', label: 'social.plans.maxOpen', hint: 'social.plans.maxOpen.hint' },
  { field: 'plansDailyRequests', label: 'social.plans.dailyRequests', hint: 'social.plans.dailyRequests.hint' },
] as const satisfies readonly { field: SocialNumberField; label: MessageKey; hint: MessageKey }[];

/**
 * `/growth/social`: social mode. The settings (on or off, the purposes with
 * a label per language, the map's tiles template and attribution with a
 * preview, the daily waves, the nearby list's radius, plans on or off with
 * the open plans a host may have and the requests to join a person may send
 * a day), saved by `campaigns.write`; the counts of each of the last days
 * (UTC): people in social mode, waves, chats two waves opened, plans
 * posted, requests to join and requests accepted. A person's social profile
 * and plans are on their own page.
 */
export function SocialPage() {
  const { t } = useI18n();
  const { me } = useSession();
  const writer = can(me, 'campaigns.write');
  const settings = useSocialSettings();
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={t('social.title')}
        description={t('social.description')}
        actions={
          !writer && (
            <Badge variant="muted">
              <Lock aria-hidden="true" />
              {t('settings.readOnlyBadge')}
            </Badge>
          )
        }
      />
      {settings.isError ? (
        <LoadError error={settings.error} onRetry={() => void settings.refetch()} />
      ) : settings.isPending ? (
        <Card className="gap-0 py-0" aria-busy="true">
          <TableSkeleton rows={6} />
        </Card>
      ) : (
        <SettingsCard key={settings.data.version} settings={settings.data} writer={writer} />
      )}
      <StatsCard />
    </div>
  );
}

function SettingsCard({ settings, writer }: { settings: AdminSocialSettings; writer: boolean }) {
  const { t, locale } = useI18n();
  const baseId = useId();
  const [initial, setInitial] = useState(() => socialFormOf(settings, locale));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, redigitSocial, setInitial, setForm);
  const [problems, setProblems] = useState<SocialProblems>({});
  const [notice, setNotice] = useWording();
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState(0);
  const [preview, setPreview] = useState(false);
  const formRef = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (refused === 0) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    first?.focus();
    first?.scrollIntoView?.({ block: 'center' });
  }, [refused]);
  const dirty = !socialSaved(form, settings);
  const set = (patch: Partial<SocialForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setNotice(null);
  };
  const setPurpose = (id: number, patch: Partial<SocialPurposeForm>) =>
    set({ purposes: form.purposes.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  const err = (field: SocialField) => (problems[field] ? t(problems[field].key, problems[field].values) : undefined);
  const nextId = nextPurposeId(form.purposes);

  async function save() {
    const checked = socialValues(form);
    if (!('values' in checked)) {
      setProblems(checked.problems);
      setRefused((n) => n + 1);
      return;
    }
    setProblems({});
    setSaving(true);
    try {
      const saved = await saveSocialSettings({ baseVersion: settings.version, ...checked.values });
      queryClient.setQueryData(socialKeys.settings, saved);
      showToast((t) => t('social.saved'));
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict') {
        showToast((t) => t('social.conflict'), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: socialKeys.settings });
      } else if (failure.code === 'field_invalid' || failure.code === 'validation_failed') {
        const placed = socialServerProblems(failure.errors, form);
        setProblems(placed.problems);
        setRefused((n) => n + 1);
        if (placed.unplaced) setNotice((t, lang) => problemText(failure, t, lang));
      } else setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setSaving(false);
    }
  }

  const number = (field: SocialNumberField, label: string, hint?: string) => (
    <Field key={field} id={`${baseId}-${field}`} label={label} hint={hint} error={err(field)}>
      {(control) => <Input {...control} {...numberInput} className="w-24" value={form[field]} onChange={(event) => set({ [field]: digitsTyped(event.target.value, locale) })} />}
    </Field>
  );
  const tiles = preview ? tilePreviewUrls(form.tiles) : [];

  return (
    <Card className="gap-0 py-0">
      <CardHead
        icon={UsersRound}
        tone="violet"
        title={t('social.settings')}
        actions={<Switch checked={form.enabled} disabled={!writer || saving} onCheckedChange={(enabled) => set({ enabled })} aria-label={t('social.enabled')} />}
      />
      <CardBody className="grid gap-5">
        <p className="text-sm text-muted-foreground">{t(form.enabled ? 'social.enabled.on' : 'social.enabled.off')}</p>
        <fieldset ref={formRef} disabled={!writer || saving} className="grid min-w-0 gap-6">
          <section className="grid gap-3" aria-labelledby={`${baseId}-purposes`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="grid gap-1">
                <h3 id={`${baseId}-purposes`} className="text-sm font-semibold">
                  {t('social.purposes')}
                </h3>
                <p className="text-sm text-muted-foreground">{t('social.purposes.hint')}</p>
              </div>
              {writer && (
                <Button type="button" variant="outline" size="sm" disabled={nextId === null} onClick={() => nextId !== null && set({ purposes: [...form.purposes, newPurpose(nextId)] })}>
                  <Plus aria-hidden="true" />
                  {t('social.purpose.add')}
                </Button>
              )}
            </div>
            {problems.purposes && (
              <p className="text-sm text-destructive" role="alert">
                {err('purposes')}
              </p>
            )}
            {form.purposes.map((purpose) => (
              <fieldset key={purpose.id} className="grid gap-3 rounded-lg border p-4">
                <legend className="px-1 text-sm font-semibold">{t('social.purpose', { id: purpose.id })}</legend>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2 text-sm">
                    <Switch checked={purpose.enabled} onCheckedChange={(enabled) => setPurpose(purpose.id, { enabled })} aria-label={t('social.purpose.enabled', { id: purpose.id })} />
                    {t(purpose.enabled ? 'social.purpose.on' : 'social.purpose.off')}
                  </label>
                  {purpose.added && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => set({ purposes: form.purposes.filter((p) => p.id !== purpose.id) })}>
                      <Trash2 aria-hidden="true" />
                      {t('social.purpose.remove')}
                    </Button>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  {locales.map((code) => (
                    <Field key={code} id={`${baseId}-purpose-${purpose.id}-${code}`} label={t('social.purpose.label', { language: localeNames[code] })}>
                      {(control) => (
                        <Input
                          {...control}
                          lang={code}
                          dir={code === 'fa' ? 'rtl' : 'ltr'}
                          aria-invalid={Boolean(problems[`purpose.${purpose.id}`])}
                          value={purpose.labels[code]}
                          onChange={(event) => setPurpose(purpose.id, { labels: { ...purpose.labels, [code]: event.target.value } })}
                        />
                      )}
                    </Field>
                  ))}
                </div>
                {problems[`purpose.${purpose.id}`] && <p className="text-sm text-destructive">{err(`purpose.${purpose.id}`)}</p>}
              </fieldset>
            ))}
          </section>

          <section className="grid gap-3 border-t pt-5" aria-labelledby={`${baseId}-map`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="grid gap-1">
                <h3 id={`${baseId}-map`} className="flex items-center gap-2 text-sm font-semibold">
                  <MapIcon className="size-4" aria-hidden="true" />
                  {t('social.map')}
                </h3>
                <p className="text-sm text-muted-foreground">{t(form.mapOn ? 'social.map.on' : 'social.map.off')}</p>
              </div>
              <Switch checked={form.mapOn} onCheckedChange={(mapOn) => set({ mapOn })} aria-label={t('social.map.enabled')} />
            </div>
            {form.mapOn && (
              <div className="grid gap-4">
                <Field id={`${baseId}-tiles`} label={t('social.map.tiles')} hint={t('social.map.tiles.hint')} error={err('tiles')}>
                  {(control) => <Input {...control} dir="ltr" className="font-mono" value={form.tiles} onChange={(event) => set({ tiles: event.target.value })} />}
                </Field>
                <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
                  <Field id={`${baseId}-attribution`} label={t('social.map.attribution')} hint={t('social.map.attribution.hint')} error={err('attribution')}>
                    {(control) => <Input {...control} dir="auto" value={form.attribution} onChange={(event) => set({ attribution: event.target.value })} />}
                  </Field>
                  {number(ZOOM_FIELD, t('social.map.maxZoom'))}
                </div>
                <div className="grid gap-3">
                  <div>
                    <Button type="button" variant="outline" size="sm" onClick={() => setPreview((shown) => !shown)} aria-expanded={preview}>
                      <Eye aria-hidden="true" />
                      {t(preview ? 'social.map.preview.hide' : 'social.map.preview')}
                    </Button>
                  </div>
                  {preview &&
                    (tiles.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{t('social.map.preview.none')}</p>
                    ) : (
                      <figure className="grid w-fit gap-2" aria-label={t('social.map.preview.label')}>
                        <div dir="ltr" className="relative grid w-64 grid-cols-2 overflow-hidden rounded-lg border bg-muted">
                          {tiles.map((url) => (
                            <img key={url} src={url} alt="" width={128} height={128} loading="lazy" referrerPolicy="no-referrer" className="block size-32" />
                          ))}
                          {form.attribution.trim() && (
                            <span dir="auto" className="absolute inset-x-0 bottom-0 truncate bg-background/80 px-1.5 py-0.5 text-[0.625rem] text-foreground">
                              {form.attribution.trim()}
                            </span>
                          )}
                        </div>
                        <figcaption className="text-xs text-muted-foreground">{t('social.map.preview.caption')}</figcaption>
                      </figure>
                    ))}
                </div>
              </div>
            )}
          </section>

          <div className="grid gap-5 border-t pt-5 sm:grid-cols-2 [&_label]:leading-snug">
            {LIMIT_FIELDS.map(({ field, label, hint }) => number(field, t(label), t(hint)))}
          </div>

          <section className="grid gap-3 border-t pt-5" aria-labelledby={`${baseId}-plans`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="grid gap-1">
                <h3 id={`${baseId}-plans`} className="flex items-center gap-2 text-sm font-semibold">
                  <CalendarClock className="size-4" aria-hidden="true" />
                  {t('social.plans')}
                </h3>
                <p className="text-sm text-muted-foreground">{t(form.plansEnabled ? 'social.plans.on' : 'social.plans.off')}</p>
              </div>
              <Switch checked={form.plansEnabled} onCheckedChange={(plansEnabled) => set({ plansEnabled })} aria-label={t('social.plans.enabled')} />
            </div>
            <div className="grid gap-5 sm:grid-cols-2 [&_label]:leading-snug">
              {PLAN_FIELDS.map(({ field, label, hint }) => number(field, t(label), t(hint)))}
            </div>
          </section>
        </fieldset>
        {writer && (
          <div className="flex flex-wrap items-center gap-3 border-t pt-4">
            <div className="min-w-0 flex-1 text-sm" aria-live="polite">
              {notice ? (
                <span className="flex items-center gap-2 text-destructive">
                  <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
                  <Worded text={notice} />
                </span>
              ) : (
                <span className="text-muted-foreground">{dirty ? t('form.unsaved') : t('form.noChanges')}</span>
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
            <Button type="button" variant={dirty ? 'default' : 'outline'} gradient={dirty} disabled={!dirty || saving} onClick={() => void save()}>
              <Save aria-hidden="true" />
              {saving ? t('common.saving') : t('form.save')}
            </Button>
          </div>
        )}
      </CardBody>
    </Card>
  );
}

/** The counts of the last days, with the people in social mode now. */
function StatsCard() {
  const { t } = useI18n();
  const [range, setRange] = useState<SocialRange>('30');
  const { from, to } = socialRangeOf(Number(range));
  const stats = useSocialStats(from, to);
  const picker = <Segmented label={t('social.range')} value={range} options={socialRanges} text={(option) => t(RANGE_WORD[option])} onChange={setRange} />;
  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHead icon={Users} tone="blue" title={t('social.counts')} hint={t('social.counts.hint')} actions={picker} />
      {stats.isError ? (
        <div className="p-4">
          <LoadError error={stats.error} onRetry={() => void stats.refetch()} />
        </div>
      ) : stats.isPending ? (
        <TableSkeleton rows={6} />
      ) : (
        <CountsTable stats={stats.data} />
      )}
    </Card>
  );
}

function CountsTable({ stats }: { stats: AdminSocialStats }) {
  const { t, locale } = useI18n();
  const n = (value: number) => formatNumber(value, locale);
  const days = [...stats.days].reverse();
  return (
    <>
      <p className="border-b px-5 py-3 text-sm" aria-live="polite">
        {stats.now ? (
          t('social.now', { members: n(stats.now.members), onMap: n(stats.now.onMap), at: formatDateTime(stats.now.at, locale) })
        ) : (
          <span className="text-muted-foreground">{t('social.now.none')}</span>
        )}
      </p>
      <Table containerClassName={cn('max-h-[28rem] overflow-auto')}>
        <TableHeader className="sticky top-0 z-10">
          <TableRow>
            <TableHead>{t('social.col.day')}</TableHead>
            <TableHead className="text-end">{t('social.col.members')}</TableHead>
            <TableHead className="text-end">{t('social.col.waves')}</TableHead>
            <TableHead className="text-end">{t('social.col.chats')}</TableHead>
            <TableHead className="text-end">{t('social.col.plans')}</TableHead>
            <TableHead className="text-end">{t('social.col.requests')}</TableHead>
            <TableHead className="text-end">{t('social.col.accepted')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow className="bg-muted/40 font-semibold">
            <TableCell>{t('social.total')}</TableCell>
            <TableCell className="text-end text-muted-foreground">—</TableCell>
            <TableCell className="text-end">{n(stats.totals.waves)}</TableCell>
            <TableCell className="text-end">{n(stats.totals.chats)}</TableCell>
            <TableCell className="text-end">{n(stats.totals.plans)}</TableCell>
            <TableCell className="text-end">{n(stats.totals.requests)}</TableCell>
            <TableCell className="text-end">{n(stats.totals.accepted)}</TableCell>
          </TableRow>
          {days.map((day) => (
            <TableRow key={day.day}>
              <TableCell className="whitespace-nowrap">{formatDate(`${day.day}T12:00:00.000Z`, locale)}</TableCell>
              <TableCell className="text-end">{day.members === null ? <span className="text-muted-foreground">—</span> : n(day.members)}</TableCell>
              <TableCell className="text-end">{n(day.waves)}</TableCell>
              <TableCell className="text-end">{n(day.chats)}</TableCell>
              <TableCell className="text-end">{n(day.plans)}</TableCell>
              <TableCell className="text-end">{n(day.requests)}</TableCell>
              <TableCell className="text-end">{n(day.accepted)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}
