import type { AdminBannedTerm, AdminTermStarterResult, BannedTermMatch, BannedTermSeverity, Locale, SideEffects } from '@app/shared';
import { Ban, ChevronDown, MoreHorizontal, PackagePlus, Pencil, Plus, Search, SearchX, Trash2, X } from 'lucide-react';
import { useCallback, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { Field } from '@/components/form/Field';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { NativeSelect } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { formatNumber, languageName, listOf } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient, useTerms } from '@/lib/queries';
import { useSearchHint } from '@/lib/searchHints';
import { can } from '@/lib/session';
import { commonRule, everyPlace, loadStarterTerms, placesBySeverity, severityTone, termBody, termFormOf, termLocales, termMatches, termProblemOf, termRules, termScopes, type TermForm, type TermRule } from '@/lib/terms';
import { showToast } from '@/lib/toast';
import { savedToast } from '@/lib/users';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';

interface TermResult {
  term: AdminBannedTerm;
  sideEffects: SideEffects;
}

const changed = () => void queryClient.invalidateQueries({ queryKey: ['terms'] });

/** `/moderation/terms`: banned terms (`?q=` a part of one), each with what it does in each place; added, changed, switched off and removed. */
export function TermsPage() {
  const { t } = useI18n();
  const hint = useSearchHint('terms');
  const { me } = useSession();
  const writer = can(me, 'moderation.terms');
  const [params, setParams] = useSearchParams();
  const q = params.get('q')?.trim() ?? '';
  const [draft, setDraft] = useState(q);
  const terms = useTerms(q);
  const items = terms.data?.pages.flatMap((page) => page.items) ?? [];
  const [editing, setEditing] = useState<AdminBannedTerm | 'new' | null>(null);
  const [removing, setRemoving] = useState<AdminBannedTerm | null>(null);
  const [busy, setBusy] = useState(false);
  const [starter, setStarter] = useState<'confirm' | AdminTermStarterResult | null>(null);
  const [loading, setLoading] = useState(false);
  // Focus goes back to the head's button when the starter dialogs close.
  const starterButton = useRef<HTMLButtonElement | null>(null);
  const returnFocus = useCallback((event: Event) => {
    const element = starterButton.current;
    if (!element?.isConnected) return;
    event.preventDefault();
    element.focus();
  }, []);

  async function addStarter() {
    setLoading(true);
    try {
      const result = await loadStarterTerms();
      if (result.terms.length > 0) changed();
      if (result.sideEffects === 'failed') showToast((t) => t('common.sideEffectsLate'), 'info', 6_000);
      setStarter(result);
    } catch (failure) {
      showToast((t, lang) => problemText(asApiError(failure), t, lang), 'error', 6_000);
      setStarter(null);
    } finally {
      setLoading(false);
    }
  }

  function search(event: FormEvent) {
    event.preventDefault();
    const value = draft.trim();
    setParams(value ? { q: value } : {}, { replace: true });
  }

  async function remove(term: AdminBannedTerm) {
    if (busy) return;
    setBusy(true);
    try {
      await apiRequest(`/v1/admin/banned-terms/${term.id}`, {
        method: 'DELETE',
      });
      changed();
      showToast((t) => t('terms.removed'));
      setRemoving(null);
    } catch (failure) {
      showToast((t, lang) => problemText(asApiError(failure), t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={Ban}
        title={t('terms.title')}
        actions={
          writer && (
            <>
              <Button ref={starterButton} variant="outline" onClick={() => setStarter('confirm')}>
                <PackagePlus aria-hidden="true" />
                {t('terms.starter.add')}
              </Button>
              <Button gradient onClick={() => setEditing('new')}>
                <Plus aria-hidden="true" />
                {t('terms.new')}
              </Button>
            </>
          )
        }
      />
      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
          <form role="search" className="relative min-w-0 flex-1 sm:max-w-md" onSubmit={search}>
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              type="text"
              enterKeyHint="search"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                // An emptied box ends the search: every term again, and the hint has the whole box (no clear button).
                if (event.target.value === '' && q) setParams({}, { replace: true });
              }}
              placeholder={hint.placeholder}
              aria-label={hint.full}
              autoComplete="off"
              className={cn('h-10 ps-9 max-sm:h-12', q ? 'pe-32 max-sm:pe-36' : 'pe-24 max-sm:pe-28')}
            />
            <span className="absolute inset-y-1 end-1 flex items-center gap-1">
              {q && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8"
                  aria-label={t('terms.searchClear')}
                  onClick={() => {
                    setDraft('');
                    setParams({}, { replace: true });
                  }}
                >
                  <X aria-hidden="true" />
                </Button>
              )}
              <Button type="submit" variant="secondary" size="sm" className="h-8">
                {t('common.search')}
              </Button>
            </span>
          </form>
        </div>
        {terms.isPending ? (
          <TableSkeleton rows={6} />
        ) : terms.isError && items.length === 0 ? (
          <div className="p-4">
            <LoadError error={terms.error} onRetry={() => void terms.refetch()} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState icon={q ? SearchX : Ban} title={q ? t('terms.noMatch') : t('terms.empty')} />
        ) : (
          <TermTable rows={items} writer={writer} onEdit={setEditing} onRemove={setRemoving} />
        )}
        {terms.hasNextPage && (
          <div className="flex justify-center border-t px-4 py-3">
            <Button variant="outline" size="sm" onClick={() => void terms.fetchNextPage()} disabled={terms.isFetchingNextPage}>
              <ChevronDown aria-hidden="true" />
              {t('common.loadMore')}
            </Button>
          </div>
        )}
      </Card>
      {editing && (
        <TermDialog
          term={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onDone={(result) => {
            changed();
            savedToast(result.sideEffects);
            setEditing(null);
          }}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && !busy && setRemoving(null)}
        title={t('terms.remove.title')}
        description={
          removing && (
            <span className="block rounded-lg border bg-muted px-3.5 py-2.5 text-foreground">
              <TermText term={removing} />
            </span>
          )
        }
        confirmLabel={t('terms.remove')}
        destructive
        busy={busy}
        onConfirm={() => removing && void remove(removing)}
      />
      {starter === 'confirm' && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && !loading && setStarter(null)}
          title={t('terms.starter.confirm.title')}
          description={t('terms.starter.confirm.body')}
          confirmLabel={t('terms.starter.confirm.action')}
          busy={loading}
          onConfirm={() => void addStarter()}
          onCloseAutoFocus={returnFocus}
        />
      )}
      {starter !== null && starter !== 'confirm' && <StarterResultDialog result={starter} onClose={() => setStarter(null)} onCloseAutoFocus={returnFocus} />}
    </div>
  );
}

/** What the starter list added (how many, and how many were here already), or that nothing was missing. */
function StarterResultDialog({ result, onClose, onCloseAutoFocus }: { result: AdminTermStarterResult; onClose: () => void; onCloseAutoFocus: (event: Event) => void }) {
  const { t, locale } = useI18n();
  const added = result.terms.length > 0;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{t(added ? 'terms.starter.done.title' : 'terms.starter.none.title')}</DialogTitle>
          <DialogDescription>{t(added ? 'terms.starter.done.body' : 'terms.starter.none.body')}</DialogDescription>
        </DialogHeader>
        {added && (
          <ul className="grid gap-1.5 text-sm">
            <li>{t('terms.starter.added', { count: formatNumber(result.terms.length, locale) })}</li>
            {result.skipped > 0 && <li className="text-muted-foreground">{t('terms.starter.skipped', { count: formatNumber(result.skipped, locale) })}</li>}
          </ul>
        )}
        <DialogFooter>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A term as typed: words wrap whole (a word longer than the line breaks only then); a pattern, which has no words, breaks anywhere. */
function TermText({ term }: { term: AdminBannedTerm }) {
  return (
    <bdi dir={term.match === 'regex' ? 'ltr' : 'auto'} className={cn('text-sm', term.match === 'regex' ? 'font-mono wrap-anywhere' : 'break-words')}>
      {term.term}
    </bdi>
  );
}

function SeverityBadge({ severity }: { severity: BannedTermSeverity }) {
  const { t } = useI18n();
  return (
    <Badge variant={severityTone[severity]} dot>
      {t(`termSeverity.${severity}` as MessageKey)}
    </Badge>
  );
}

/** What a term does and where: a line for each severity, the strictest first. */
function TermPlaces({ term, className }: { term: AdminBannedTerm; className?: string }) {
  const { t, locale } = useI18n();
  return (
    <ul className={cn('grid gap-1.5', className)}>
      {placesBySeverity(term.places).map(({ severity, places }) => (
        <li key={severity} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <SeverityBadge severity={severity} />
          <span className="text-xs font-normal text-muted-foreground">
            {places.length === termScopes.length ? t('terms.scope.all') : listOf(places.map((place) => t(`termScope.${place}` as MessageKey)), locale)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function TermTable({ rows, writer, onEdit, onRemove }: { rows: readonly AdminBannedTerm[]; writer: boolean; onEdit: (term: AdminBannedTerm) => void; onRemove: (term: AdminBannedTerm) => void }) {
  const { t, locale, dir } = useI18n();
  const [switching, setSwitching] = useState<string | null>(null);

  async function setActive(term: AdminBannedTerm, active: boolean) {
    setSwitching(term.id);
    try {
      const result = await apiRequest<TermResult>(`/v1/admin/banned-terms/${term.id}`, { method: 'PATCH', body: { active } });
      changed();
      savedToast(result.sideEffects);
    } catch (failure) {
      showToast((t, lang) => problemText(asApiError(failure), t, lang), 'error', 6_000);
    } finally {
      setSwitching(null);
    }
  }

  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('terms.col.term')}</TableHead>
          <TableHead className="hidden sm:table-cell">{t('terms.col.places')}</TableHead>
          <TableHead className="hidden md:table-cell">{t('terms.col.match')}</TableHead>
          <TableHead className="hidden lg:table-cell">{t('terms.col.language')}</TableHead>
          <TableHead>{t('terms.col.active')}</TableHead>
          {writer && (
            <TableHead className="w-12">
              <span className="sr-only">{t('common.actions')}</span>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((term) => (
          <TableRow key={term.id} className={cn(!term.active && 'text-muted-foreground')}>
            {/* On a phone what it does sits under the term (its column is hidden), so the term keeps the row's width. */}
            <TableCell className="max-w-72 min-w-36 font-medium whitespace-normal">
              <TermText term={term} />
              <TermPlaces term={term} className="mt-2 sm:hidden" />
            </TableCell>
            <TableCell className="hidden max-w-96 whitespace-normal sm:table-cell">
              <TermPlaces term={term} />
            </TableCell>
            <TableCell className="hidden text-sm md:table-cell">{t(`termMatch.${term.match}` as MessageKey)}</TableCell>
            <TableCell className="hidden text-sm lg:table-cell">{term.locale ? languageName(term.locale, locale) : t('terms.anyLanguage')}</TableCell>
            <TableCell>
              {writer ? (
                <Switch
                  checked={term.active}
                  disabled={switching === term.id}
                  onCheckedChange={(value) => void setActive(term, value)}
                  aria-label={t('terms.activeFor', { term: term.term })}
                  dir={dir}
                />
              ) : (
                // A reader sees the state as words, not as a switch they cannot use.
                <Badge variant={term.active ? 'success' : 'muted'} dot>
                  {term.active ? t('terms.state.on') : t('terms.state.off')}
                </Badge>
              )}
            </TableCell>
            {writer && (
              <TableCell className="text-end">
                <DropdownMenu dir={dir}>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" aria-label={t('terms.actionsFor', { term: term.term })}>
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => onEdit(term)}>
                      <Pencil aria-hidden="true" />
                      {t('common.edit')}
                    </DropdownMenuItem>
                    <DropdownMenuItem destructive onSelect={() => onRemove(term)}>
                      <Trash2 aria-hidden="true" />
                      {t('terms.remove')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** A place and what the term does there: side by side, one over the other on a phone. */
function PlaceRow({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={cn('grid gap-2 px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_17rem] sm:items-center sm:gap-4', className)}>
      <span className="text-sm">{label}</span>
      {children}
    </div>
  );
}

function TermDialog({ term, onClose, onDone }: { term: AdminBannedTerm | null; onClose: () => void; onDone: (result: TermResult) => void }) {
  const { t, locale, dir } = useI18n();
  const id = useId();
  const [form, setForm] = useState<TermForm>(() => termFormOf(term));
  // Keys, worded when drawn: a language switch with the dialog open words them again.
  const [problems, setProblems] = useState<{
    term?: MessageKey | undefined;
    places?: MessageKey | undefined;
  }>({});
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<TermForm>) => setForm((current) => ({ ...current, ...patch }));
  const setPlaces = (places: TermForm['places']) => {
    set({ places });
    setProblems((current) => ({ ...current, places: undefined }));
  };
  const ruleText = (rule: TermRule) => t(`termRule.${rule}` as MessageKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found: typeof problems = {};
    if (!form.term.trim()) found.term = 'form.required';
    if (commonRule(form.places) === 'none') found.places = 'terms.error.scope';
    setProblems(found);
    if (Object.keys(found).length > 0 || busy) return;
    const body = termBody(form, term);
    if (term && Object.keys(body).length === 0) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      const result = term
        ? await apiRequest<TermResult>(`/v1/admin/banned-terms/${term.id}`, {
            method: 'PATCH',
            body,
          })
        : await apiRequest<TermResult>('/v1/admin/banned-terms', {
            method: 'POST',
            body,
          });
      onDone(result);
    } catch (failure) {
      const problem = asApiError(failure);
      const known = termProblemOf(problem.errors[0]?.code ?? '');
      if (problem.code === 'conflict' && problem.reason === 'term_exists') setProblems({ term: 'terms.error.exists' });
      else if (known) setProblems({ term: known });
      else showToast((t, lang) => problemText(problem, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{term ? t('terms.edit') : t('terms.new')}</DialogTitle>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={(event) => void submit(event)} noValidate>
          <Field id={`${id}-term`} label={t('terms.field.term')} error={problems.term ? t(problems.term) : undefined}>
            {(control) => (
              <Input
                {...control}
                dir={form.match === 'regex' ? 'ltr' : 'auto'}
                className={cn(form.match === 'regex' && 'font-mono')}
                maxLength={200}
                value={form.term}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  set({ term: event.target.value });
                  setProblems((current) => ({ ...current, term: undefined }));
                }}
              />
            )}
          </Field>
          <div className="grid gap-2">
            <span className="text-sm font-medium">{t('terms.field.match')}</span>
            <Segmented<BannedTermMatch> label={t('terms.field.match')} value={form.match} options={termMatches} text={(m) => t(`termMatch.${m}` as MessageKey)} onChange={(match) => set({ match })} />
          </div>
          <fieldset className="grid gap-3" aria-describedby={cn(problems.places && `${id}-places-error`, `${id}-places-hint`)}>
            <legend className="mb-1.5 text-sm font-medium">{t('terms.field.places')}</legend>
            <p id={`${id}-places-hint`} className="text-xs leading-relaxed text-muted-foreground">
              {t('terms.places.hint')}
            </p>
            <div className="divide-y rounded-lg border">
              <PlaceRow label={t('terms.scope.all')} className="rounded-t-lg bg-muted/40 font-medium">
                {/* The rule every place has; none is chosen while they differ. */}
                <Segmented<TermRule | 'mixed'>
                  label={t('terms.scope.all')}
                  value={commonRule(form.places) ?? 'mixed'}
                  options={termRules}
                  text={(rule) => ruleText(rule as TermRule)}
                  onChange={(rule) => setPlaces(everyPlace(rule as TermRule))}
                />
              </PlaceRow>
              {termScopes.map((place) => (
                <PlaceRow key={place} label={t(`termScope.${place}` as MessageKey)}>
                  <Segmented<TermRule>
                    label={t(`termScope.${place}` as MessageKey)}
                    value={form.places[place]}
                    options={termRules}
                    text={ruleText}
                    onChange={(rule) => setPlaces({ ...form.places, [place]: rule })}
                  />
                </PlaceRow>
              ))}
            </div>
            {problems.places && (
              <p id={`${id}-places-error`} className="text-sm text-destructive">
                {t(problems.places)}
              </p>
            )}
          </fieldset>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field id={`${id}-locale`} label={t('terms.field.language')}>
              {(control) => (
                <NativeSelect {...control} value={form.locale} onChange={(event) => set({ locale: event.target.value as Locale | '' })}>
                  <option value="">{t('terms.anyLanguage')}</option>
                  {termLocales.map((l) => (
                    <option key={l} value={l}>
                      {languageName(l, locale)}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <div className="grid content-start gap-2">
              <label htmlFor={`${id}-active`} className="text-sm font-medium">
                {t('terms.col.active')}
              </label>
              <Switch id={`${id}-active`} checked={form.active} onCheckedChange={(active) => set({ active })} dir={dir} className="mt-2" />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t('common.saving') : term ? t('form.save') : t('terms.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
