import type { AdminField, AdminStarterResult, FieldType } from '@app/shared';
import { ArrowUpDown, CircleDot, Crown, EyeOff, Globe, Hash, ListChecks, MapPinned, MoreHorizontal, PackagePlus, Plus, RefreshCw, SlidersHorizontal, Type, type LucideIcon } from 'lucide-react';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { IconChip } from '@/components/ui/icon-chip';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import type { MessageKey } from '@/i18n/messages';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { PROFILE_VIDEO_KEY, useProfileVideoSetting } from '@/lib/appSettings';
import {
  contentKeys,
  contentName,
  countText,
  fieldReachesDecks,
  isChoice,
  loadStarter,
  rangeText,
  rebuildFilters,
  reloadCatalogue,
  saveFieldOrder,
  storeField,
  updateField,
  useFieldImpact,
  useFields,
} from '@/lib/content';
import { formatNumber } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { savedToast } from '@/lib/users';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { ProfileVideoCard } from '../app/ConfigCards';
import { ActiveCell, CatalogOrderDialog, EmptyCatalogue, RowMenu } from './CatalogParts';
import { FieldDialog } from './FieldDialog';

/**
 * `/content/fields`: the profile field catalogue, in the order the app asks
 * it; added, changed, turned off and reordered. Below it, the profile
 * video's switch and length.
 */
export function FieldsPage() {
  const { t, locale, dir } = useI18n();
  const { me } = useSession();
  const writer = can(me, 'content.write');
  const fields = useFields();
  const items = fields.data?.items ?? [];
  const [editing, setEditing] = useState<AdminField | 'new' | null>(null);
  const [ordering, setOrdering] = useState(false);
  const [turningOff, setTurningOff] = useState<AdminField | null>(null);
  const [switching, setSwitching] = useState<number | null>(null);
  const [starter, setStarter] = useState<'confirm' | AdminStarterResult | null>(null);
  const [loading, setLoading] = useState(false);
  // The menu does not take focus back when its item opened the confirmation.
  const starterFromMenu = useRef(false);
  // Where focus returns when the starter dialogs close: what opened them, else (the empty list's button is gone
  // once the list fills) the head's menu button.
  const starterOpener = useRef<HTMLElement | null>(null);
  const moreButton = useRef<HTMLButtonElement | null>(null);
  const openStarter = (fromMenu: boolean) => {
    const active = document.activeElement;
    starterOpener.current = fromMenu ? moreButton.current : active instanceof HTMLElement ? active : null;
    setStarter('confirm');
  };
  const returnFocus = useCallback((event: Event) => {
    const element = starterOpener.current?.isConnected ? starterOpener.current : moreButton.current?.isConnected ? moreButton.current : null;
    if (element === null) return;
    event.preventDefault();
    element.focus();
  }, []);
  const nameOf = (field: AdminField) => contentName(field.labels, locale, field.key);

  async function setActive(field: AdminField, active: boolean) {
    setSwitching(field.id);
    try {
      const result = await updateField(field.id, { baseRev: field.rev, active });
      storeField(result.field);
      savedToast(result.sideEffects);
      setTurningOff(null);
    } catch (failure) {
      const problem = asApiError(failure);
      if (problem.code === 'conflict' && problem.reason === 'stale') {
        showToast((t) => t('content.stale.field'), 'error', 6_000);
        setTurningOff(null);
        await reloadCatalogue(contentKeys.fields);
      } else showToast((t, lang) => problemText(problem, t, lang), 'error', 6_000);
    } finally {
      setSwitching(null);
    }
  }

  async function rebuild() {
    try {
      const result = await rebuildFilters();
      if (result.sideEffects === 'failed') showToast((t) => t('content.fields.resync.failed'), 'error', 6_000);
      else showToast((t) => t('content.fields.resync.done'));
    } catch (failure) {
      showToast((t, lang) => problemText(asApiError(failure), t, lang), 'error', 6_000);
    }
  }

  async function addStarter() {
    setLoading(true);
    try {
      const result = await loadStarter();
      if (result.sideEffects === 'failed') showToast((t) => t('common.sideEffectsLate'), 'info', 6_000);
      setStarter(result);
    } catch (failure) {
      showToast((t, lang) => problemText(asApiError(failure), t, lang), 'error', 6_000);
      setStarter(null);
    } finally {
      setLoading(false);
    }
  }

  // The page's one main action: the brand's gradient in the head; in the empty list it is a plain button.
  const newButton = (gradient: boolean) => (
    <Button gradient={gradient} onClick={() => setEditing('new')}>
      <Plus aria-hidden="true" />
      {t('content.fields.new')}
    </Button>
  );

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={ListChecks}
        title={t('content.fields.title')}
        description={t('content.fields.intro')}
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
              <DropdownMenu dir={dir}>
                <DropdownMenuTrigger asChild>
                  <Button ref={moreButton} variant="outline" size="icon" aria-label={t('content.fields.more')}>
                    <MoreHorizontal aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  onCloseAutoFocus={(event) => {
                    if (!starterFromMenu.current) return;
                    starterFromMenu.current = false;
                    event.preventDefault();
                  }}
                >
                  <DropdownMenuItem onSelect={() => void rebuild()}>
                    <RefreshCw aria-hidden="true" />
                    {t('content.fields.resync')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      starterFromMenu.current = true;
                      openStarter(true);
                    }}
                  >
                    <PackagePlus aria-hidden="true" />
                    {t('content.starter.add')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )
        }
      />
      <Card className="gap-0 overflow-hidden py-0">
        {fields.isPending ? (
          <TableSkeleton />
        ) : fields.isError ? (
          <div className="p-4">
            <LoadError error={fields.error} onRetry={() => void fields.refetch()} />
          </div>
        ) : items.length === 0 ? (
          <EmptyCatalogue
            icon={ListChecks}
            text={t('content.fields.empty')}
            action={
              writer ? (
                <>
                  {newButton(false)}
                  <Button variant="outline" onClick={() => openStarter(false)}>
                    <PackagePlus aria-hidden="true" />
                    {t('content.starter.add')}
                  </Button>
                </>
              ) : undefined
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t('content.fields.col.field')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('content.fields.col.kind')}</TableHead>
                <TableHead className="hidden lg:table-cell">{t('content.fields.col.options')}</TableHead>
                <TableHead className="w-24">{t('content.fields.col.active')}</TableHead>
                <TableHead className="w-14">
                  <span className="sr-only">{t('common.actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((field) => {
                const name = nameOf(field);
                return (
                  <TableRow key={field.id} className={cn(!field.active && 'text-muted-foreground')}>
                    <TableCell className="max-w-0 min-w-48 py-3.5 whitespace-normal sm:max-w-none">
                      <span className="flex min-w-0 items-start gap-3">
                        <IconChip icon={KIND_ICON[field.kind]} className={cn('mt-0.5', !field.active && 'opacity-60')} />
                        <span className="grid min-w-0 gap-1">
                          <span className={cn('break-words', field.active ? 'font-semibold text-foreground' : 'font-medium')}>
                            <bdi>{name}</bdi>
                          </span>
                          <code dir="ltr" className="w-fit max-w-full truncate font-mono text-xs text-muted-foreground">
                            {field.key}
                          </code>
                          <FieldFlags field={field} />
                        </span>
                      </span>
                    </TableCell>
                    <TableCell className={cn('hidden text-sm sm:table-cell', field.active && 'text-secondary-foreground')}>{t(`fieldKind.${field.kind}` as MessageKey)}</TableCell>
                    <TableCell className={cn('hidden text-sm tabular-nums lg:table-cell', field.active && 'text-secondary-foreground')}>
                      <FieldShape field={field} />
                    </TableCell>
                    <TableCell>
                      <ActiveCell
                        active={field.active}
                        writer={writer}
                        busy={switching === field.id}
                        label={t('content.fields.activeFor', { field: name })}
                        onChange={(active) => (active ? void setActive(field, true) : setTurningOff(field))}
                      />
                    </TableCell>
                    <TableCell className="text-end">
                      <RowMenu writer={writer} label={t('content.fields.actionsFor', { field: name })} onOpen={() => setEditing(field)} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>
      <ProfileVideoSetting />
      {editing && (
        <FieldDialog
          field={editing === 'new' ? null : editing}
          writer={writer}
          onClose={() => setEditing(null)}
          onSaved={(result) => {
            storeField(result.field);
            savedToast(result.sideEffects);
            setEditing(null);
          }}
        />
      )}
      {ordering && (
        <CatalogOrderDialog
          items={items.map((field) => ({ id: field.id, name: nameOf(field), code: field.key, muted: !field.active }))}
          onClose={() => setOrdering(false)}
          save={saveFieldOrder}
          onSaved={(result) => {
            queryClient.setQueryData(contentKeys.fields, { items: result.items });
            savedToast(result.sideEffects, 'content.order.saved');
            setOrdering(false);
          }}
          onStale={() => {
            showToast((t) => t('content.stale.order'), 'error', 6_000);
            setOrdering(false);
            void reloadCatalogue(contentKeys.fields);
          }}
        />
      )}
      {turningOff && (
        <TurnOffDialog
          field={turningOff}
          busy={switching === turningOff.id}
          onCancel={() => setTurningOff(null)}
          onConfirm={() => void setActive(turningOff, false)}
        />
      )}
      {starter === 'confirm' && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && !loading && setStarter(null)}
          title={t('content.starter.confirm.title')}
          description={t('content.starter.confirm.body')}
          confirmLabel={t('content.starter.confirm.action')}
          busy={loading}
          onConfirm={() => void addStarter()}
          onCloseAutoFocus={returnFocus}
        />
      )}
      {starter !== null && starter !== 'confirm' && <StarterResultDialog result={starter} onClose={() => setStarter(null)} onCloseAutoFocus={returnFocus} />}
    </div>
  );
}

/** The profile video's card, keyed by its version: a save (or a newer read) starts it again from what is stored. */
function ProfileVideoSetting() {
  const setting = useProfileVideoSetting();
  const [notice, setNotice] = useState<Wording | null>(null);
  if (setting.isPending) return <Skeleton className="h-56 w-full rounded-xl" />;
  if (setting.isError) return <LoadError error={setting.error} onRetry={() => void setting.refetch()} />;
  const item = setting.data.items.find((held) => held.key === PROFILE_VIDEO_KEY);
  // A notice is a function of the language: stored as a value, never run as a state updater.
  return item ? <ProfileVideoCard key={item.version} item={item} notice={notice} setNotice={(text) => setNotice(() => text)} /> : null;
}

/** What the starter list added, by name (fields, then prompts), and the starter fields left out, by key; or that nothing was missing. */
function StarterResultDialog({ result, onClose, onCloseAutoFocus }: { result: AdminStarterResult; onClose: () => void; onCloseAutoFocus: (event: Event) => void }) {
  const { t, locale } = useI18n();
  const added = result.fields.length > 0 || result.prompts.length > 0;
  const count = (n: number) => formatNumber(n, locale);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{t(added ? 'content.starter.done.title' : 'content.starter.none.title')}</DialogTitle>
          <DialogDescription>{t(added ? 'content.starter.done.body' : 'content.starter.none.body')}</DialogDescription>
        </DialogHeader>
        {result.fields.length > 0 && (
          <StarterSection title={t('content.starter.fields', { count: count(result.fields.length) })}>
            {result.fields.map((field) => (
              <li key={field.id} className="flex min-w-0 items-baseline justify-between gap-3">
                <bdi className="min-w-0 break-words">{contentName(field.labels, locale, field.key)}</bdi>
                <code dir="ltr" className="shrink-0 font-mono text-xs text-muted-foreground">
                  {field.key}
                </code>
              </li>
            ))}
          </StarterSection>
        )}
        {result.prompts.length > 0 && (
          <StarterSection title={t('content.starter.prompts', { count: count(result.prompts.length) })}>
            {result.prompts.map((prompt) => (
              <li key={prompt.id} className="flex min-w-0 items-baseline justify-between gap-3">
                <bdi className="min-w-0 break-words">{contentName(prompt.texts, locale, String(prompt.id))}</bdi>
                {prompt.kind === 'voice' && <Badge variant="secondary">{t('promptKind.voice')}</Badge>}
              </li>
            ))}
          </StarterSection>
        )}
        {added && result.skipped.fields.length > 0 && (
          <StarterSection title={t('content.starter.skipped', { count: count(result.skipped.fields.length) })} note={t('content.starter.skipped.why')}>
            {result.skipped.fields.map((key) => (
              <li key={key}>
                <code dir="ltr" className="font-mono text-xs text-muted-foreground">
                  {key}
                </code>
              </li>
            ))}
          </StarterSection>
        )}
        <DialogFooter>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StarterSection({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      <ul className="grid max-h-56 gap-1.5 overflow-y-auto rounded-lg border p-3 text-sm">{children}</ul>
    </section>
  );
}

/** A field's type as the icon of its row (decorative: the Type column and the dialog say it in words). */
const KIND_ICON: Readonly<Record<FieldType, LucideIcon>> = { single: CircleDot, multi: ListChecks, text: Type, number: Hash, place: MapPinned, country: Globe };

type Flag = { key: MessageKey; tone: 'secondary' | 'outline' | 'default' | 'warning' | 'destructive'; icon?: LucideIcon; dot?: boolean };

/** What a field is, as pills under its name: plain facts quiet, a paid filter in the brand's tint, sensitive and deleting answers in their state's colour with a dot. */
function FieldFlags({ field }: { field: AdminField }) {
  const { t } = useI18n();
  const flags: Flag[] = [];
  if (field.required) flags.push({ key: 'content.fields.flag.required', tone: 'secondary' });
  if (!field.public) flags.push({ key: 'content.fields.flag.private', tone: 'outline', icon: EyeOff });
  if (field.filterable && field.heightFilter) {
    flags.push(field.premiumFilter ? { key: 'content.fields.flag.paidHeight', tone: 'default', icon: Crown } : { key: 'content.fields.flag.height', tone: 'secondary', icon: SlidersHorizontal });
  } else if (field.filterable) {
    flags.push(field.premiumFilter ? { key: 'content.fields.flag.paid', tone: 'default', icon: Crown } : { key: 'content.fields.flag.filter', tone: 'secondary', icon: SlidersHorizontal });
  }
  if (field.sensitive) flags.push({ key: 'content.fields.flag.sensitive', tone: 'warning', dot: true });
  if (field.purging) flags.push({ key: 'content.fields.flag.purging', tone: 'destructive', dot: true });
  if (flags.length === 0) return null;
  return (
    <span className="mt-0.5 flex flex-wrap gap-1">
      {flags.map(({ key, tone, icon: Icon, dot }) => (
        <Badge key={key} variant={tone} dot={dot ?? false}>
          {Icon && <Icon aria-hidden="true" />}
          {t(key)}
        </Badge>
      ))}
    </span>
  );
}

/** A field's options (their count) or range (with its unit); "—" for the others. */
function FieldShape({ field }: { field: AdminField }) {
  const { t, locale } = useI18n();
  if (isChoice(field.kind)) {
    const offered = field.options.filter((option) => option.active).length;
    return <>{t('content.fields.optionCount', { count: formatNumber(offered, locale) })}</>;
  }
  if (field.kind === 'number' && field.min !== null && field.max !== null) {
    return <span className="whitespace-nowrap">{rangeText(field.min, field.max, field.unit, locale)}</span>;
  }
  return <span className="text-muted-foreground">{t('common.none')}</span>;
}

/** "Turn this field off?", naming the decks re-checked when it reaches them. */
function TurnOffDialog({ field, busy, onCancel, onConfirm }: { field: AdminField; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t, locale } = useI18n();
  const reaches = fieldReachesDecks(field);
  const impact = useFieldImpact(reaches ? field.id : null);
  const counting = reaches && impact.isPending;
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && !busy && onCancel()}
      title={t('content.fields.off.title')}
      description={
        <>
          <span>{t('content.fields.off.body')}</span>
          {reaches && impact.data && <span>{t('content.cost', { count: countText(impact.data.listed, t, locale) })}</span>}
          {counting && <span className="text-muted-foreground">{t('content.counting')}</span>}
        </>
      }
      confirmLabel={t('content.fields.off.confirm')}
      busy={busy}
      confirmDisabled={counting}
      onConfirm={onConfirm}
    />
  );
}
