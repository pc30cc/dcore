import { AUDIT_EXPORTS_PER_HOUR, isAdminConfigKey, type AuditAction, type AuditEntry, type AuditTarget } from '@app/shared';
import { ChevronDown, Download, ScrollText, SearchX } from 'lucide-react';
import { Fragment, useId, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { DetailJson } from '@/components/DetailJson';
import { DayField } from '@/components/form/DayField';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import type { MessageKey } from '@/i18n/messages';
import { isolate, type Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { roleName } from '@/lib/admins';
import { auditActionGroups, auditActionLabel, auditFiltered, auditTargetLabel, auditFiltersOf, auditParamsOf, auditQueryOf, auditRequestOf, auditTargetChoices, auditTargetValid, emptyAuditFilters, exportName, type AuditFilterState } from '@/lib/audit';
import { auditedTextName, contentAuditLink } from '@/lib/content';
import { apiDownload, saveBlob } from '@/lib/download';
import { asciiDigits, factSeparator, formatDate, formatDateTime, formatTime, joinFacts } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { useAudit, useAuditAdmins, useRoles } from '@/lib/queries';
import { can, isOwner, sessionState } from '@/lib/session';
import { systemAuditSubject } from '@/lib/system';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { Shown } from './jobs/parts';

/**
 * `/system/audit`: the audit log, newest first, filtered by admin, target,
 * action and days (the filters in the address; nothing personal: a person
 * is a public id), and its export as a CSV file (itself audited).
 */
export function AuditPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const filters = auditFiltersOf(params);
  const query = auditQueryOf(filters);
  const audit = useAudit(query);
  const items = audit.data?.pages.flatMap((page) => page.items) ?? [];
  const [exporting, setExporting] = useState(false);

  async function exportCsv() {
    if (exporting) return;
    setExporting(true);
    try {
      const blob = await apiDownload('/v1/admin/audit/export', auditRequestOf(filters));
      saveBlob(blob, exportName(filters));
    } catch (failure) {
      const problem = asApiError(failure);
      showToast(
        (t, lang) =>
          problem.code === 'rate_limited'
            ? t('audit.export.limit', { count: AUDIT_EXPORTS_PER_HOUR, minutes: Math.max(1, Math.ceil((problem.retryAfterSeconds ?? 60) / 60)) })
            : problemText(problem, t, lang),
        'error',
        6_000,
      );
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        icon={ScrollText}
        title={t('audit.title')}
        actions={
          <Button variant="outline" onClick={() => void exportCsv()} disabled={exporting} title={t('audit.export.hint')}>
            <Download aria-hidden="true" />
            {exporting ? t('audit.export.busy') : t('audit.export')}
          </Button>
        }
      />
      <Card className="gap-0 overflow-hidden py-0">
        <FilterBar key={params.toString()} initial={filters} onApply={(next) => setParams(auditParamsOf(next), { replace: true })} />
        {audit.isPending ? (
          <TableSkeleton />
        ) : audit.isError && items.length === 0 ? (
          <div className="p-5">
            <LoadError error={audit.error} onRetry={() => void audit.refetch()} />
          </div>
        ) : items.length === 0 ? (
          auditFiltered(filters) ? <EmptyState icon={SearchX} title={t('audit.noMatch')} /> : <EmptyState icon={ScrollText} title={t('audit.empty')} />
        ) : (
          <AuditTable rows={items} />
        )}
        {audit.hasNextPage && (
          <div className="flex justify-center border-t px-5 py-3">
            <Button variant="outline" size="sm" onClick={() => void audit.fetchNextPage()} disabled={audit.isFetchingNextPage}>
              <ChevronDown aria-hidden="true" />
              {t('common.loadMore')}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}

function FilterBar({ initial, onApply }: { initial: AuditFilterState; onApply: (filters: AuditFilterState) => void }) {
  const { t } = useI18n();
  const id = useId();
  const admins = useAuditAdmins();
  const [draft, setDraft] = useState<AuditFilterState>(initial);
  const [targetError, setTargetError] = useState<MessageKey | undefined>();
  const [rangeError, setRangeError] = useState(false);
  const set = (patch: Partial<AuditFilterState>) => {
    setDraft((current) => ({ ...current, ...patch }));
    if (patch.from !== undefined || patch.to !== undefined) setRangeError(false);
  };
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Digits typed on a Persian keyboard count.
    const raw = draft.targetType ? asciiDigits(draft.target.trim()) : '';
    const target = draft.targetType === 'user' ? raw.toLowerCase() : raw;
    // A target that cannot name a row stays in the field: never in the address or a request.
    if (target && !auditTargetValid(draft.targetType, target)) {
      setTargetError(draft.targetType === 'user' ? 'audit.error.user' : 'audit.error.target');
      return;
    }
    // An end before the start would be refused by the API: said here, at the field.
    if (draft.from && draft.to && draft.to < draft.from) {
      setRangeError(true);
      return;
    }
    // A day field holding text that is not a day (or a day out of range) keeps the filter as it was: never a wider list.
    if (!event.currentTarget.checkValidity()) {
      event.currentTarget.reportValidity();
      return;
    }
    onApply({ ...draft, target });
  }

  return (
    <form className="grid items-start gap-x-3 gap-y-3.5 border-b bg-muted/30 px-4 py-4 sm:grid-cols-2 sm:px-5 lg:grid-cols-[repeat(3,minmax(0,1fr))_auto]" onSubmit={apply} aria-label={t('audit.filters')}>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-admin`} className="text-xs font-medium text-muted-foreground">
          {t('audit.col.admin')}
        </Label>
        <NativeSelect id={`${id}-admin`} value={draft.admin} onChange={(event) => set({ admin: event.target.value })}>
          <option value="">{t('audit.allAdmins')}</option>
          {admins.data?.items.map((a) => (
            <option key={a.id} value={a.id}>
              {a.disabled ? t('audit.adminDisabled', { name: isolate(a.displayName) }) : a.displayName}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-action`} className="text-xs font-medium text-muted-foreground">
          {t('audit.col.action')}
        </Label>
        <NativeSelect id={`${id}-action`} value={draft.action} onChange={(event) => set({ action: event.target.value as AuditAction | '' })}>
          <option value="">{t('audit.allActions')}</option>
          {auditActionGroups.map((group) => (
            <optgroup key={group.area} label={t(group.label)}>
              {group.actions.map((action) => (
                <option key={action} value={action}>
                  {auditActionLabel(action, t)}
                </option>
              ))}
            </optgroup>
          ))}
        </NativeSelect>
      </div>
      <div className="grid grid-cols-2 items-start gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-type`} className="text-xs font-medium text-muted-foreground">
            {t('audit.targetType')}
          </Label>
          <NativeSelect
            id={`${id}-type`}
            value={draft.targetType}
            onChange={(event) => {
              set({ targetType: event.target.value as AuditTarget | '', target: event.target.value ? draft.target : '' });
              setTargetError(undefined);
            }}
          >
            <option value="">{t('audit.anyTarget')}</option>
            {auditTargetChoices.map((type) => (
              <option key={type} value={type}>
                {t(`auditTarget.${type}` as MessageKey)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-target`} className="text-xs font-medium text-muted-foreground">
            {t('audit.target')}
          </Label>
          <Input
            id={`${id}-target`}
            dir="ltr"
            className="font-mono text-start"
            value={draft.target}
            disabled={!draft.targetType}
            maxLength={20}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(targetError)}
            aria-describedby={targetError ? `${id}-target-error` : undefined}
            onChange={(event) => {
              set({ target: event.target.value });
              setTargetError(undefined);
            }}
          />
          {targetError && (
            <p id={`${id}-target-error`} className="text-xs text-destructive">
              {t(targetError)}
            </p>
          )}
        </div>
      </div>
      <div className="grid grid-cols-2 items-start gap-2 sm:col-span-2 lg:col-span-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-from`} className="text-xs font-medium text-muted-foreground">
            {t('audit.from')}
          </Label>
          <DayField id={`${id}-from`} value={draft.from} max={draft.to || undefined} onChange={(from) => set({ from })} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-to`} className="text-xs font-medium text-muted-foreground">
            {t('audit.to')}
          </Label>
          <DayField
            id={`${id}-to`}
            value={draft.to}
            min={draft.from || undefined}
            aria-invalid={rangeError}
            aria-describedby={rangeError ? `${id}-range-error` : undefined}
            onChange={(to) => set({ to })}
          />
          {rangeError && (
            <p id={`${id}-range-error`} className="text-xs text-destructive">
              {t('audit.error.range')}
            </p>
          )}
        </div>
      </div>
      <div className="flex items-end gap-2 self-end sm:col-span-2 lg:col-span-2 lg:justify-end">
        <Button type="button" variant="ghost" onClick={() => onApply(emptyAuditFilters)}>
          {t('audit.clear')}
        </Button>
        <Button type="submit">{t('audit.apply')}</Button>
      </div>
    </form>
  );
}

/**
 * Where a row's target opens, by its kind: the row's own page or its list.
 * A kind not listed here (or one whose function answers null) shows its id
 * without a link; a person's row always opens their user page.
 */
const targetLinks: Partial<Record<AuditTarget, (entry: AuditEntry) => string | null>> = {
  report: (entry) => (entry.targetRef ? `/moderation/reports/${entry.targetRef}` : null),
  legal_hold: () => '/moderation/holds',

  // dashboard

  // content
  profile_field: contentAuditLink,
  prompt: contentAuditLink,
  i18n_string: contentAuditLink,
  // A deleted draft has no page, and a reorder names no article: those rows open the list.
  help_article: (entry) =>
    can(sessionState().me, 'content.read') ? (entry.targetRef && entry.action !== 'help.delete' ? `/content/help/${entry.targetRef}` : '/content/help') : null,

  picture: () => (can(sessionState().me, 'content.read') ? '/content/pictures' : null),

  // revenue
  purchase: (entry) => (entry.targetRef && can(sessionState().me, 'billing.read') ? `/revenue/purchases/${entry.targetRef}` : null),

  // growth
  campaign: (entry) => (entry.targetRef && can(sessionState().me, 'campaigns.read') ? `/growth/campaigns/${entry.targetRef}` : null),
  // A deleted draft has no page: its rows open the list.
  announcement: (entry) =>
    can(sessionState().me, 'campaigns.read') ? (entry.targetRef && entry.action !== 'announcement.delete' ? `/growth/announcements/${entry.targetRef}` : '/growth/announcements') : null,
  feature_flag: () => (can(sessionState().me, 'config.read') ? '/growth/flags' : null),

  // app
  config: (entry) => configLink(configKeyOf(entry)),
  storage: () => (isOwner(sessionState().me) ? '/app/providers/storage' : null),

  // support
  ticket: (entry) => (entry.targetRef && can(sessionState().me, 'support.read') ? `/support/${entry.targetRef}` : null),
  support_reply: () => (can(sessionState().me, 'support.read') ? '/support/settings' : null),
  support_tag: () => (can(sessionState().me, 'support.read') ? '/support/settings' : null),

  // system
  app_fault: (entry) => (entry.targetRef && can(sessionState().me, 'system.read') ? `/system/crashes/${entry.targetRef}` : null),
};

/**
 * How a row names its target when its id says nothing to a reader (a hash,
 * or no id at all), by its kind; a kind not listed here (or one whose
 * function answers null) shows its id. Each area adds its kinds under its
 * own anchor.
 */
const targetNames: Partial<Record<AuditTarget, (entry: AuditEntry, t: Translate) => string | null>> = {
  // dashboard

  // content
  i18n_string: auditedTextName,

  // revenue

  // growth
  // A flag by its key (the id is only the row's number); a campaign by its id (its name changes).
  feature_flag: (entry) => (typeof entry.detail?.['key'] === 'string' ? entry.detail['key'] : null),

  // app
  // A store by the name the owner gave it (its id is a pool number); the deployment's own store, member 0, by its words.
  storage: (entry, t) => (entry.targetRef === '0' ? t('storage.name.deployment') : typeof entry.detail?.['name'] === 'string' ? entry.detail['name'] : null),

  // support

  // system
};

/** A settings row names its setting in `detail.key`. */
function configKeyOf(entry: AuditEntry): string | null {
  const key = entry.detail?.['key'];
  return entry.targetType === 'config' && typeof key === 'string' ? key : null;
}

/** The page a setting is edited on, for the reader who may open it. */
function configLink(key: string | null): string | null {
  if (!key) return null;
  const me = sessionState().me;
  if (key.startsWith('providers.') || key === 'auth.sms_routing') return can(me, 'config.providers') ? '/app/providers' : null;
  if (key.startsWith('origins')) return isOwner(me) ? '/hosts' : null;
  // Saved on the support area's own page (not an /app/config key), for its readers.
  if (key === 'support.settings') return can(me, 'support.read') ? '/support/settings' : null;
  // Saved on the growth area's own pages.
  if (key === 'campaigns.settings') return can(me, 'campaigns.read') ? '/growth/campaigns' : null;
  if (key === 'referral.settings') return can(me, 'campaigns.read') ? '/growth/referrals' : null;
  if (key === 'social.settings') return can(me, 'campaigns.read') ? '/growth/social' : null;
  if (key.startsWith('deck.')) return can(me, 'config.read') ? '/growth/deck' : null;
  if (!can(me, 'config.read')) return null;
  if (key === 'brand') return '/app/brand';
  if (key === 'ui.templates') return '/app/appearance';
  return isAdminConfigKey(key) ? '/app/config' : null;
}

// system

/** A role change (target config) names its role in `detail.role`. */
function roleKeyOf(entry: AuditEntry): string | null {
  const role = entry.detail?.['role'];
  return entry.action === 'role.update' && typeof role === 'string' ? role : null;
}

/** The roles page, for the reader who may open it. */
function roleLink(): string | null {
  return can(sessionState().me, 'admins.read') ? '/system/roles' : null;
}

/**
 * A role's name in the panel's language: a seeded role's words, a custom
 * role's stored name (read with the roles list, for a reader of admins; the
 * list is in memory on the server and cached here), else its key.
 */
function useRoleName(role: string): string {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const roles = useRoles(can(me, 'admins.read'));
  return roleName(roles.data?.items.find((r) => r.key === role), role, locale, t);
}

/**
 * A role change by the role's name (its key on hover), opening the roles
 * page for the reader who may: the row's target kind is `config`, which says
 * nothing of what changed.
 */
function RoleSubject({ role }: { role: string }) {
  const { t } = useI18n();
  const name = useRoleName(role);
  const href = roleLink();
  return (
    <span className="grid min-w-0">
      <span className="text-sm">{t('audit.subject.role')}</span>
      {href ? (
        <Link to={href} title={role} className="w-fit text-xs break-words text-primary hover:underline">
          {name}
        </Link>
      ) : (
        <span title={role} className="w-fit text-xs break-words text-muted-foreground">
          {name}
        </span>
      )}
    </span>
  );
}

function TargetCell({ entry }: { entry: AuditEntry }) {
  const { t, locale } = useI18n();
  const admins = useAuditAdmins(entry.targetType === 'admin');
  const type = auditTargetLabel(entry.targetType, t);
  const role = roleKeyOf(entry);
  if (role) return <RoleSubject role={role} />;
  // A jobs page action (target `none`) by what it acted on: a task, a queue's job and count, a stream and count.
  const subject = systemAuditSubject(entry, t);
  if (subject) {
    const separator = factSeparator(locale);
    return (
      <span className="grid min-w-0">
        <span className="text-sm">{subject.kind}</span>
        <span className="text-xs break-words text-muted-foreground">
          {subject.parts.map((part, i) => (
            <Fragment key={i}>
              {i > 0 && separator}
              <Shown value={part} />
            </Fragment>
          ))}
        </span>
      </span>
    );
  }
  if (entry.targetType === 'none') return <span className="text-muted-foreground">{t('common.none')}</span>;
  // An admin is named (the filter's list is loaded already); the id stays on hover.
  const adminName = entry.targetType === 'admin' ? admins.data?.items.find((a) => a.id === entry.targetRef)?.displayName : undefined;
  if (adminName) {
    return (
      <span className="grid min-w-0">
        <span className="text-sm">{type}</span>
        <span dir="auto" className="truncate text-xs text-muted-foreground" title={[adminName, entry.targetRef].filter(Boolean).join(factSeparator(locale))}>
          {adminName}
        </span>
      </span>
    );
  }
  const named = entry.user ? null : (targetNames[entry.targetType]?.(entry, t) ?? null);
  const id = entry.user ?? named ?? entry.targetRef ?? configKeyOf(entry);
  const href = entry.user ? `/users/${entry.user}` : (targetLinks[entry.targetType]?.(entry) ?? null);
  // A store's name is words (the page's direction, the text face); an id or a key is code (left to right, mono).
  const name = named !== null && entry.targetType === 'storage';
  const face = name ? 'text-xs break-words' : 'font-mono text-xs break-all';
  return (
    <span className="grid min-w-0">
      <span className="text-sm">{type}</span>
      {id &&
        (href ? (
          <Link to={href} dir={name ? 'auto' : 'ltr'} className={cn('w-fit text-primary hover:underline', face)}>
            {id}
          </Link>
        ) : (
          <span dir={name ? 'auto' : 'ltr'} className={cn('w-fit text-muted-foreground', face)}>
            {id}
          </span>
        ))}
    </span>
  );
}

/** Below md, where the target column is hidden: what a role or jobs page row acted on, under its action. */
function SubjectLine({ entry }: { entry: AuditEntry }) {
  const role = roleKeyOf(entry);
  if (role) return <RoleLine role={role} />;
  return <SystemLine entry={entry} />;
}

function RoleLine({ role }: { role: string }) {
  return <span className="text-xs break-words md:hidden">{useRoleName(role)}</span>;
}

function SystemLine({ entry }: { entry: AuditEntry }) {
  const { t, locale } = useI18n();
  const subject = systemAuditSubject(entry, t);
  if (!subject) return null;
  // The action names the kind (a task, a queue); the parts say which (a code isolated, so it keeps its own order in Persian).
  return <span className="text-xs break-words md:hidden">{joinFacts(subject.parts.map((part) => (part.mono ? `\u2068${part.name}\u2069` : part.name)), locale)}</span>;
}

function AuditTable({ rows }: { rows: readonly AuditEntry[] }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Table className="[&_td]:align-top">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('audit.col.time')}</TableHead>
          <TableHead className="hidden sm:table-cell">{t('audit.col.admin')}</TableHead>
          <TableHead>{t('audit.col.action')}</TableHead>
          <TableHead className="hidden md:table-cell">{t('audit.col.target')}</TableHead>
          <TableHead className="hidden lg:table-cell">{t('audit.col.ip')}</TableHead>
          <TableHead className="w-12">
            <span className="sr-only">{t('audit.col.detail')}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((entry) => {
          const expanded = open === entry.id;
          const hasDetail = entry.detail !== null && Object.keys(entry.detail).length > 0;
          return (
            <Fragment key={entry.id}>
              <TableRow className={cn(expanded && 'border-b-0 bg-muted/50 hover:bg-muted/50')}>
                <TableCell className="text-sm whitespace-nowrap text-secondary-foreground">
                  <span className="hidden sm:inline">{formatDateTime(entry.at, locale)}</span>
                  <span className="grid gap-0.5 sm:hidden">
                    <span>{formatDate(entry.at, locale)}</span>
                    <span className="text-xs text-muted-foreground">{formatTime(entry.at, locale)}</span>
                  </span>
                </TableCell>
                <TableCell className="hidden max-w-48 truncate text-sm font-medium sm:table-cell lg:max-w-72" title={entry.admin?.displayName}>
                  {entry.admin?.displayName ?? <span className="font-normal text-muted-foreground">{t('audit.system')}</span>}
                </TableCell>
                <TableCell>
                  <span className="grid gap-0.5">
                    <span className="text-sm font-semibold">{auditActionLabel(entry.action, t)}</span>
                    <SubjectLine entry={entry} />
                    <span dir="ltr" className="w-fit max-w-full font-mono text-xs break-all text-muted-foreground">
                      {entry.action}
                    </span>
                  </span>
                </TableCell>
                <TableCell className="hidden max-w-56 md:table-cell">
                  <TargetCell entry={entry} />
                </TableCell>
                <TableCell className="hidden lg:table-cell">
                  {entry.ip ? (
                    <span dir="ltr" className="font-mono text-xs text-muted-foreground">
                      {entry.ip}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">{t('common.none')}</span>
                  )}
                </TableCell>
                <TableCell className="text-end">
                  <Button
                    variant="outline"
                    size="icon"
                    className="-my-1 size-8 rounded-full"
                    aria-expanded={expanded}
                    aria-label={expanded ? t('audit.hideDetail') : t('audit.showDetail')}
                    onClick={() => setOpen(expanded ? null : entry.id)}
                  >
                    <ChevronDown className={cn('transition-transform', expanded && 'rotate-180')} aria-hidden="true" />
                  </Button>
                </TableCell>
              </TableRow>
              {expanded && (
                <TableRow className="bg-muted/50 hover:bg-muted/50">
                  <TableCell colSpan={6} className="pt-0 pb-4">
                    <div className="grid gap-3 rounded-xl border bg-card p-3.5 shadow-card">
                      <dl className="grid gap-x-6 gap-y-1 text-sm sm:hidden">
                        <div className="flex gap-2">
                          <dt className="text-muted-foreground">{t('audit.col.admin')}</dt>
                          <dd className="font-medium">{entry.admin?.displayName ?? t('audit.system')}</dd>
                        </div>
                      </dl>
                      <div className="md:hidden">
                        <TargetCell entry={entry} />
                      </div>
                      {hasDetail ? (
                        <div className="grid gap-1.5">
                          <p className="text-xs font-medium text-muted-foreground">{t('audit.detailRaw')}</p>
                          <DetailJson value={entry.detail} />
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">{t('audit.noDetail')}</p>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              )}
            </Fragment>
          );
        })}
      </TableBody>
    </Table>
  );
}
