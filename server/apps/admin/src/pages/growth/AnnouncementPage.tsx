import { ANNOUNCEMENT_LIMITS, announcementEvents, campaignLinkTargets, type AdminAnnouncement, type AnnouncementPlace, type AnnouncementPlanFilter, type Locale } from '@app/shared';
import { Ban, CalendarClock, ChartColumn, Copy, History, PanelTop, Radio, Save, Send, Trash2, TriangleAlert, Users } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { DayField } from '@/components/form/DayField';
import { Field } from '@/components/form/Field';
import { PerLanguage } from '@/components/form/PerLanguage';
import { PageHeader } from '@/components/layout/PageHeader';
import type { GlyphName } from '@/components/preview/glyphs';
import { Glyph } from '@/components/preview/pieces';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { localeNames } from '@/i18n/localeNames';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { useWording } from '@/i18n/useWording';
import {
  announcementFormOf,
  announcementFormSaved,
  announcementIdValid,
  announcementKeys,
  announcementKindWord,
  announcementKinds,
  announcementPatchBody,
  announcementPhase,
  announcementPlans,
  announcementServerProblems,
  announcementStores,
  announcementWire,
  bannerPlaceWord,
  bannerPlaces,
  createAnnouncement,
  deleteAnnouncement,
  endAnnouncement,
  forgetAnnouncement,
  newAnnouncementForm,
  publishAnnouncement,
  redigitAnnouncement,
  storeAnnouncement,
  updateAnnouncement,
  useAnnouncement,
  type AnnouncementField,
  type AnnouncementForm,
  type AnnouncementProblems,
  type AnnouncementStore,
} from '@/lib/announcements';
import { numberInput, useDigitsFollowLocale } from '@/lib/appConfigForm';
import { digitsTyped, instantOf, percentOf, useCampaignSettings, usePlanChoices, zoneName } from '@/lib/campaigns';
import { formatDateTime, formatNumber, todayDay } from '@/lib/format';
import { asApiError, type ApiError } from '@/lib/http';
import { onlyLanguage, onlyStore, textLanguages } from '@/lib/market';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { useNow } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { AnnouncementPreview } from './AnnouncementPreview';
import { AnnouncementPhaseBadge, BackLink, TimeSelect } from './parts';

/**
 * `/growth/announcements/new` and `/growth/announcements/:id`: a banner or
 * a dialog the app shows (texts per language with a live preview in both
 * themes, the button's destination, who sees it, its window). A draft or a
 * published announcement changes; a draft is published (checked whole) or
 * deleted, a published one ended; an ended one only reads. Any can be
 * copied into a new draft. A published one shows about how many people
 * saw it, tapped it and closed it.
 */
export function AnnouncementPage() {
  const { id } = useParams();
  if (id === undefined) return <AnnouncementEditor announcement={null} />;
  return <SavedAnnouncement id={id} />;
}

function SavedAnnouncement({ id }: { id: string }) {
  const { t } = useI18n();
  const announcement = useAnnouncement(id);
  const missing = !announcementIdValid(id) || (announcement.error as ApiError | null)?.status === 404;
  if (missing || announcement.isPending || announcement.isError) {
    return (
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
        <PageHeader title={t('announcement.crumb')} crumb={t('announcement.crumb')} eyebrow={<BackLink to="/growth/announcements">{t('announcements.title')}</BackLink>} />
        {missing ? (
          <Card className="py-0">
            <EmptyState icon={PanelTop} title={t('announcement.notFound')} />
          </Card>
        ) : announcement.isError ? (
          <LoadError error={announcement.error} onRetry={() => void announcement.refetch()} />
        ) : (
          <Card className="gap-0 py-0" aria-busy="true">
            <TableSkeleton rows={6} />
          </Card>
        )}
      </div>
    );
  }
  // A new revision (a save here, a reload after a conflict) or state starts the form again from it.
  return <AnnouncementEditor key={`${announcement.data.id}-${announcement.data.rev}-${announcement.data.status}`} announcement={announcement.data} />;
}

type Busy = 'save' | 'publish' | 'end' | 'delete' | 'duplicate' | null;
type Open = 'publish' | 'end' | 'delete' | null;

const PLANS_WORD: Readonly<Record<AnnouncementPlanFilter, MessageKey>> = {
  any: 'announcement.plans.any',
  free: 'announcement.plans.free',
  paid: 'announcement.plans.paid',
};

/** The language tab to show first: the first written one, else the market's first. */
function firstLanguage(form: AnnouncementForm): Locale {
  return textLanguages.find((code) => form.texts[code].title.trim() !== '' || form.texts[code].body.trim() !== '') ?? textLanguages[0]!;
}

function storeWord(store: AnnouncementStore, t: Translate): string {
  return store === 'both' ? t('announcement.store.both') : t(`store.${store}`);
}

function AnnouncementEditor({ announcement }: { announcement: AdminAnnouncement | null }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const navigate = useNavigate();
  const writer = can(me, 'campaigns.write');
  const status = announcement?.status ?? 'draft';
  const editable = writer && status !== 'ended';
  const [initial, setInitial] = useState(() => (announcement ? announcementFormOf(announcement, locale) : newAnnouncementForm()));
  const [form, setForm] = useState(initial);
  useDigitsFollowLocale(locale, redigitAnnouncement, setInitial, setForm);
  const [language, setLanguage] = useState<Locale>(() => firstLanguage(initial));
  const [problems, setProblems] = useState<AnnouncementProblems>({});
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
  const dirty = announcement
    ? !announcementFormSaved(form, announcement)
    : JSON.stringify(redigitAnnouncement(form, 'en')) !== JSON.stringify(redigitAnnouncement(initial, 'en'));
  const set = (patch: Partial<AnnouncementForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setNotice(null);
  };
  const err = (field: AnnouncementField) => (problems[field] ? t(problems[field].key, problems[field].values) : undefined);

  /** Opens the tab of the first language a problem names. */
  function showLanguageOf(found: AnnouncementProblems) {
    const code = textLanguages.find((c) => Object.keys(found).some((field) => field.startsWith(`texts.${c}`)));
    if (code) setLanguage(code);
  }

  /** A refusal: a stale or ended announcement is read again; field issues at their fields, the rest in the notice. */
  function failed(error: unknown) {
    const failure = asApiError(error);
    if (failure.code === 'conflict' && announcement && failure.reason !== 'too_many') {
      showToast((t) => t(failure.reason === 'announcement_locked' ? 'announcement.error.locked' : 'announcement.conflict'), 'error', 6_000);
      void queryClient.invalidateQueries({ queryKey: announcementKeys.one(announcement.id), exact: true });
      void queryClient.invalidateQueries({ queryKey: ['announcements'] });
      return;
    }
    if (failure.code === 'field_invalid' || failure.code === 'validation_failed') {
      const placed = announcementServerProblems(failure.errors);
      setProblems(placed.problems);
      showLanguageOf(placed.problems);
      setChecked((n) => n + 1);
      if (placed.unplaced) setNotice((t, lang) => problemText(failure, t, lang));
      return;
    }
    setNotice((t, lang) => problemText(failure, t, lang));
  }

  /** What a write's answer says to the admin: late when the apps may learn of a shown announcement only at their next refresh. */
  const toastOf = (answer: { announcement: AdminAnnouncement; sideEffects?: string }, done: MessageKey) =>
    showToast((t) => t(answer.sideEffects === 'failed' && answer.announcement.status !== 'draft' ? 'announcement.reachLate' : done));

  /** Saves the form (creates the draft on the new page); the saved announcement, or null when it was refused. */
  async function save(): Promise<AdminAnnouncement | null> {
    const checked = announcementWire(form);
    if ('problems' in checked) {
      setProblems(checked.problems);
      showLanguageOf(checked.problems);
      setChecked((n) => n + 1);
      return null;
    }
    setProblems({});
    setNotice(null);
    try {
      if (!announcement) {
        const answer = await createAnnouncement({ ...checked.wire });
        storeAnnouncement(answer.announcement);
        showToast((t) => t('campaign.saved'));
        void navigate(`/growth/announcements/${answer.announcement.id}`, { replace: true });
        return answer.announcement;
      }
      const body = announcementPatchBody(checked.wire, announcement);
      if (!body) return announcement;
      const answer = await updateAnnouncement(announcement.id, body);
      storeAnnouncement(answer.announcement);
      toastOf(answer, answer.announcement.status === 'draft' ? 'campaign.saved' : 'announcement.saved');
      return answer.announcement;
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

  const publish = () =>
    run('publish', async () => {
      const current = dirty ? await save() : announcement;
      if (!current) return;
      try {
        const answer = await publishAnnouncement(current.id, current.rev);
        storeAnnouncement(answer.announcement);
        toastOf(answer, 'announcement.published');
      } catch (error) {
        failed(error);
      }
    });

  const end = () =>
    run('end', async () => {
      if (!announcement) return;
      try {
        const answer = await endAnnouncement(announcement.id, announcement.rev);
        storeAnnouncement(answer.announcement);
        toastOf(answer, 'announcement.endedToast');
      } catch (error) {
        failed(error);
      }
    });

  const remove = () =>
    run('delete', async () => {
      if (!announcement) return;
      try {
        await deleteAnnouncement(announcement.id);
        forgetAnnouncement(announcement.id);
        showToast((t) => t('announcement.deleted'));
        void navigate('/growth/announcements', { replace: true });
      } catch (error) {
        failed(error);
      }
    });

  const duplicate = () =>
    run('duplicate', async () => {
      if (!announcement) return;
      try {
        const name = t('campaign.copyName', { name: announcement.name }).slice(0, ANNOUNCEMENT_LIMITS.nameMax);
        const { announcement: copy } = await createAnnouncement({ name, copyFrom: announcement.id });
        storeAnnouncement(copy);
        showToast((t) => t('campaign.duplicated'));
        void navigate(`/growth/announcements/${copy.id}`);
      } catch (error) {
        setNotice((t, lang) => problemText(asApiError(error), t, lang));
      }
    });

  const now = useNow();
  const phase = announcement ? announcementPhase(announcement, now) : null;
  const shownStore: AnnouncementStore = announcement?.store ?? 'both';
  const text = form.texts[language];

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        // A name of up to 80 characters wraps to two lines (the whole name on hover), never cut mid-word on one line.
        title={
          announcement ? (
            <bdi className="line-clamp-2 break-words whitespace-normal" title={announcement.name}>
              {announcement.name}
            </bdi>
          ) : (
            t('announcement.titleNew')
          )
        }
        crumb={t('announcement.crumb')}
        eyebrow={<BackLink to="/growth/announcements">{t('announcements.title')}</BackLink>}
        meta={
          announcement &&
          phase && (
            <>
              <AnnouncementPhaseBadge phase={phase} />
              <Badge variant="secondary">{t(announcementKindWord[announcement.kind])}</Badge>
              {!onlyStore && <Badge variant="secondary">{storeWord(shownStore, t)}</Badge>}
              <span className="inline-flex items-center gap-1.5">
                {announcement.updatedBy ? (
                  <Worded text={(t) => t('settings.changedBy', { time: formatDateTime(announcement.updatedAt, locale), name: announcement.updatedBy?.displayName ?? '' })} />
                ) : (
                  t('settings.changedAt', { time: formatDateTime(announcement.updatedAt, locale) })
                )}
              </span>
            </>
          )
        }
        actions={
          announcement &&
          writer && (
            <>
              <Button variant="outline" onClick={() => void duplicate()} disabled={busy !== null}>
                <Copy aria-hidden="true" />
                {t('campaign.duplicate')}
              </Button>
              {status === 'draft' && (
                <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => setOpen('delete')} disabled={busy !== null}>
                  <Trash2 aria-hidden="true" />
                  {t('announcement.delete')}
                </Button>
              )}
              {status === 'published' && (
                <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => setOpen('end')} disabled={busy !== null}>
                  <Ban aria-hidden="true" />
                  {t('announcement.end')}
                </Button>
              )}
              {status === 'draft' && (
                <Button onClick={() => setOpen('publish')} disabled={busy !== null}>
                  <Send aria-hidden="true" />
                  {t('announcement.publish')}
                </Button>
              )}
            </>
          )
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div ref={formRef} className="grid min-w-0 gap-6">
          {status === 'published' && (
            <p className="flex items-start gap-2 rounded-lg bg-info-soft px-4 py-3 text-sm text-info">
              <Radio className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              {t(phase === 'over' ? 'announcement.overNote' : 'announcement.liveNote')}
            </p>
          )}
          <fieldset disabled={!editable || busy !== null} className="grid min-w-0 gap-6">
            <ContentCard form={form} set={set} language={language} setLanguage={setLanguage} err={err} problems={problems} />
            <AudienceCard form={form} set={set} err={err} />
            <WhenCard form={form} set={set} err={err} />
          </fieldset>
        </div>
        <aside className="grid min-w-0 gap-6 lg:sticky lg:top-20">
          <AnnouncementPreview look={{ kind: form.kind, language, title: text.title, body: text.body, action: text.action, dismissible: form.dismissible }} />
          {announcement && announcement.status !== 'draft' && <CountsCard announcement={announcement} />}
          {announcement && <Timeline announcement={announcement} />}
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
            {announcement && (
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
              {busy === 'save' ? t('common.saving') : status === 'draft' ? t('campaign.save') : t('announcement.saveLive')}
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
        open={open === 'publish'}
        onOpenChange={(shown) => !shown && busy === null && setOpen(null)}
        title={t('announcement.publish.title')}
        description={publishText(form, t, locale)}
        confirmLabel={t('announcement.publish')}
        busy={busy === 'publish'}
        onConfirm={() => void publish()}
      />
      <ConfirmDialog
        open={open === 'end'}
        onOpenChange={(shown) => !shown && busy === null && setOpen(null)}
        title={t('announcement.end.title')}
        description={t('announcement.end.body')}
        confirmLabel={t('announcement.end')}
        destructive
        busy={busy === 'end'}
        onConfirm={() => void end()}
      />
      <ConfirmDialog
        open={open === 'delete'}
        onOpenChange={(shown) => !shown && busy === null && setOpen(null)}
        title={t('announcement.delete.title')}
        description={t('announcement.delete.body')}
        confirmLabel={t('announcement.delete')}
        destructive
        busy={busy === 'delete'}
        onConfirm={() => void remove()}
      />
    </div>
  );
}

/** The publication's confirmation: from when (now, for a start already past) until when the app shows it. */
function publishText(form: AnnouncementForm, t: Translate, locale: Locale): string {
  const starts = instantOf(form.startDay, form.startTime);
  const ends = instantOf(form.endDay, form.endTime);
  if (!starts || !ends) return t('announcement.publish.bodyPlain');
  const end = formatDateTime(ends, locale);
  if (Date.parse(starts) <= Date.now()) return t('announcement.publish.bodyNow', { end });
  return t('announcement.publish.body', { start: formatDateTime(starts, locale), end });
}

type Set = (patch: Partial<AnnouncementForm>) => void;
type ProblemOf = (field: AnnouncementField) => string | undefined;

/** A field's counter ("12/60"), red past the limit. */
function Counter({ value, max }: { value: string; max: number }) {
  const { t } = useI18n();
  return (
    <span className={cn('justify-self-end text-xs tabular-nums', value.length > max ? 'text-destructive' : 'text-muted-foreground')}>{t('campaign.chars', { count: value.length, max })}</span>
  );
}

/** The half of a language's texts left empty (the title when both are, or neither is). */
function emptyHalf(text: { title: string; body: string }): 'title' | 'body' {
  return text.title.trim() !== '' && text.body.trim() === '' ? 'body' : 'title';
}

function ContentCard({
  form,
  set,
  language,
  setLanguage,
  err,
  problems,
}: {
  form: AnnouncementForm;
  set: Set;
  language: Locale;
  setLanguage: (language: Locale) => void;
  err: ProblemOf;
  problems: AnnouncementProblems;
}) {
  const { t } = useI18n();
  const setText = (code: Locale, part: 'title' | 'body' | 'action', value: string) => set({ texts: { ...form.texts, [code]: { ...form.texts[code], [part]: value } } });
  const languageProblem = (code: Locale) => Boolean(err(`texts.${code}`)) || Boolean(problems.texts);
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={PanelTop} tone="violet" title={t('announcement.section.content')} />
      <CardBody className="grid gap-5">
        <Field id="announcement-name" label={t('campaign.name')} error={err('name')}>
          {(control) => <Input {...control} dir="auto" maxLength={ANNOUNCEMENT_LIMITS.nameMax} autoComplete="off" value={form.name} onChange={(event) => set({ name: event.target.value })} />}
        </Field>
        <div className="grid gap-2">
          <span className="text-sm font-medium">{t('announcement.kind')}</span>
          <Segmented label={t('announcement.kind')} value={form.kind} options={announcementKinds} text={(kind) => t(announcementKindWord[kind])} onChange={(kind) => set({ kind })} className="w-full sm:w-80" />
          <p className="text-xs leading-relaxed text-muted-foreground">{t(form.kind === 'banner' ? 'announcement.kind.bannerHint' : 'announcement.kind.dialogHint')}</p>
        </div>
        {form.kind === 'banner' && <PlacesField places={form.places} onChange={(places) => set({ places })} />}
        {problems.texts && (
          <p className="flex items-start gap-2 text-sm text-destructive" role="alert">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {err('texts')}
          </p>
        )}
        <PerLanguage
          language={language}
          onLanguage={setLanguage}
          label={t('campaign.languages')}
          wrongWord={t('campaign.languageProblem')}
          state={(code) => {
            if (Object.keys(problems).some((field) => field.startsWith(`texts.${code}`))) return 'wrong';
            return form.texts[code].title.trim() !== '' && form.texts[code].body.trim() !== '' ? 'written' : null;
          }}
        >
          {(code) => {
            const text = form.texts[code];
            const blank = text.title.trim() === '' && text.body.trim() === '' && text.action.trim() === '';
            return (
              <>
                {err(`texts.${code}`) && <p className="text-sm text-destructive">{err(`texts.${code}`)}</p>}
                {blank && !onlyLanguage && <p className="text-[0.8125rem] text-muted-foreground">{t('announcement.languageMissing', { language: localeNames[code] })}</p>}
                <Field id={`announcement-title-${code}`} label={t('campaign.pushTitle')} error={err(`texts.${code}.title`)}>
                  {(control) => (
                    <div className="grid gap-1">
                      <Input
                        {...control}
                        // A pair or a missing text is the language's problem: the half left empty takes the eye and the focus.
                        aria-invalid={control['aria-invalid'] || (languageProblem(code) && emptyHalf(text) === 'title')}
                        dir={code === 'fa' ? 'rtl' : 'ltr'}
                        maxLength={ANNOUNCEMENT_LIMITS.titleMax}
                        autoComplete="off"
                        value={text.title}
                        onChange={(event) => setText(code, 'title', event.target.value)}
                      />
                      <Counter value={text.title} max={ANNOUNCEMENT_LIMITS.titleMax} />
                    </div>
                  )}
                </Field>
                <Field id={`announcement-body-${code}`} label={t('campaign.pushBody')} error={err(`texts.${code}.body`)}>
                  {(control) => (
                    <div className="grid gap-1">
                      <Textarea
                        {...control}
                        aria-invalid={control['aria-invalid'] || (languageProblem(code) && emptyHalf(text) === 'body')}
                        dir={code === 'fa' ? 'rtl' : 'ltr'}
                        rows={4}
                        maxLength={ANNOUNCEMENT_LIMITS.bodyMax}
                        value={text.body}
                        onChange={(event) => setText(code, 'body', event.target.value)}
                      />
                      <Counter value={text.body} max={ANNOUNCEMENT_LIMITS.bodyMax} />
                    </div>
                  )}
                </Field>
                <Field
                  id={`announcement-action-${code}`}
                  label={t('announcement.action')}
                  optional={t('form.optional')}
                  hint={t('announcement.action.hint')}
                  error={err(`texts.${code}.action`)}
                >
                  {(control) => (
                    <div className="grid gap-1 sm:max-w-xs">
                      <Input
                        {...control}
                        dir={code === 'fa' ? 'rtl' : 'ltr'}
                        maxLength={ANNOUNCEMENT_LIMITS.actionMax}
                        autoComplete="off"
                        value={text.action}
                        onChange={(event) => setText(code, 'action', event.target.value)}
                      />
                      <Counter value={text.action} max={ANNOUNCEMENT_LIMITS.actionMax} />
                    </div>
                  )}
                </Field>
              </>
            );
          }}
        </PerLanguage>
        <div className="grid gap-5 border-t pt-5 sm:grid-cols-2">
          <Field id="announcement-link" label={t('campaign.link')} hint={t('announcement.link.hint')}>
            {(control) => (
              <NativeSelect {...control} value={form.to} onChange={(event) => set({ to: event.target.value as AnnouncementForm['to'], plan: '' })}>
                <option value="none">{t('announcement.link.none')}</option>
                {campaignLinkTargets.map((target) => (
                  <option key={target} value={target}>
                    {t(`campaignLink.${target}`)}
                  </option>
                ))}
              </NativeSelect>
            )}
          </Field>
          {form.to === 'plans' && <LinkPlanField form={form} set={set} err={err} />}
        </div>
      </CardBody>
    </Card>
  );
}

/** The app's own signs of its pages. */
const PLACE_GLYPH: Readonly<Record<AnnouncementPlace, GlyphName>> = { home: 'home', discover: 'discover', likes: 'heartLine', chats: 'chat' };

/** The pages a banner stands on, as the app's bar shows them; the last one chosen stays. */
function PlacesField({ places, onChange }: { places: readonly AnnouncementPlace[]; onChange: (places: readonly AnnouncementPlace[]) => void }) {
  const { t } = useI18n();
  const turn = (place: AnnouncementPlace) => {
    const next = bannerPlaces.filter((other) => (other === place ? !places.includes(place) : places.includes(other)));
    if (next.length > 0) onChange(next);
  };
  return (
    <div className="grid gap-2">
      <span id="announcement-places" className="text-sm font-medium">
        {t('announcement.places')}
      </span>
      <div role="group" aria-labelledby="announcement-places" aria-describedby="announcement-places-hint" className="grid grid-cols-4 gap-2 sm:max-w-md">
        {bannerPlaces.map((place) => {
          const on = places.includes(place);
          return (
            <button
              key={place}
              type="button"
              aria-pressed={on}
              onClick={() => turn(place)}
              className={cn(
                'grid min-h-16 content-center justify-items-center gap-1 rounded-xl border px-1 py-2 text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none',
                on && 'border-primary-line bg-primary-soft font-semibold text-primary hover:text-primary',
              )}
            >
              <Glyph name={PLACE_GLYPH[place]} size={20} />
              {t(bannerPlaceWord[place])}
            </button>
          );
        })}
      </div>
      <p id="announcement-places-hint" className="text-xs leading-relaxed text-muted-foreground">
        {t('announcement.places.hint')}
      </p>
    </div>
  );
}

/** The plan a link to the plans shows first; the plans by name, from the campaign settings (which campaigns.read reads). */
function LinkPlanField({ form, set, err }: { form: AnnouncementForm; set: Set; err: ProblemOf }) {
  const { t, locale } = useI18n();
  const plans = usePlanChoices(form.plan ? [form.plan] : [], locale, useCampaignSettings().data?.plans);
  return (
    <Field id="announcement-link-plan" label={t('campaign.linkPlan')} error={err('linkPlan')}>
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
  );
}

function AudienceCard({ form, set, err }: { form: AnnouncementForm; set: Set; err: ProblemOf }) {
  const { t, locale } = useI18n();
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={Users} tone="blue" title={t('campaign.section.audience')} />
      <CardBody className="grid gap-5">
        {!onlyStore && (
          <div className="grid gap-2">
            <span className="text-sm font-medium">{t('campaign.store')}</span>
            <Segmented label={t('campaign.store')} value={form.store} options={announcementStores} text={(store) => storeWord(store, t)} onChange={(store) => set({ store })} className="w-full sm:w-96" />
          </div>
        )}
        <div className="grid gap-2">
          <span className="text-sm font-medium">{t('campaign.plans')}</span>
          <Segmented label={t('campaign.plans')} value={form.plans} options={announcementPlans} text={(plans) => t(PLANS_WORD[plans])} onChange={(plans) => set({ plans })} className="w-full sm:w-[28rem]" />
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">{t('announcement.versions')}</legend>
          <div className="grid grid-cols-2 gap-3 sm:max-w-md">
            <Field id="announcement-min-version" label={<span className="font-normal text-secondary-foreground">{t('flags.minVersion')}</span>}>
              {(control) => (
                <Input {...control} {...numberInput} aria-invalid={Boolean(err('versions'))} value={form.minVersion} onChange={(event) => set({ minVersion: digitsTyped(event.target.value, locale) })} />
              )}
            </Field>
            <Field id="announcement-max-version" label={<span className="font-normal text-secondary-foreground">{t('flags.maxVersion')}</span>}>
              {(control) => (
                <Input {...control} {...numberInput} aria-invalid={Boolean(err('versions'))} value={form.maxVersion} onChange={(event) => set({ maxVersion: digitsTyped(event.target.value, locale) })} />
              )}
            </Field>
          </div>
          {err('versions') ? <p className="text-sm text-destructive">{err('versions')}</p> : <p className="text-xs text-muted-foreground">{t('announcement.versions.hint')}</p>}
        </fieldset>
      </CardBody>
    </Card>
  );
}

/** The last day an end may fall on: the span's days after the start's day (the start's own day when none). */
function lastDay(startDay: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDay)) return undefined;
  const date = new Date(`${startDay}T12:00:00`);
  date.setDate(date.getDate() + ANNOUNCEMENT_LIMITS.spanDays);
  return todayDay(date);
}

const MOMENTS = ['start', 'end'] as const;

function WhenCard({ form, set, err }: { form: AnnouncementForm; set: Set; err: ProblemOf }) {
  const { t, locale } = useI18n();
  const zone = zoneName(locale);
  const moment = (which: 'start' | 'end') => {
    const day = which === 'start' ? form.startDay : form.endDay;
    const time = which === 'start' ? form.startTime : form.endTime;
    return (
      <div key={which} className="grid gap-4 sm:grid-cols-2">
        <Field id={`announcement-${which}-day`} label={t(which === 'start' ? 'announcement.startsAt' : 'announcement.endsAt')} error={err(which)}>
          {(control) => (
            <DayField
              {...control}
              value={day}
              {...(which === 'end' ? { min: form.startDay || todayDay(), max: lastDay(form.startDay) } : {})}
              onChange={(value) => set(which === 'start' ? { startDay: value } : { endDay: value })}
            />
          )}
        </Field>
        <Field id={`announcement-${which}-time`} label={t('campaign.time')}>
          {(control) => (
            <div className="flex items-center gap-2">
              <TimeSelect {...control} value={time} onChange={(value) => set(which === 'start' ? { startTime: value } : { endTime: value })} />
              <span dir="auto" className="min-w-0 text-xs text-muted-foreground">
                {zone}
              </span>
            </div>
          )}
        </Field>
      </div>
    );
  };
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={CalendarClock} tone="amber" title={t('announcement.section.when')} />
      <CardBody className="grid gap-5">
        {MOMENTS.map((which) => moment(which))}
        <p className="text-xs leading-relaxed text-muted-foreground">{t('announcement.window.hint', { days: ANNOUNCEMENT_LIMITS.spanDays })}</p>
        <label className={cn('flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm transition-colors', form.dismissible && 'border-primary-line bg-primary-soft')}>
          <span className="grid gap-0.5">
            <span id="announcement-dismissible" className="font-medium">
              {t('announcement.dismissible')}
            </span>
            <span className="text-xs text-muted-foreground">{t('announcement.dismissible.hint')}</span>
          </span>
          <Switch checked={form.dismissible} onCheckedChange={(dismissible) => set({ dismissible })} aria-labelledby="announcement-dismissible" />
        </label>
      </CardBody>
    </Card>
  );
}

const COUNT_WORD: Readonly<Record<(typeof announcementEvents)[number], MessageKey>> = {
  shown: 'announcement.counts.shown',
  tapped: 'announcement.counts.tapped',
  dismissed: 'announcement.counts.dismissed',
};

/** About how many people saw it, tapped it and closed it (each person once), with the share of those who saw it. */
function CountsCard({ announcement }: { announcement: AdminAnnouncement }) {
  const { t, locale } = useI18n();
  const counts = announcement.counts;
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={ChartColumn} tone="green" title={t('announcement.section.counts')} />
      <CardBody className="grid gap-3">
        {counts ? (
          <dl className="grid gap-3">
            {announcementEvents.map((event) => {
              const share = event === 'shown' ? null : percentOf(counts[event], counts.shown, locale);
              return (
                <div key={event} className="grid gap-0.5">
                  <dt className="text-[0.8125rem] text-muted-foreground">{t(COUNT_WORD[event])}</dt>
                  <dd className="text-base font-semibold tabular-nums">{t('announcement.counts.about', { count: formatNumber(counts[event], locale) })}</dd>
                  {share && <dd className="text-xs text-muted-foreground">{t('announcement.counts.ofShown', { percent: share })}</dd>}
                </div>
              );
            })}
          </dl>
        ) : (
          <p className="text-sm text-muted-foreground">{t('announcement.counts.unavailable')}</p>
        )}
        <p className="border-t pt-3 text-xs leading-relaxed text-muted-foreground">{t('announcement.counts.note', { days: ANNOUNCEMENT_LIMITS.countsDays })}</p>
      </CardBody>
    </Card>
  );
}

/** What happened to it and when: made, published, ended. */
function Timeline({ announcement }: { announcement: AdminAnnouncement }) {
  const { t, locale } = useI18n();
  const at = (iso: string) => formatDateTime(iso, locale);
  const rows: { key: string; label: string; at: string; by?: string | undefined }[] = [
    { key: 'created', label: t('campaign.timeline.created'), at: at(announcement.createdAt), by: announcement.createdBy?.displayName },
  ];
  if (announcement.publishedAt) rows.push({ key: 'published', label: t('announcement.timeline.published'), at: at(announcement.publishedAt), by: announcement.publishedBy?.displayName });
  if (announcement.endedAt) rows.push({ key: 'ended', label: t('announcement.timeline.ended'), at: at(announcement.endedAt), by: announcement.endedBy?.displayName });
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
