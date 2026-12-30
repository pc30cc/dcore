import { CAMPAIGN_LIMITS, campaignLanguages, type AdminCampaign, type AdminCampaignAudience, type CampaignCity, type Locale } from '@app/shared';
import { Ban, CalendarClock, Calculator, Clock, Copy, FlaskConical, History, Hourglass, Megaphone, MessageSquareText, Moon, Play, Save, Send, TriangleAlert, Users } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { DayField } from '@/components/form/DayField';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Segmented } from '@/components/ui/segmented';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { localeNames } from '@/i18n/localeNames';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { useWording } from '@/i18n/useWording';
import { numberInput, useDigitsFollowLocale } from '@/lib/appConfigForm';
import { useClosedNow } from '@/lib/brakes';
import {
  campaignFormOf,
  campaignFormSaved,
  campaignIdValid,
  campaignKeys,
  campaignLinkTargets,
  campaignLocales,
  campaignModes,
  campaignPatchBody,
  campaignServerProblems,
  campaignStores,
  campaignWire,
  cancelCampaign,
  createCampaign,
  digitsTyped,
  localDayText,
  newCampaignForm,
  redigitCampaign,
  resumeCampaign,
  scheduleCampaign,
  storeCampaign,
  updateCampaign,
  useCampaign,
  useCampaignAudience,
  useCampaignSettings,
  usePlanChoices,
  wallTimeText,
  zoneName,
  type CampaignField,
  type CampaignForm,
  type CampaignProblems,
} from '@/lib/campaigns';
import { formatDateTime, formatNumber, todayDay } from '@/lib/format';
import { gendersOffered } from '@/lib/genders';
import { asApiError, type ApiError } from '@/lib/http';
import { onlyCountry } from '@/lib/market';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { CampaignResults } from './CampaignResults';
import { CampaignSummary } from './CampaignSummary';
import { CityPicker } from './CityPicker';
import { CountryPicker } from './CountryPicker';
import { BackLink, CampaignStatusBadge, CheckPills, TimeSelect } from './parts';
import { PushPreview } from './PushPreview';
import { TestSendDialog } from './TestSendDialog';

/**
 * `/growth/campaigns/new` and `/growth/campaigns/:id`: a campaign's draft
 * (message per language with a preview, destination, audience with an
 * estimate, timing, daily limit), then, once scheduled, its results. Only a
 * draft changes; a scheduled or sending campaign can be cancelled, any can
 * be copied into a new draft or sent to a test account.
 */
export function CampaignPage() {
  const { id } = useParams();
  if (id === undefined) return <CampaignEditor campaign={null} />;
  return <SavedCampaign id={id} />;
}

function SavedCampaign({ id }: { id: string }) {
  const { t, locale } = useI18n();
  const campaign = useCampaign(id);
  const named = (campaign.data?.audience.cities?.length ?? 0) > 0;
  const readIn = useRef(locale);
  useEffect(() => {
    // The API names the cities in the language asked: a change of the panel's language reads them again.
    if (readIn.current === locale) return;
    readIn.current = locale;
    if (named) void queryClient.invalidateQueries({ queryKey: campaignKeys.one(id), exact: true });
  }, [id, locale, named]);
  const missing = !campaignIdValid(id) || (campaign.error as ApiError | null)?.status === 404;
  if (missing || campaign.isPending || campaign.isError) {
    return (
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
        <PageHeader title={t('campaign.crumb')} crumb={t('campaign.crumb')} eyebrow={<BackLink to="/growth/campaigns">{t('campaigns.title')}</BackLink>} />
        {missing ? (
          <Card className="py-0">
            <EmptyState icon={Megaphone} title={t('campaign.notFound')} />
          </Card>
        ) : campaign.isError ? (
          <LoadError error={campaign.error} onRetry={() => void campaign.refetch()} />
        ) : (
          <Card className="gap-0 py-0" aria-busy="true">
            <TableSkeleton rows={6} />
          </Card>
        )}
      </div>
    );
  }
  // A new revision (a save here, a reload after a conflict) or state starts the form again from it.
  return <CampaignEditor key={`${campaign.data.id}-${campaign.data.rev}-${campaign.data.status}`} campaign={campaign.data} />;
}

type Busy = 'save' | 'schedule' | 'cancel' | 'resume' | 'duplicate' | null;
type Open = 'schedule' | 'cancel' | 'resume' | 'test' | null;

/** The language tab to show first: the first written one, else Persian. */
function firstLanguage(form: CampaignForm): Locale {
  return campaignLocales.find((code) => form.message[code].title.trim() !== '' || form.message[code].body.trim() !== '') ?? 'fa';
}

function CampaignEditor({ campaign }: { campaign: AdminCampaign | null }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const navigate = useNavigate();
  const writer = can(me, 'campaigns.write');
  const sender = can(me, 'campaigns.send');
  const draft = campaign === null || campaign.status === 'draft';
  const editable = writer && draft;
  const [initial, setInitial] = useState(() => (campaign ? campaignFormOf(campaign, locale) : newCampaignForm(locale)));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, redigitCampaign, setInitial, setForm);
  const [language, setLanguage] = useState<Locale>(() => firstLanguage(initial));
  const [problems, setProblems] = useState<CampaignProblems>({});
  const [notice, setNotice] = useWording();
  const [busy, setBusy] = useState<Busy>(null);
  const [open, setOpen] = useState<Open>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const [checked, setChecked] = useState(0);
  const focusPending = useRef(false);
  useEffect(() => {
    // After a save the check or the API refused: once the form takes input again, the first field at fault is
    // focused and brought into view (the save bar may sit far below it).
    if (checked === 0) return;
    focusPending.current = true;
  }, [checked]);
  useEffect(() => {
    if (!focusPending.current || busy !== null) return;
    focusPending.current = false;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    first?.focus();
    first?.scrollIntoView?.({ block: 'center' });
  }, [checked, busy]);
  const dirty = campaign ? !campaignFormSaved(form, campaign) : JSON.stringify(redigitCampaign(form, 'en')) !== JSON.stringify(redigitCampaign(initial, 'en'));
  const set = (patch: Partial<CampaignForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setNotice(null);
  };
  const err = (field: CampaignField) => (problems[field] ? t(problems[field].key, problems[field].values) : undefined);

  /** A refusal: a stale or locked campaign is read again; field issues at their fields, the rest in the notice. */
  function failed(error: unknown) {
    const failure = asApiError(error);
    if (failure.code === 'conflict' && campaign) {
      const why = failure.reason === 'campaign_locked' ? 'campaign.error.locked' : failure.reason === 'brake_closed' ? 'campaign.error.brakeClosed' : 'campaign.conflict';
      showToast((t) => t(why), 'error', 6_000);
      void queryClient.invalidateQueries({ queryKey: campaignKeys.one(campaign.id), exact: true });
      void queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      return;
    }
    if (failure.code === 'field_invalid' || failure.code === 'validation_failed') {
      const placed = campaignServerProblems(failure.errors);
      setProblems(placed.problems);
      showLanguageOf(placed.problems);
      setChecked((n) => n + 1);
      if (placed.unplaced) setNotice((t, lang) => problemText(failure, t, lang));
      return;
    }
    setNotice((t, lang) => problemText(failure, t, lang));
  }

  /** Opens the tab of the first language a problem names. */
  function showLanguageOf(found: CampaignProblems) {
    const code = campaignLocales.find((c) => Object.keys(found).some((field) => field.startsWith(`message.${c}`)));
    if (code) setLanguage(code);
  }

  /** Saves the draft (creates it on the new page); the saved campaign, or null when it was refused. */
  async function save(): Promise<AdminCampaign | null> {
    const checked = campaignWire(form);
    if ('problems' in checked) {
      setProblems(checked.problems);
      showLanguageOf(checked.problems);
      setChecked((n) => n + 1);
      return null;
    }
    setProblems({});
    setNotice(null);
    try {
      if (!campaign) {
        const { campaign: created } = await createCampaign({ ...checked.wire }, locale);
        storeCampaign(created);
        showToast((t) => t('campaign.saved'));
        void navigate(`/growth/campaigns/${created.id}`, { replace: true });
        return created;
      }
      const body = campaignPatchBody(checked.wire, campaign);
      if (!body) return campaign;
      const { campaign: updated } = await updateCampaign(campaign.id, body, locale);
      storeCampaign(updated);
      showToast((t) => t('campaign.saved'));
      return updated;
    } catch (error) {
      failed(error);
      return null;
    }
  }

  async function run(what: Busy, step: () => Promise<void>) {
    setBusy(what);
    try {
      await step();
    } finally {
      setBusy(null);
      setOpen(null);
    }
  }

  const schedule = () =>
    run('schedule', async () => {
      const current = dirty ? await save() : campaign;
      if (!current) return;
      try {
        const answer = await scheduleCampaign(current.id, current.rev, locale);
        storeCampaign(answer.campaign);
        showToast((t) => t(answer.sideEffects === 'failed' ? 'campaign.scheduledLate' : 'campaign.scheduled'));
      } catch (error) {
        failed(error);
      }
    });

  const cancel = () =>
    run('cancel', async () => {
      if (!campaign) return;
      try {
        const answer = await cancelCampaign(campaign.id, campaign.rev, locale);
        storeCampaign(answer.campaign);
        showToast((t) => t('campaign.cancelled'));
      } catch (error) {
        failed(error);
      }
    });

  const resume = () =>
    run('resume', async () => {
      if (!campaign) return;
      try {
        const answer = await resumeCampaign(campaign.id, campaign.rev, locale);
        storeCampaign(answer.campaign);
        showToast((t) => t('campaign.resumed'));
      } catch (error) {
        failed(error);
      }
    });

  const duplicate = () =>
    run('duplicate', async () => {
      if (!campaign) return;
      try {
        const name = t('campaign.copyName', { name: campaign.name }).slice(0, CAMPAIGN_LIMITS.nameMax);
        const { campaign: copy } = await createCampaign({ name, copyFrom: campaign.id }, locale);
        storeCampaign(copy);
        showToast((t) => t('campaign.duplicated'));
        void navigate(`/growth/campaigns/${copy.id}`);
      } catch (error) {
        setNotice((t, lang) => problemText(asApiError(error), t, lang));
      }
    });

  const saved = campaign && !dirty ? campaign : null;
  const waits = campaign?.status === 'scheduled' || campaign?.status === 'sending';
  // A brake stopped it: once that is open, it goes on when somebody says so, never by itself.
  const paused = waits && campaign.hold === 'paused';
  const braked = useClosedNow().closed.some(({ id }) => id === 'open.campaigns' || id === 'open.pushes');
  const languages = campaign ? campaignLanguages(campaign.message) : [];
  const estimate = campaign ? queryClient.getQueryData<AdminCampaignAudience>(campaignKeys.audience(campaign.id, campaign.rev)) : undefined;
  const whenWords = whenText(form, t, locale);

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        // A name of up to 120 characters wraps to two lines (the whole name on hover), never cut mid-word on one line.
        title={
          campaign ? (
            <bdi className="line-clamp-2 break-words whitespace-normal" title={campaign.name}>
              {campaign.name}
            </bdi>
          ) : (
            t('campaign.titleNew')
          )
        }
        crumb={t('campaign.crumb')}
        eyebrow={<BackLink to="/growth/campaigns">{t('campaigns.title')}</BackLink>}
        meta={
          campaign && (
            <>
              <CampaignStatusBadge status={campaign.status} hold={waits ? campaign.hold : undefined} />
              <Badge variant="secondary">{t(`store.${campaign.audience.store}`)}</Badge>
              <span className="inline-flex items-center gap-1.5">
                <Clock className="size-3.5 shrink-0" aria-hidden="true" />
                {campaign.updatedBy ? (
                  <Worded text={(t) => t('settings.changedBy', { time: formatDateTime(campaign.updatedAt, locale), name: campaign.updatedBy?.displayName ?? '' })} />
                ) : (
                  t('settings.changedAt', { time: formatDateTime(campaign.updatedAt, locale) })
                )}
              </span>
            </>
          )
        }
        actions={
          campaign && (
            <>
              {writer && (
                <Button variant="outline" onClick={() => void duplicate()} disabled={busy !== null}>
                  <Copy aria-hidden="true" />
                  {t('campaign.duplicate')}
                </Button>
              )}
              {writer && languages.length > 0 && (
                <Button variant="outline" onClick={() => setOpen('test')} disabled={busy !== null}>
                  <FlaskConical aria-hidden="true" />
                  {t('campaign.test')}
                </Button>
              )}
              {sender && waits && (
                <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => setOpen('cancel')} disabled={busy !== null}>
                  <Ban aria-hidden="true" />
                  {t('campaign.cancel')}
                </Button>
              )}
              {sender && paused && !braked && (
                <Button onClick={() => setOpen('resume')} disabled={busy !== null}>
                  <Play aria-hidden="true" />
                  {t('campaign.resume')}
                </Button>
              )}
              {sender && draft && (
                <Button onClick={() => setOpen('schedule')} disabled={busy !== null || !writer}>
                  <Send aria-hidden="true" />
                  {t('campaign.schedule')}
                </Button>
              )}
            </>
          )
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div ref={formRef} className="grid min-w-0 gap-6">
          {waits && campaign.hold && (
            <Alert variant="warning">
              <Hourglass aria-hidden="true" />
              <AlertTitle className="line-clamp-none">{t(paused && braked ? 'campaign.hold.paused.closed' : `campaign.hold.${campaign.hold}`)}</AlertTitle>
              {paused && braked && can(me, 'config.read') && (
                <AlertDescription>
                  <Link to="/control/brakes" className="inline-flex items-center font-semibold underline underline-offset-4 max-lg:min-h-10">
                    {t('strip.look')}
                  </Link>
                </AlertDescription>
              )}
            </Alert>
          )}
          {campaign?.status === 'failed' && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertTitle>{t('campaign.failedLine')}</AlertTitle>
            </Alert>
          )}
          {campaign?.results && <CampaignResults results={campaign.results} />}
          {editable || !campaign ? (
            <fieldset disabled={!editable || busy !== null} className="grid min-w-0 gap-6">
              <MessageCard form={form} set={set} language={language} setLanguage={setLanguage} err={err} problems={problems} />
              <AudienceCard form={form} set={set} err={err} saved={saved} names={campaign?.cities} writer={writer} dirty={dirty && campaign !== null} />
              <TimingCard form={form} set={set} err={err} />
            </fieldset>
          ) : (
            <CampaignSummary campaign={campaign} />
          )}
        </div>
        <aside className="grid min-w-0 gap-6 lg:sticky lg:top-20">
          {(editable || !campaign) && <PushPreview language={language} title={form.message[language].title} body={form.message[language].body} />}
          {campaign && <Timeline campaign={campaign} />}
        </aside>
      </div>

      {editable && (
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
            {campaign && (
              <Button
                type="button"
                variant="ghost"
                disabled={!dirty || busy !== null}
                onClick={() => {
                  setForm(initial);
                  setProblems({});
                  setNotice(null);
                }}
              >
                {t('form.discard')}
              </Button>
            )}
            <Button type="button" variant={dirty ? 'default' : 'outline'} gradient={dirty} disabled={!dirty || busy !== null} onClick={() => void run('save', async () => void (await save()))}>
              <Save aria-hidden="true" />
              {busy === 'save' ? t('common.saving') : t('campaign.save')}
            </Button>
          </div>
        </div>
      )}
      {!editable && notice && (
        <p className="flex items-start gap-2 text-sm text-destructive" role="alert">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <Worded text={notice} />
        </p>
      )}

      <ConfirmDialog
        open={open === 'schedule'}
        onOpenChange={(shown) => !shown && busy === null && setOpen(null)}
        title={t('campaign.schedule.title')}
        description={scheduleText(estimate && !dirty ? estimate : undefined, whenWords, t, locale)}
        confirmLabel={t('campaign.schedule')}
        // Nobody could get it now: the confirmation says so in the warning style.
        destructive={estimate !== undefined && !dirty && estimate.reachable === 0}
        busy={busy === 'schedule'}
        onConfirm={() => void schedule()}
      />
      <ConfirmDialog
        open={open === 'cancel'}
        onOpenChange={(shown) => !shown && busy === null && setOpen(null)}
        title={t('campaign.cancel.title')}
        description={t('campaign.cancel.body')}
        confirmLabel={t('campaign.cancel')}
        destructive
        busy={busy === 'cancel'}
        onConfirm={() => void cancel()}
      />
      <ConfirmDialog
        open={open === 'resume'}
        onOpenChange={(shown) => !shown && busy === null && setOpen(null)}
        title={t('campaign.resume.title')}
        description={t('campaign.resume.body')}
        confirmLabel={t('campaign.resume')}
        busy={busy === 'resume'}
        onConfirm={() => void resume()}
      />
      {open === 'test' && campaign && <TestSendDialog campaignId={campaign.id} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** The schedule's confirmation: who can get the push (people with a device of the store), when, and that it is final. */
function scheduleText(estimate: AdminCampaignAudience | undefined, when: string, t: Translate, locale: Locale): string {
  if (!estimate) return t('campaign.schedule.noEstimate', { when });
  if (estimate.reachable === 0) return t('campaign.schedule.nobody');
  return t(estimate.exact ? 'campaign.schedule.bodyExact' : 'campaign.schedule.body', { count: formatNumber(estimate.reachable, locale), when });
}

/** When the draft goes, as the schedule's confirmation says it. */
function whenText(form: CampaignForm, t: Translate, locale: Locale): string {
  if (form.mode === 'at' && form.day && form.time) return t('campaign.when.at', { time: formatDateTime(`${form.day}T${form.time}:00`, locale) });
  if (form.mode === 'local' && form.day && form.time) return t('campaign.when.local', { date: localDayText(form.day, locale), time: wallTimeText(form.time, locale) });
  return t('campaign.when.now');
}

type Set = (patch: Partial<CampaignForm>) => void;
type ProblemOf = (field: CampaignField) => string | undefined;

/** A field's counter ("12/65"), red past the limit. */
function Counter({ value, max }: { value: string; max: number }) {
  const { t } = useI18n();
  return (
    <span className={cn('justify-self-end text-xs tabular-nums', value.length > max ? 'text-destructive' : 'text-muted-foreground')}>{t('campaign.chars', { count: value.length, max })}</span>
  );
}

/** The half of a language's push left empty (the title when both are, or neither is). */
function emptyHalf(text: { title: string; body: string }): 'title' | 'body' {
  return text.title.trim() !== '' && text.body.trim() === '' ? 'body' : 'title';
}

function MessageCard({
  form,
  set,
  language,
  setLanguage,
  err,
  problems,
}: {
  form: CampaignForm;
  set: Set;
  language: Locale;
  setLanguage: (language: Locale) => void;
  err: ProblemOf;
  problems: CampaignProblems;
}) {
  const { t, dir, locale } = useI18n();
  const plans = usePlanChoices(form.plan ? [form.plan] : [], locale, useCampaignSettings().data?.plans);
  const setText = (code: Locale, part: 'title' | 'body', value: string) => set({ message: { ...form.message, [code]: { ...form.message[code], [part]: value } } });
  const languageProblem = (code: Locale) => Boolean(err(`message.${code}`)) || Boolean(problems.message);
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={MessageSquareText} tone="violet" title={t('campaign.section.message')} />
      <CardBody className="grid gap-5">
        <Field id="campaign-name" label={t('campaign.name')} error={err('name')}>
          {(control) => <Input {...control} dir="auto" maxLength={CAMPAIGN_LIMITS.nameMax} autoComplete="off" value={form.name} onChange={(event) => set({ name: event.target.value })} />}
        </Field>
        {problems.message && (
          <p className="flex items-start gap-2 text-sm text-destructive" role="alert">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {err('message')}
          </p>
        )}
        <Tabs value={language} onValueChange={(value) => setLanguage(value as Locale)} dir={dir} className="gap-4">
          <TabsList aria-label={t('campaign.languages')}>
            {campaignLocales.map((code) => {
              const text = form.message[code];
              const written = text.title.trim() !== '' && text.body.trim() !== '';
              const wrong = Object.keys(problems).some((field) => field.startsWith(`message.${code}`));
              return (
                <TabsTrigger key={code} value={code} className="gap-2">
                  {localeNames[code]}
                  {(written || wrong) && <span aria-hidden="true" className={cn('size-1.5 rounded-full', wrong ? 'bg-destructive-dot' : 'bg-success-dot')} />}
                  {wrong && <span className="sr-only">{t('campaign.languageProblem')}</span>}
                </TabsTrigger>
              );
            })}
          </TabsList>
          {campaignLocales.map((code) => (
            <TabsContent key={code} value={code} lang={code} className="grid gap-4">
              {err(`message.${code}`) && <p className="text-sm text-destructive">{err(`message.${code}`)}</p>}
              <Field id={`campaign-title-${code}`} label={t('campaign.pushTitle')} error={err(`message.${code}.title`)}>
                {(control) => (
                  <div className="grid gap-1">
                    <Input
                      {...control}
                      // A pair or a missing text is the language's problem: the half left empty takes the eye and the focus.
                      aria-invalid={control['aria-invalid'] || (languageProblem(code) && emptyHalf(form.message[code]) === 'title')}
                      dir={code === 'fa' ? 'rtl' : 'ltr'}
                      maxLength={CAMPAIGN_LIMITS.titleMax}
                      autoComplete="off"
                      value={form.message[code].title}
                      onChange={(event) => setText(code, 'title', event.target.value)}
                    />
                    <Counter value={form.message[code].title} max={CAMPAIGN_LIMITS.titleMax} />
                  </div>
                )}
              </Field>
              <Field id={`campaign-body-${code}`} label={t('campaign.pushBody')} error={err(`message.${code}.body`)}>
                {(control) => (
                  <div className="grid gap-1">
                    <Textarea
                      {...control}
                      aria-invalid={control['aria-invalid'] || (languageProblem(code) && emptyHalf(form.message[code]) === 'body')}
                      dir={code === 'fa' ? 'rtl' : 'ltr'}
                      rows={3}
                      maxLength={CAMPAIGN_LIMITS.bodyMax}
                      value={form.message[code].body}
                      onChange={(event) => setText(code, 'body', event.target.value)}
                    />
                    <Counter value={form.message[code].body} max={CAMPAIGN_LIMITS.bodyMax} />
                  </div>
                )}
              </Field>
            </TabsContent>
          ))}
        </Tabs>
        <div className="grid gap-5 border-t pt-5 sm:grid-cols-2">
          <Field id="campaign-link" label={t('campaign.link')}>
            {(control) => (
              <NativeSelect {...control} value={form.to} onChange={(event) => set({ to: event.target.value as CampaignForm['to'], plan: '' })}>
                {campaignLinkTargets.map((target) => (
                  <option key={target} value={target}>
                    {t(`campaignLink.${target}`)}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          {form.to === 'plans' && (
            <Field id="campaign-link-plan" label={t('campaign.linkPlan')} error={err('linkPlan')}>
              {(control) => (
                <NativeSelect {...control} value={form.plan} onChange={(event) => set({ plan: event.target.value })}>
                  <option value="">{t('campaign.linkPlan.any')}</option>
                  {plans.keys.map((key) => (
                    <option key={key} value={key}>
                      {plans.name(key)}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
          )}
        </div>
      </CardBody>
    </Card>
  );
}

/** A label with "Everyone" at its end while nothing is chosen. */
function ChoiceLabel({ id, label, everyone }: { id: string; label: string; everyone: boolean }) {
  const { t } = useI18n();
  return (
    <span id={id} className="flex items-center gap-2 text-sm font-medium">
      {label}
      {everyone && (
        <Badge variant="muted" className="font-normal">
          {t('campaign.any')}
        </Badge>
      )}
    </span>
  );
}

function AudienceCard({
  form,
  set,
  err,
  saved,
  names,
  writer,
  dirty,
}: {
  form: CampaignForm;
  set: Set;
  err: ProblemOf;
  saved: AdminCampaign | null;
  /** The campaign's cities as last read (named in the panel's language). */
  names: readonly CampaignCity[] | undefined;
  writer: boolean;
  dirty: boolean;
}) {
  const { t, locale } = useI18n();
  const plans = usePlanChoices(form.plans, locale, useCampaignSettings().data?.plans);
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={Users} tone="blue" title={t('campaign.section.audience')} />
      <CardBody className="grid gap-5">
        <div className="grid gap-2">
          <span id="campaign-store" className="text-sm font-medium">
            {t('campaign.store')}
          </span>
          <Segmented label={t('campaign.store')} value={form.store} options={campaignStores} text={(store) => t(`store.${store}`)} onChange={(store) => set({ store })} className="w-full sm:w-80" />
        </div>
        {onlyCountry === null && <CountryPicker id="campaign-countries" label={t('campaign.countries')} value={form.countries} onChange={(countries) => set({ countries })} />}
        <CityPicker id="campaign-cities" label={t('campaign.cities')} value={form.cities} countries={form.countries} names={names} error={err('cities')} onChange={(cities) => set({ cities })} />
        <div className="grid gap-2">
          <ChoiceLabel id="campaign-genders" label={t('campaign.genders')} everyone={form.genders.length === 0} />
          <CheckPills label={t('campaign.genders')} options={gendersOffered(form.genders)} value={form.genders} text={(g) => t(`gender.${g}`)} onChange={(genders) => set({ genders })} />
        </div>
        <div className="grid gap-2">
          <ChoiceLabel id="campaign-plans" label={t('campaign.plans')} everyone={form.plans.length === 0} />
          {plans.keys.length > 0 && <CheckPills label={t('campaign.plans')} options={plans.keys} value={form.plans} text={plans.name} onChange={(chosen) => set({ plans: chosen })} />}
          {err('plans') && <p className="text-sm text-destructive">{err('plans')}</p>}
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">{t('campaign.inactive')}</legend>
          <div className="grid grid-cols-2 gap-3 sm:max-w-md">
            <Field id="campaign-inactive-min" label={<span className="font-normal text-secondary-foreground">{t('campaign.inactive.min')}</span>}>
              {(control) => <Input {...control} {...numberInput} aria-invalid={Boolean(err('inactive'))} value={form.inactiveMin} onChange={(event) => set({ inactiveMin: digitsTyped(event.target.value, locale) })} />}
            </Field>
            <Field id="campaign-inactive-max" label={<span className="font-normal text-secondary-foreground">{t('campaign.inactive.max')}</span>}>
              {(control) => <Input {...control} {...numberInput} aria-invalid={Boolean(err('inactive'))} value={form.inactiveMax} onChange={(event) => set({ inactiveMax: digitsTyped(event.target.value, locale) })} />}
            </Field>
          </div>
          {err('inactive') && <p className="text-sm text-destructive">{err('inactive')}</p>}
        </fieldset>
        {writer && <EstimateRow saved={saved} dirty={dirty} />}
      </CardBody>
    </Card>
  );
}

/** About how many people the saved draft reaches, asked by a button (each ask is counted against the admin's hourly limit). */
function EstimateRow({ saved, dirty }: { saved: AdminCampaign | null; dirty: boolean }) {
  const { t, locale } = useI18n();
  const [asked, setAsked] = useState(false);
  const audience = useCampaignAudience(saved?.id ?? '', saved?.rev ?? 0, asked && saved !== null);
  const data = saved ? audience.data : undefined;
  const n = (value: number) => formatNumber(value, locale);
  return (
    <div className="grid gap-3 border-t pt-5" aria-live="polite">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" disabled={!saved || audience.isFetching} onClick={() => (asked ? void audience.refetch() : setAsked(true))}>
          <Calculator aria-hidden="true" />
          {audience.isFetching ? t('campaign.estimate.running') : t('campaign.estimate')}
        </Button>
        {!saved && <span className="text-sm text-muted-foreground">{t(dirty ? 'campaign.estimate.stale' : 'campaign.estimate.firstSave')}</span>}
      </div>
      {data && (
        <div className="grid gap-2 rounded-lg border bg-muted/40 px-4 py-3">
          <p className="text-base font-semibold tabular-nums">{t(data.exact ? 'campaign.estimate.exact' : 'campaign.estimate.about', { count: n(data.estimate) })}</p>
          <p className="text-sm text-secondary-foreground">{t('campaign.estimate.reachable', { count: n(data.reachable) })}</p>
          <div className="flex flex-wrap gap-1.5">
            {campaignLocales.map((code) => (
              <Badge key={code} variant="secondary" className="tabular-nums">
                {localeNames[code]} {n(data.byLanguage[code])}
              </Badge>
            ))}
          </div>
        </div>
      )}
      {saved && audience.isError && (
        <p className="text-sm text-destructive" role="alert">
          <Worded text={(t, lang) => problemText(asApiError(audience.error), t, lang)} />
        </p>
      )}
    </div>
  );
}

/** Days ahead a campaign may be scheduled, as the date fields' last day. */
function lastDay(): string {
  const date = new Date(Date.now() + CAMPAIGN_LIMITS.scheduleDays * 86_400_000);
  return todayDay(date);
}

function TimingCard({ form, set, err }: { form: CampaignForm; set: Set; err: ProblemOf }) {
  const { t, locale } = useI18n();
  const settings = useCampaignSettings();
  const quiet = settings.data?.quietHours;
  const zone = zoneName(locale);
  const MODE_WORD: Readonly<Record<CampaignForm['mode'], MessageKey>> = { now: 'campaignSendMode.now', at: 'campaignSendMode.at', local: 'campaignSendMode.local' };
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={CalendarClock} tone="amber" title={t('campaign.section.timing')} />
      <CardBody className="grid gap-5">
        <div role="radiogroup" aria-label={t('campaign.section.timing')} className="grid gap-2 sm:grid-cols-3">
          {campaignModes.map((mode) => (
            <label
              key={mode}
              className={cn(
                'flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors has-[:disabled]:cursor-default',
                form.mode === mode ? 'border-primary-line bg-primary-soft font-medium text-primary' : 'border-border-strong hover:bg-muted',
              )}
            >
              <input type="radio" name="campaign-mode" className="size-4 shrink-0 accent-primary" checked={form.mode === mode} onChange={() => set({ mode })} />
              {t(MODE_WORD[mode])}
            </label>
          ))}
        </div>
        {form.mode !== 'now' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="campaign-day" label={t('campaign.date')} error={err('timing')}>
              {(control) => <DayField {...control} value={form.day} min={todayDay()} max={lastDay()} onChange={(day) => set({ day })} />}
            </Field>
            <Field id="campaign-time" label={form.mode === 'local' ? t('campaign.localTime') : t('campaign.time')}>
              {(control) => (
                <div className="flex items-center gap-2">
                  <TimeSelect {...control} value={form.time} onChange={(time) => set({ time })} />
                  {form.mode === 'at' && (
                    <span dir="auto" className="min-w-0 text-xs text-muted-foreground">
                      {zone}
                    </span>
                  )}
                </div>
              )}
            </Field>
          </div>
        )}
        {quiet && (
          <p className="flex items-center gap-2 text-[0.8125rem] text-muted-foreground">
            <Moon className="size-4 shrink-0" aria-hidden="true" />
            {t('campaign.quiet', { start: wallTimeText(quiet.start, locale), end: wallTimeText(quiet.end, locale) })}
          </p>
        )}
        {/* Side by side: the labels, the inputs and the problems each share a row, whichever label wraps or field is refused. */}
        <div className="grid grid-cols-2 gap-x-4 gap-y-2 border-t pt-5 sm:max-w-md">
          <Field id="campaign-cap" className="row-span-3 grid-rows-subgrid [&>label]:self-end" label={t('campaign.dailyCap')} error={err('dailyCap')}>
            {(control) => <Input {...control} {...numberInput} value={form.dailyCap} onChange={(event) => set({ dailyCap: digitsTyped(event.target.value, locale) })} />}
          </Field>
          <Field id="campaign-ttl" className="row-span-3 grid-rows-subgrid [&>label]:self-end" label={t('campaign.ttl')} error={err('ttlHours')}>
            {(control) => <Input {...control} {...numberInput} value={form.ttlHours} onChange={(event) => set({ ttlHours: digitsTyped(event.target.value, locale) })} />}
          </Field>
        </div>
      </CardBody>
    </Card>
  );
}

/** What happened to the campaign and when: made, starts, started, finished or cancelled. */
function Timeline({ campaign }: { campaign: AdminCampaign }) {
  const { t, locale } = useI18n();
  const at = (iso: string) => formatDateTime(iso, locale);
  const rows: { key: string; label: string; at: string; by?: string | undefined; note?: string }[] = [
    { key: 'created', label: t('campaign.timeline.created'), at: at(campaign.createdAt), by: campaign.createdBy?.displayName },
  ];
  if (campaign.startsAt && !campaign.startedAt && campaign.status === 'scheduled') {
    const timing = campaign.timing;
    // What a brake stopped does not start at its time: only somebody's word lets it.
    const label = t(campaign.hold === 'paused' ? 'campaign.timeline.stopped' : 'campaign.timeline.starts');
    // A local-time campaign starts at its own day and hour in each person's zone: never shown as an instant of the admin's zone.
    rows.push(
      timing.mode === 'local'
        ? {
            key: 'starts',
            label,
            at: t('campaign.when.localValue', { date: localDayText(timing.date, locale), time: wallTimeText(timing.time, locale) }),
            note: t('campaignSendMode.local'),
          }
        : { key: 'starts', label, at: at(campaign.startsAt) },
    );
  }
  if (campaign.startedAt) rows.push({ key: 'started', label: t('campaign.timeline.started'), at: at(campaign.startedAt) });
  if (campaign.finishedAt) rows.push({ key: 'finished', label: t('campaign.timeline.finished'), at: at(campaign.finishedAt) });
  if (campaign.cancelledAt) rows.push({ key: 'cancelled', label: t('campaign.timeline.cancelled'), at: at(campaign.cancelledAt), by: campaign.cancelledBy?.displayName });
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={History} title={t('campaign.section.timeline')} />
      <CardBody>
        <ol className="grid gap-3">
          {rows.map((row, index) => (
            <li key={row.key} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
              <span aria-hidden="true" className={cn('mt-1.5 size-2 rounded-full', index === rows.length - 1 ? 'bg-primary ring-4 ring-primary-soft' : 'border-2 border-border-strong')} />
              <div className="grid gap-0.5 text-sm">
                <span className="font-medium">{row.label}</span>
                <span className="text-[0.8125rem] text-muted-foreground">
                  <TimeAndWho at={row.at} by={row.by} />
                </span>
                {row.note && <span className="text-[0.8125rem] text-muted-foreground">{row.note}</span>}
              </div>
            </li>
          ))}
        </ol>
      </CardBody>
    </Card>
  );
}

function TimeAndWho({ at, by }: { at: string; by?: string | undefined }): ReactNode {
  if (!by) return at;
  return <Worded text={(t) => t('campaign.timeline.by', { time: at, name: by })} />;
}
