import type { AdminFlag, FlagRuleName } from '@app/shared';
import { MoreHorizontal, Pencil, Plus, Server, ToggleRight, Trash2 } from 'lucide-react';
import { Fragment, useCallback, useRef, useState } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/useI18n';
import { usePlanChoices } from '@/lib/campaigns';
import { deleteFlag, dropFlag, flagKeys, flagRows, flagRuleChips, storeFlag, useFlags, writeFlag, type FlagRow } from '@/lib/flags';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { FlagDialog } from './FlagDialog';

type Open = { kind: 'new' } | { kind: 'create'; key: string; rules: readonly FlagRuleName[] } | { kind: 'edit'; flag: AdminFlag; rules: readonly FlagRuleName[] | null } | { kind: 'delete'; flag: AdminFlag };

/**
 * `/growth/flags`: every feature flag by key, with the flags the server
 * itself reads (marked, never deleted, shown even before they exist). The
 * app gets the others in `GET /v1/me`. Writers turn a flag on or off in its
 * row and change the rest in a dialog.
 */
export function FlagsPage() {
  const { t } = useI18n();
  const { me } = useSession();
  const writer = can(me, 'config.write');
  const flags = useFlags();
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Where focus returns when a dialog closes: the row's menu a dialog was opened from, else what opened it.
  const opener = useRef<HTMLElement | null>(null);
  const openDialog = (next: Open) => {
    const active = document.activeElement;
    const fromMenu = active instanceof HTMLElement && active.closest('[role="menu"]') !== null;
    const key = next.kind === 'edit' || next.kind === 'delete' ? next.flag.key : null;
    opener.current = fromMenu && key !== null ? document.querySelector<HTMLElement>(`[data-flag-menu="${CSS.escape(key)}"]`) : active instanceof HTMLElement ? active : null;
    setOpen(next);
  };
  const returnFocus = useCallback((event: Event) => {
    const element = opener.current;
    if (!element?.isConnected) return;
    event.preventDefault();
    element.focus();
  }, []);

  async function toggle(flag: AdminFlag, enabled: boolean) {
    setBusy(flag.key);
    try {
      const answer = await writeFlag(flag.key, { baseRev: flag.rev, description: flag.description, enabled, percent: flag.percent, rules: flag.rules });
      storeFlag(answer.flag);
      showToast((t) => t(answer.sideEffects === 'failed' ? 'common.sideEffectsLate' : 'flags.saved'));
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict') {
        showToast((t) => t('flags.conflict'), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: flagKeys.list });
      } else showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(null);
    }
  }

  async function remove(flag: AdminFlag) {
    setBusy(flag.key);
    try {
      await deleteFlag(flag.key, flag.rev);
      dropFlag(flag.key);
      showToast((t) => t('flags.deleted'));
      setOpen(null);
    } catch (error) {
      const failure = asApiError(error);
      setOpen(null);
      if (failure.code === 'conflict') {
        showToast((t) => t('flags.conflict'), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: flagKeys.list });
      } else showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(null);
    }
  }

  const rows = flags.data ? flagRows(flags.data) : [];
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={t('flags.title')}
        actions={
          writer && (
            <Button gradient onClick={() => openDialog({ kind: 'new' })}>
              <Plus aria-hidden="true" />
              {t('flags.new')}
            </Button>
          )
        }
      />
      <Card className="gap-0 overflow-hidden py-0">
        {flags.isPending ? (
          <TableSkeleton rows={5} />
        ) : flags.isError ? (
          <div className="p-4">
            <LoadError error={flags.error} onRetry={() => void flags.refetch()} />
          </div>
        ) : rows.length === 0 ? (
          <EmptyState icon={ToggleRight} title={t('flags.empty')} />
        ) : (
          <FlagTable rows={rows} writer={writer} busy={busy} onToggle={(flag, on) => void toggle(flag, on)} onOpen={openDialog} />
        )}
      </Card>
      {open?.kind === 'new' && <FlagDialog flag={null} rules={null} onClose={() => setOpen(null)} onCloseAutoFocus={returnFocus} />}
      {open?.kind === 'create' && <FlagDialog flag={null} createKey={open.key} rules={open.rules} onClose={() => setOpen(null)} onCloseAutoFocus={returnFocus} />}
      {open?.kind === 'edit' && <FlagDialog flag={open.flag} rules={open.rules} onClose={() => setOpen(null)} onCloseAutoFocus={returnFocus} />}
      <ConfirmDialog
        open={open?.kind === 'delete'}
        onOpenChange={(shown) => !shown && busy === null && setOpen(null)}
        onCloseAutoFocus={returnFocus}
        title={t('flags.delete.title')}
        description={t('flags.delete.body')}
        confirmLabel={t('flags.delete')}
        destructive
        busy={busy !== null}
        onConfirm={() => open?.kind === 'delete' && void remove(open.flag)}
      />
    </div>
  );
}

function FlagTable({
  rows,
  writer,
  busy,
  onToggle,
  onOpen,
}: {
  rows: readonly FlagRow[];
  writer: boolean;
  busy: string | null;
  onToggle: (flag: AdminFlag, on: boolean) => void;
  onOpen: (open: Open) => void;
}) {
  const { t, locale } = useI18n();
  const plans = usePlanChoices([], locale, useFlags().data?.plans);
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('flags.col.key')}</TableHead>
          <TableHead>{t('flags.col.on')}</TableHead>
          <TableHead className="hidden text-end sm:table-cell">{t('flags.col.share')}</TableHead>
          <TableHead className="hidden md:table-cell">{t('flags.col.who')}</TableHead>
          {writer && (
            <TableHead className="w-12">
              <span className="sr-only">{t('common.actions')}</span>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => {
          if (row.kind === 'missing') {
            return (
              <TableRow key={row.key}>
                <TableCell className="py-3.5 align-top">
                  <KeyCell flagKey={row.key} note={null} server />
                </TableCell>
                <TableCell className="py-3.5 align-top">
                  <Badge variant="muted">{t('flags.notCreated')}</Badge>
                </TableCell>
                {/* The share and rule columns hide on a phone: a span over them would add columns there. */}
                <TableCell className="hidden sm:table-cell" />
                <TableCell className="hidden md:table-cell" />
                {writer && (
                  <TableCell className="py-3 text-end align-top">
                    <Button size="sm" variant="outline" className="max-sm:px-2.5" onClick={() => onOpen({ kind: 'create', key: row.key, rules: row.rules })}>
                      <Plus aria-hidden="true" />
                      <span className="max-sm:sr-only">{t('flags.create')}</span>
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            );
          }
          const flag = row.flag;
          const chips = flagRuleChips(flag.rules, t, locale, plans.name);
          return (
            <TableRow key={flag.key}>
              <TableCell className="py-3.5 align-top">
                <KeyCell flagKey={flag.key} note={flag.description} server={flag.server} />
                {/* Without their columns (a phone) the share and the rules sit under the key. */}
                <span className="mt-1.5 flex flex-wrap gap-1 md:hidden">
                  <Badge variant="outline" className="tabular-nums sm:hidden">
                    {t('flags.percent', { value: flag.percent })}
                  </Badge>
                  <RuleChips chips={chips} />
                </span>
              </TableCell>
              <TableCell className="py-3.5 align-top">
                {writer ? (
                  <Switch checked={flag.enabled} disabled={busy !== null} aria-label={t('flags.onFor', { key: flag.key })} onCheckedChange={(on) => onToggle(flag, on)} />
                ) : (
                  <Badge variant={flag.enabled ? 'success' : 'muted'} dot>
                    {flag.enabled ? t('flags.state.on') : t('flags.state.off')}
                  </Badge>
                )}
              </TableCell>
              <TableCell className="hidden py-3.5 text-end align-top tabular-nums sm:table-cell">{t('flags.percent', { value: flag.percent })}</TableCell>
              <TableCell className="hidden py-3.5 align-top md:table-cell">
                <span className="flex flex-wrap gap-1">
                  <RuleChips chips={chips} />
                </span>
              </TableCell>
              {writer && (
                <TableCell className="py-2.5 text-end align-top">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" data-flag-menu={flag.key} aria-label={t('flags.actionsFor', { key: flag.key })}>
                        <MoreHorizontal aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    {/* An item opens a dialog: the menu gives focus to it, not back to its trigger. */}
                    <DropdownMenuContent align="end" onCloseAutoFocus={(event) => event.preventDefault()}>
                      <DropdownMenuItem onSelect={() => onOpen({ kind: 'edit', flag, rules: flag.server ? (row.rules ?? []) : null })}>
                        <Pencil aria-hidden="true" />
                        {t('common.edit')}
                      </DropdownMenuItem>
                      {!flag.server && (
                        <DropdownMenuItem destructive onSelect={() => onOpen({ kind: 'delete', flag })}>
                          <Trash2 aria-hidden="true" />
                          {t('flags.delete')}
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              )}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function KeyCell({ flagKey, note, server }: { flagKey: string; note: string | null; server: boolean }) {
  const { t } = useI18n();
  return (
    <div className="grid min-w-0 gap-1">
      <span className="flex flex-wrap items-center gap-2">
        <code dir="ltr" className="font-mono text-[0.8125rem] font-semibold [overflow-wrap:anywhere] text-foreground">
          {/* A long key wraps after its dots and underscores first. */}
          {flagKey.split(/(?<=[._])/).map((part, index) => (
            <Fragment key={index}>
              {index > 0 && <wbr />}
              {part}
            </Fragment>
          ))}
        </code>
        {server && (
          <Badge variant="info">
            <Server aria-hidden="true" />
            {t('flags.server')}
          </Badge>
        )}
      </span>
      {note && <span className="text-[0.8125rem] break-words text-muted-foreground">{note}</span>}
    </div>
  );
}

function RuleChips({ chips }: { chips: readonly string[] }) {
  const { t } = useI18n();
  if (chips.length === 0) return <Badge variant="secondary">{t('flags.rule.everyone')}</Badge>;
  return (
    <>
      {chips.map((chip) => (
        <Badge key={chip} variant="secondary">
          {chip}
        </Badge>
      ))}
    </>
  );
}
