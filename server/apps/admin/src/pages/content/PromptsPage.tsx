import { PROMPT_TEXT_MAX, type AdminPrompt } from '@app/shared';
import { ArrowUpDown, MessageSquareQuote, Mic, Plus, TriangleAlert, Type } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { IconChip } from '@/components/ui/icon-chip';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Segmented } from '@/components/ui/segmented';
import { focusFirstInput } from '@/lib/dialogFocus';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { MessageKey } from '@/i18n/messages';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { OPENER_IDEAS_KEY, OPENER_KEY, useOpenerSettings } from '@/lib/appSettings';
import {
  contentKeys,
  contentName,
  countText,
  createPrompt,
  promptCreateBody,
  promptFormOf,
  promptProblem,
  promptUpdateBody,
  reloadCatalogue,
  savePromptOrder,
  storePrompt,
  updatePrompt,
  usePromptImpact,
  usePrompts,
  type PromptForm,
  type PromptList,
  type PromptResult,
} from '@/lib/content';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { savedToast } from '@/lib/users';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { OpenerCard } from '../app/ConfigCards';
import { ActiveCell, CatalogOrderDialog, EmptyCatalogue, FormSection, LanguageChips, LocalizedInputs, RowMenu, SwitchRow } from './CatalogParts';

/**
 * `/content/prompts`: the questions people answer on their profile, in the
 * app's order; added, changed, turned off and reordered. Below them, the
 * opening question's switch and the questions the app suggests for it.
 */
export function PromptsPage() {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const writer = can(me, 'content.write');
  const prompts = usePrompts();
  const items = prompts.data?.items ?? [];
  const [editing, setEditing] = useState<AdminPrompt | 'new' | null>(null);
  const [ordering, setOrdering] = useState(false);
  const [turningOff, setTurningOff] = useState<AdminPrompt | null>(null);
  const [switching, setSwitching] = useState<number | null>(null);
  const textOf = (prompt: AdminPrompt) => contentName(prompt.texts, locale, t('common.none'));
  const editable = (_prompt: AdminPrompt) => writer;

  async function setActive(prompt: AdminPrompt, active: boolean) {
    setSwitching(prompt.id);
    try {
      const result = await updatePrompt(prompt.id, { baseRev: prompt.rev, active });
      storePrompt(result.prompt);
      savedToast(result.sideEffects);
      setTurningOff(null);
    } catch (failure) {
      const problem = asApiError(failure);
      if (problem.code === 'conflict' && problem.reason === 'stale') {
        showToast((t) => t('content.stale.prompt'), 'error', 6_000);
        setTurningOff(null);
        await reloadCatalogue(contentKeys.prompts);
      } else showToast((t, lang) => problemText(problem, t, lang), 'error', 6_000);
    } finally {
      setSwitching(null);
    }
  }

  // The page's one main action: the brand's gradient in the head; in the empty list it is a plain button.
  const newButton = (gradient: boolean) => (
    <Button gradient={gradient} onClick={() => setEditing('new')}>
      <Plus aria-hidden="true" />
      {t('content.prompts.new')}
    </Button>
  );

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={MessageSquareQuote}
        title={t('content.prompts.title')}
        description={t('content.prompts.intro')}
        actions={
          writer &&
          items.length > 0 && (
            <>
              {newButton(true)}
              {items.length > 1 && (
                <Button variant="outline" onClick={() => setOrdering(true)}>
                  <ArrowUpDown aria-hidden="true" />
                  {t('content.order.title')}
                </Button>
              )}
            </>
          )
        }
      />
      <Card className="gap-0 overflow-hidden py-0">
        {prompts.isPending ? (
          <TableSkeleton />
        ) : prompts.isError ? (
          <div className="p-4">
            <LoadError error={prompts.error} onRetry={() => void prompts.refetch()} />
          </div>
        ) : items.length === 0 ? (
          <EmptyCatalogue icon={MessageSquareQuote} text={t('content.prompts.empty')} action={writer ? newButton(false) : undefined} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t('content.prompts.col.prompt')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('content.prompts.col.languages')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('content.prompts.col.kind')}</TableHead>
                <TableHead className="w-24">{t('content.prompts.col.active')}</TableHead>
                <TableHead className="w-14">
                  <span className="sr-only">{t('common.actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((prompt) => {
                const text = textOf(prompt);
                return (
                  <TableRow key={prompt.id} className={cn(!prompt.active && 'text-muted-foreground')}>
                    <TableCell className="max-w-0 min-w-48 py-3.5 whitespace-normal sm:max-w-none">
                      <span className="flex min-w-0 items-center gap-3">
                        <IconChip icon={prompt.kind === 'voice' ? Mic : MessageSquareQuote} className={cn(!prompt.active && 'opacity-60')} />
                        <span className={cn('min-w-0 break-words', prompt.active ? 'font-semibold text-foreground' : 'font-medium')}>
                          <bdi>{text}</bdi>
                        </span>
                      </span>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <LanguageChips texts={prompt.texts} />
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <Badge variant={prompt.kind === 'voice' ? 'info' : 'secondary'}>
                        {prompt.kind === 'voice' ? <Mic aria-hidden="true" /> : <Type aria-hidden="true" />}
                        {t(`promptKind.${prompt.kind}` as MessageKey)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <ActiveCell
                        active={prompt.active}
                        writer={editable(prompt)}
                        busy={switching === prompt.id}
                        label={t('content.prompts.activeFor', { prompt: text })}
                        onChange={(active) => (active ? void setActive(prompt, true) : setTurningOff(prompt))}
                      />
                    </TableCell>
                    <TableCell className="text-end">
                      <RowMenu writer={editable(prompt)} label={t('content.prompts.actionsFor', { prompt: text })} onOpen={() => setEditing(prompt)} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>
      <OpenerSetting />
      {editing && (
        <PromptDialog
          prompt={editing === 'new' ? null : editing}
          writer={editing === 'new' ? writer : editable(editing)}
          onClose={() => setEditing(null)}
          onSaved={(result) => {
            storePrompt(result.prompt);
            savedToast(result.sideEffects);
            setEditing(null);
          }}
        />
      )}
      {ordering && (
        <CatalogOrderDialog
          items={items.map((prompt) => ({ id: prompt.id, name: textOf(prompt), muted: !prompt.active }))}
          onClose={() => setOrdering(false)}
          save={savePromptOrder}
          onSaved={(result) => {
            queryClient.setQueryData(contentKeys.prompts, { items: result.items });
            savedToast(result.sideEffects, 'content.order.saved');
            setOrdering(false);
          }}
          onStale={() => {
            showToast((t) => t('content.stale.order'), 'error', 6_000);
            setOrdering(false);
            void reloadCatalogue(contentKeys.prompts);
          }}
        />
      )}
      {turningOff && (
        <PromptOffConfirm
          prompt={turningOff}
          busy={switching === turningOff.id}
          onCancel={() => setTurningOff(null)}
          onConfirm={() => void setActive(turningOff, false)}
        />
      )}
    </div>
  );
}

/** The opening question's settings, read on their own so the prompts never wait for them. */
function OpenerSetting() {
  const settings = useOpenerSettings();
  const [notice, setNotice] = useState<Wording | null>(null);
  if (settings.isPending) return <Skeleton className="h-96 w-full rounded-xl" />;
  if (settings.isError) return <LoadError error={settings.error} onRetry={() => void settings.refetch()} />;
  const item = settings.data.items.find((held) => held.key === OPENER_KEY);
  const ideas = settings.data.items.find((held) => held.key === OPENER_IDEAS_KEY);
  // A notice is a function of the language: stored as a value, never run as a state updater.
  return item && ideas ? <OpenerCard key={`${String(item.version)}-${String(ideas.version)}`} item={item} ideas={ideas} notice={notice} setNotice={(text) => setNotice(() => text)} /> : null;
}

const PROMPT_KINDS = ['text', 'voice'] as const;

/** A prompt's texts in three languages, how it is answered and its switch: a new one or an edit; read-only for a reader. */
function PromptDialog({ prompt, writer, onClose, onSaved }: { prompt: AdminPrompt | null; writer: boolean; onClose: () => void; onSaved: (result: PromptResult) => void }) {
  const { t } = useI18n();
  const id = useId();
  const [base, setBase] = useState(prompt);
  const [form, setForm] = useState<PromptForm>(() => promptFormOf(prompt));
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const [formProblem, setFormProblem] = useWording();
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState<Record<string, unknown> | null>(null);
  const readOnly = !writer;
  const errorId = `${id}-text-error`;
  const formRef = useRef<HTMLFormElement>(null);
  const [checked, setChecked] = useState(0);
  useEffect(() => {
    // After a check found a problem: the first text at fault is focused and brought into view.
    if (checked === 0) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    first?.focus();
    first?.scrollIntoView?.({ block: 'center' });
  }, [checked]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || readOnly) return;
    const found = promptProblem(form);
    setProblem(found);
    setFormProblem(null);
    if (found) {
      setChecked((n) => n + 1);
      return;
    }
    const body = base ? promptUpdateBody(form, base) : promptCreateBody(form);
    if (!body) {
      onClose();
      return;
    }
    // Turning it off asks first, with what it costs (as the list's switch does).
    if (base && body['active'] === false) setConfirmOff(body);
    else void send(body);
  }

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    try {
      onSaved(base ? await updatePrompt(base.id, body) : await createPrompt(body));
    } catch (failure) {
      const refused = asApiError(failure);
      if (base && refused.code === 'conflict' && refused.reason === 'stale') {
        showToast((t) => t('content.stale.prompt'), 'error', 6_000);
        await reloadCatalogue(contentKeys.prompts);
        const fresh = queryClient.getQueryData<PromptList>(contentKeys.prompts)?.items.find((item) => item.id === base.id);
        if (fresh) {
          setBase(fresh);
          setForm(promptFormOf(fresh));
        } else onClose();
      } else setFormProblem((t, lang) => problemText(refused, t, lang));
    } finally {
      setBusy(false);
      setConfirmOff(null);
    }
  }

  const title = base === null ? t('content.prompts.new') : readOnly ? t('content.prompts.viewTitle') : t('content.prompts.edit');
  // An edit saves once something differs from the prompt as loaded; a new one is checked when saved.
  const unchanged = base !== null && promptUpdateBody(form, base) === null;
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent wide className="max-h-[90dvh]" onOpenAutoFocus={focusFirstInput}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form ref={formRef} className="grid min-w-0 gap-5" onSubmit={submit} noValidate>
          <FormSection title={t('content.prompts.text')} className="border-t-0 pt-0">
            <LocalizedInputs
              id={`${id}-text`}
              value={form.texts}
              max={PROMPT_TEXT_MAX}
              readOnly={readOnly}
              multiline
              invalid={problem !== null}
              describedBy={problem ? errorId : undefined}
              onChange={(texts) => {
                setForm((current) => ({ ...current, texts }));
                setProblem(null);
              }}
            />
            {problem && (
              <p id={errorId} role="alert" className="text-sm text-destructive">
                {t(problem)}
              </p>
            )}
          </FormSection>
          <FormSection title={t('content.prompts.kind')}>
            {base === null && !readOnly ? (
              <Segmented
                label={t('content.prompts.kind')}
                value={form.kind}
                options={PROMPT_KINDS}
                text={(kind) => t(`promptKind.${kind}`)}
                icon={(kind) => (kind === 'voice' ? Mic : Type)}
                onChange={(kind) => setForm((current) => ({ ...current, kind }))}
              />
            ) : (
              <p className="text-sm">{t(`promptKind.${form.kind}`)}</p>
            )}
            <p className="text-sm text-muted-foreground">{t(form.kind === 'voice' ? 'content.prompts.kindVoice' : 'content.prompts.kindText')}</p>
          </FormSection>
          <SwitchRow id={`${id}-active`} label={t('content.prompts.active')} checked={form.active} disabled={readOnly} onCheckedChange={(active) => setForm((current) => ({ ...current, active }))} />
          {formProblem && (
            <Alert variant="destructive">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>
                <Worded text={formProblem} />
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {readOnly ? t('common.close') : t('common.cancel')}
            </Button>
            {!readOnly && (
              <Button type="submit" disabled={busy || unchanged}>
                {busy ? t('common.saving') : base === null ? t('content.prompts.create') : t('form.save')}
              </Button>
            )}
          </DialogFooter>
        </form>
        {confirmOff && base && <PromptOffConfirm prompt={base} busy={busy} onCancel={() => setConfirmOff(null)} onConfirm={() => void send(confirmOff)} />}
      </DialogContent>
    </Dialog>
  );
}

/** "Turn this prompt off?", naming the cards in Discover checked again (the catalogue version moves). */
function PromptOffConfirm({ prompt, busy, onCancel, onConfirm }: { prompt: AdminPrompt; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t, locale } = useI18n();
  const impact = usePromptImpact(prompt.id);
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && !busy && onCancel()}
      title={t('content.prompts.off.title')}
      description={
        <>
          <span>{t('content.prompts.off.body')}</span>
          {impact.data && <span>{t('content.cost', { count: countText(impact.data.listed, t, locale) })}</span>}
          {impact.isPending && <span className="text-muted-foreground">{t('content.counting')}</span>}
        </>
      }
      confirmLabel={t('content.prompts.off.confirm')}
      busy={busy}
      confirmDisabled={impact.isPending}
      onConfirm={onConfirm}
    />
  );
}
