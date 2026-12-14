import { HELP_LIMITS, helpTopicOrder, type AdminHelpArticle, type HelpTopic, type Locale } from '@app/shared';
import { ArrowLeft, ArrowRight, ChevronDown, Eye, FileText, LifeBuoy, Save, Send, Settings2, Trash2, TriangleAlert, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Segmented } from '@/components/ui/segmented';
import { Textarea } from '@/components/ui/textarea';
import { localeNames } from '@/i18n/localeNames';
import type { MessageKey } from '@/i18n/messages';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import {
  createHelpArticle,
  deleteHelpArticle,
  forgetHelpArticle,
  helpFormOf,
  helpFormSaved,
  helpIdValid,
  helpKeys,
  helpLocales,
  helpPatchBody,
  helpServerProblems,
  helpStores,
  helpTopicWord,
  helpWire,
  helpTopicOfQuery,
  newHelpForm,
  publishHelpArticle,
  storeHelpArticle,
  unpublishHelpArticle,
  updateHelpArticle,
  useHelpArticle,
  type HelpField,
  type HelpForm,
  type HelpProblems,
  type HelpStore,
} from '@/lib/help';
import { formatDateTime } from '@/lib/format';
import { asApiError, type ApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { Counter } from './CatalogParts';

/**
 * `/content/help/new` and `/content/help/:id`: one article of the app's help
 * page. Its topic and store, then the question and answer in the three
 * languages side by side, with a preview of the app's page in the language
 * picked (English where a language is not written, as the app does). A
 * draft is published (checked whole) or deleted; a published one changes in
 * place or goes back to draft.
 */
export function HelpArticlePage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const topic = helpTopicOfQuery(params.get('topic'));
  if (id === undefined) return <HelpEditor article={null} topic={topic} />;
  return <SavedArticle id={id} />;
}

function BackLink({ children }: { children: ReactNode }) {
  const { dir } = useI18n();
  const Arrow = dir === 'rtl' ? ArrowRight : ArrowLeft;
  return (
    <Link to="/content/help" className="inline-flex items-center gap-1.5 rounded-sm transition-colors hover:text-foreground">
      <Arrow className="size-4" aria-hidden="true" />
      {children}
    </Link>
  );
}

function SavedArticle({ id }: { id: string }) {
  const { t } = useI18n();
  const article = useHelpArticle(id);
  const missing = !helpIdValid(id) || (article.error as ApiError | null)?.status === 404;
  if (missing || article.isPending || article.isError) {
    return (
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
        <PageHeader title={t('help.crumb')} crumb={t('help.crumb')} eyebrow={<BackLink>{t('help.title')}</BackLink>} />
        {missing ? (
          <Card className="py-0">
            <EmptyState icon={LifeBuoy} title={t('help.notFound')} />
          </Card>
        ) : article.isError ? (
          <LoadError error={article.error} onRetry={() => void article.refetch()} />
        ) : (
          <Card className="gap-0 py-0" aria-busy="true">
            <TableSkeleton rows={6} />
          </Card>
        )}
      </div>
    );
  }
  // A new revision (a save here, a reload after a conflict) starts the form again from it.
  return <HelpEditor key={`${article.data.id}-${article.data.rev}`} article={article.data} topic={article.data.topic} />;
}

type Busy = 'save' | 'publish' | 'unpublish' | 'delete' | null;
type Open = 'publish' | 'unpublish' | 'delete' | null;

const storeWord = (store: HelpStore, t: Translate): string => (store === 'both' ? t('help.store.both') : t(`store.${store}`));

function HelpEditor({ article, topic }: { article: AdminHelpArticle | null; topic: HelpTopic }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const navigate = useNavigate();
  const writer = can(me, 'content.write');
  const status = article?.status ?? 'draft';
  const [initial] = useState(() => (article ? helpFormOf(article) : newHelpForm(topic)));
  const [form, setForm] = useState(initial);
  const [preview, setPreview] = useState<Locale>(locale);
  const [problems, setProblems] = useState<HelpProblems>({});
  const [notice, setNotice] = useWording();
  const [busy, setBusy] = useState<Busy>(null);
  const [open, setOpen] = useState<Open>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const [checked, setChecked] = useState(0);
  useEffect(() => {
    // After a refused save: the first field at fault takes the focus.
    if (checked === 0 || busy !== null) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    first?.focus();
    first?.scrollIntoView?.({ block: 'center' });
  }, [checked, busy]);
  const dirty = article ? !helpFormSaved(form, article) : JSON.stringify(form) !== JSON.stringify(initial);
  const set = (patch: Partial<HelpForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setNotice(null);
  };
  const err = (field: HelpField) => (problems[field] ? t(problems[field].key, problems[field].values) : undefined);

  /** A refusal: a stale article is read again, the cap said in a toast, field issues at their fields, the rest in the notice. */
  function failed(error: unknown) {
    const failure = asApiError(error);
    if (failure.code === 'conflict' && failure.reason === 'too_many') {
      // A toast: a new article's page is replaced by its saved draft's.
      showToast((t) => t('help.error.tooMany', { max: HELP_LIMITS.publishedMax }), 'error', 6_000);
      return;
    }
    if (failure.code === 'conflict' && article) {
      showToast((t) => t('help.conflict'), 'error', 6_000);
      void queryClient.invalidateQueries({ queryKey: helpKeys.one(article.id), exact: true });
      void queryClient.invalidateQueries({ queryKey: ['help'] });
      return;
    }
    if (failure.code === 'field_invalid' || failure.code === 'validation_failed') {
      const placed = helpServerProblems(failure.errors);
      setProblems(placed.problems);
      setChecked((n) => n + 1);
      if (placed.unplaced) setNotice((t, lang) => problemText(failure, t, lang));
      return;
    }
    setNotice((t, lang) => problemText(failure, t, lang));
  }

  const toastOf = (answer: { sideEffects?: string }, done: MessageKey) =>
    showToast((t) => t(answer.sideEffects === 'failed' ? 'common.sideEffectsLate' : done), answer.sideEffects === 'failed' ? 'info' : 'success');

  /**
   * Saves the form (creates the draft on the new page, and opens its page
   * unless a publish follows); the saved article, or null when it was refused.
   */
  async function save(publishing = false): Promise<AdminHelpArticle | null> {
    const checkedForm = helpWire(form, publishing || status === 'published');
    if ('problems' in checkedForm) {
      setProblems(checkedForm.problems);
      setChecked((n) => n + 1);
      return null;
    }
    setProblems({});
    setNotice(null);
    try {
      if (!article) {
        const answer = await createHelpArticle({ ...checkedForm.wire });
        storeHelpArticle(answer.article);
        if (!publishing) {
          showToast((t) => t('help.savedDraft'));
          void navigate(`/content/help/${answer.article.id}`, { replace: true });
        }
        return answer.article;
      }
      const body = helpPatchBody(checkedForm.wire, article);
      if (!body) return article;
      const answer = await updateHelpArticle(article.id, body);
      storeHelpArticle(answer.article);
      toastOf(answer, answer.article.status === 'draft' ? 'help.savedDraft' : 'help.savedLive');
      return answer.article;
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
      const current = dirty || !article ? await save(true) : article;
      if (!current) return;
      try {
        const answer = await publishHelpArticle(current.id, current.rev);
        storeHelpArticle(answer.article);
        toastOf(answer, 'help.publishedToast');
      } catch (error) {
        failed(error);
      } finally {
        // A new article was saved as a draft first: its page, published or not, so a retry does not add another.
        if (!article) void navigate(`/content/help/${current.id}`, { replace: true });
      }
    });

  const unpublish = () =>
    run('unpublish', async () => {
      if (!article) return;
      try {
        const answer = await unpublishHelpArticle(article.id, article.rev);
        storeHelpArticle(answer.article);
        toastOf(answer, 'help.unpublishedToast');
      } catch (error) {
        failed(error);
      }
    });

  const remove = () =>
    run('delete', async () => {
      if (!article) return;
      try {
        await deleteHelpArticle(article.id);
        forgetHelpArticle(article.id);
        showToast((t) => t('help.deleted'));
        void navigate('/content/help', { replace: true });
      } catch (error) {
        failed(error);
      }
    });

  const question = article ? (article.texts[locale]?.question ?? helpLocales.map((code) => article.texts[code]?.question).find(Boolean) ?? t('help.untitled')) : null;

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={
          question !== null ? (
            <bdi className="line-clamp-2 break-words whitespace-normal" title={question}>
              {question}
            </bdi>
          ) : (
            t('help.titleNew')
          )
        }
        crumb={t('help.crumb')}
        eyebrow={<BackLink>{t('help.title')}</BackLink>}
        meta={
          article && (
            <>
              <Badge variant={status === 'published' ? 'success' : 'muted'}>{t(status === 'published' ? 'help.status.published' : 'help.status.draft')}</Badge>
              <Badge variant="secondary">{t(helpTopicWord[article.topic])}</Badge>
              <Badge variant="secondary">{storeWord(initial.store, t)}</Badge>
              <span className="inline-flex items-center gap-1.5">
                {article.updatedBy ? (
                  <Worded text={(t) => t('settings.changedBy', { time: formatDateTime(article.updatedAt, locale), name: article.updatedBy?.displayName ?? '' })} />
                ) : (
                  t('settings.changedAt', { time: formatDateTime(article.updatedAt, locale) })
                )}
              </span>
            </>
          )
        }
        actions={
          writer && (
            <>
              {article && status === 'draft' && (
                <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => setOpen('delete')} disabled={busy !== null}>
                  <Trash2 aria-hidden="true" />
                  {t('help.delete')}
                </Button>
              )}
              {article && status === 'published' && (
                <Button variant="outline" onClick={() => setOpen('unpublish')} disabled={busy !== null}>
                  <Undo2 aria-hidden="true" />
                  {t('help.unpublish')}
                </Button>
              )}
              {status === 'draft' && (
                <Button onClick={() => setOpen('publish')} disabled={busy !== null}>
                  <Send aria-hidden="true" />
                  {t('help.publish')}
                </Button>
              )}
            </>
          )
        }
      />

      <div ref={formRef} className="grid min-w-0 gap-6">
        <fieldset disabled={!writer || busy !== null} className="grid min-w-0 gap-6">
          <Card className="gap-0 py-0">
            <CardHead icon={Settings2} tone="blue" title={t('help.section.place')} />
            <CardBody className="grid gap-5 sm:grid-cols-2">
              <Field id="help-topic" label={t('help.topic')}>
                {(control) => (
                  <NativeSelect {...control} value={form.topic} onChange={(event) => set({ topic: event.target.value as HelpTopic })}>
                    {helpTopicOrder.map((code) => (
                      <option key={code} value={code}>
                        {t(helpTopicWord[code])}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </Field>
              <div className="grid content-start gap-2">
                <span className="text-sm font-medium">{t('help.store')}</span>
                <Segmented label={t('help.store')} value={form.store} options={helpStores} text={(store) => storeWord(store, t)} onChange={(store) => set({ store })} className="w-full sm:w-96" />
                <p className="text-xs leading-relaxed text-muted-foreground">{t('help.store.hint')}</p>
              </div>
            </CardBody>
          </Card>
          <TextsCard form={form} set={set} err={err} problems={problems} />
        </fieldset>
        <PreviewCard form={form} language={preview} setLanguage={setPreview} />
      </div>

      {writer && (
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
            {article && (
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
              {busy === 'save' ? t('common.saving') : status === 'draft' ? t('help.saveDraft') : t('help.saveLive')}
            </Button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={open === 'publish'}
        onOpenChange={(shown) => !shown && busy === null && setOpen(null)}
        title={t('help.publish.title')}
        description={t('help.publish.body')}
        confirmLabel={t('help.publish')}
        busy={busy === 'publish'}
        onConfirm={() => void publish()}
      />
      <ConfirmDialog
        open={open === 'unpublish'}
        onOpenChange={(shown) => !shown && busy === null && setOpen(null)}
        title={t('help.unpublish.title')}
        description={t('help.unpublish.body')}
        confirmLabel={t('help.unpublish')}
        busy={busy === 'unpublish'}
        onConfirm={() => void unpublish()}
      />
      <ConfirmDialog
        open={open === 'delete'}
        onOpenChange={(shown) => !shown && busy === null && setOpen(null)}
        title={t('help.delete.title')}
        description={t('help.delete.body')}
        confirmLabel={t('help.delete')}
        destructive
        busy={busy === 'delete'}
        onConfirm={() => void remove()}
      />
    </div>
  );
}

type Set = (patch: Partial<HelpForm>) => void;
type ProblemOf = (field: HelpField) => string | undefined;

/** The question and answer of the three languages side by side (one under another on a narrow screen), each in its direction. */
function TextsCard({ form, set, err, problems }: { form: HelpForm; set: Set; err: ProblemOf; problems: HelpProblems }) {
  const { t } = useI18n();
  const setText = (code: Locale, part: 'question' | 'answer', value: string) => set({ texts: { ...form.texts, [code]: { ...form.texts[code], [part]: value } } });
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={FileText} tone="violet" title={t('help.section.texts')} />
      <CardBody className="grid gap-5">
        <p className="text-xs leading-relaxed text-muted-foreground">{t('help.texts.hint')}</p>
        {problems.texts && (
          <p className="flex items-start gap-2 text-sm text-destructive" role="alert">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {err('texts')}
          </p>
        )}
        <div className="grid gap-6 lg:grid-cols-3">
          {helpLocales.map((code) => {
            const text = form.texts[code];
            const pair = err(`texts.${code}`);
            const blank = text.question.trim() === '' && text.answer.trim() === '';
            const direction = code === 'fa' ? 'rtl' : 'ltr';
            return (
              <section key={code} lang={code} aria-labelledby={`help-language-${code}`} className="grid min-w-0 content-start gap-4 rounded-xl border p-4">
                <h3 id={`help-language-${code}`} className="flex items-center gap-2 text-sm font-semibold">
                  {localeNames[code]}
                  {blank && <span className="text-xs font-normal text-muted-foreground">{t('help.language.missing')}</span>}
                </h3>
                {pair && <p className="text-sm text-destructive">{pair}</p>}
                <Field id={`help-question-${code}`} label={t('help.question')} error={err(`texts.${code}.question`)}>
                  {(control) => (
                    <div className="grid gap-1">
                      <Input
                        {...control}
                        aria-invalid={control['aria-invalid'] || (Boolean(pair) && text.question.trim() === '')}
                        aria-label={`${t('help.question')} (${localeNames[code]})`}
                        dir={direction}
                        maxLength={HELP_LIMITS.questionMax}
                        autoComplete="off"
                        value={text.question}
                        onChange={(event) => setText(code, 'question', event.target.value)}
                      />
                      <Counter value={text.question} max={HELP_LIMITS.questionMax} />
                    </div>
                  )}
                </Field>
                <Field id={`help-answer-${code}`} label={t('help.answer')} error={err(`texts.${code}.answer`)}>
                  {(control) => (
                    <div className="grid gap-1">
                      <Textarea
                        {...control}
                        aria-invalid={control['aria-invalid'] || (Boolean(pair) && text.answer.trim() === '')}
                        aria-label={`${t('help.answer')} (${localeNames[code]})`}
                        dir={direction}
                        rows={8}
                        maxLength={HELP_LIMITS.answerMax}
                        value={text.answer}
                        onChange={(event) => setText(code, 'answer', event.target.value)}
                      />
                      <Counter value={text.answer} max={HELP_LIMITS.answerMax} />
                    </div>
                  )}
                </Field>
              </section>
            );
          })}
        </div>
      </CardBody>
    </Card>
  );
}

/** The app's help page as the article would show in it: the topic, the question opened on its answer; English where the language is not written. */
function PreviewCard({ form, language, setLanguage }: { form: HelpForm; language: Locale; setLanguage: (language: Locale) => void }) {
  const { t } = useI18n();
  const own = form.texts[language];
  const written = own.question.trim() !== '' && own.answer.trim() !== '';
  const english = form.texts.en;
  const shown = written ? own : english.question.trim() !== '' && english.answer.trim() !== '' ? english : null;
  const shownLanguage: Locale = written ? language : 'en';
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={Eye} tone="green" title={t('help.section.preview')} />
      <CardBody className="grid gap-4">
        <Segmented label={t('help.preview.language')} value={language} options={helpLocales} text={(code) => localeNames[code]} onChange={setLanguage} className="w-full sm:w-96" />
        {shown ? (
          <>
            {!written && <p className="text-xs text-muted-foreground">{t('help.preview.fallback', { language: localeNames[language] })}</p>}
            <div data-slot="help-preview" lang={shownLanguage} dir={shownLanguage === 'fa' ? 'rtl' : 'ltr'} className="grid w-full max-w-sm gap-3 justify-self-center rounded-2xl border bg-card p-4 shadow-xs">
              <p className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t(helpTopicWord[form.topic])}</p>
              <div className="grid gap-2 rounded-xl bg-muted/50 p-3">
                <p className="flex items-start justify-between gap-3 text-sm font-semibold">
                  <span className="min-w-0 break-words">{shown.question.trim()}</span>
                  <ChevronDown className="mt-0.5 size-4 shrink-0 rotate-180 text-muted-foreground" aria-hidden="true" />
                </p>
                <p className={cn('text-sm leading-relaxed break-words whitespace-pre-line text-secondary-foreground')}>{shown.answer.trim()}</p>
              </div>
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{t('help.preview.empty', { language: localeNames[language] })}</p>
        )}
      </CardBody>
    </Card>
  );
}
