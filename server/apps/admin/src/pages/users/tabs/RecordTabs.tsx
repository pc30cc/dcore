import type { AdminReportSummary, AdminUserConsent, AdminUserDetail, AdminUserDevice, AdminUserPurchases, AdminUserSession, AdminUserWallet, AuditEntry } from '@app/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { CalendarClock, ChevronDown, ChevronUp, Flag, Gift, History, KeyRound, Receipt, ScrollText, Smartphone, Sparkles, Star, Wallet, Zap, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CopyId } from '@/components/CopyId';
import { DetailJson } from '@/components/DetailJson';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { IconChip } from '@/components/ui/icon-chip';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { UserRef } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { auditActionLabel } from '@/lib/audit';
import { apiRequest } from '@/lib/api';
import { formatDate, formatDateTime, formatNumber, formatPlain, joinFacts, languageName } from '@/lib/format';
import { mayCorrect, mayGift, useGrants } from '@/lib/grants';
import { queryKeys, useUserPages, useUserTab } from '@/lib/queries';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { GrantDialog } from '@/pages/revenue/GrantDialog';
import { GrantTable } from '@/pages/revenue/GrantTable';
import { PlanName, PurchaseStateDot, StatePill, type StateTone } from '@/pages/revenue/parts';
import { WalletAdjustDialog } from '@/pages/revenue/WalletAdjustDialog';
import { SectionCard } from '../SectionCard';

const reportTone: Readonly<Record<AdminReportSummary['status'], 'green' | 'amber' | 'blue' | 'gray'>> = {
  open: 'amber',
  in_review: 'blue',
  actioned: 'green',
  dismissed: 'gray',
  duplicate: 'gray',
};

/** A subscription's state as its pill: renewing green, running out or in its grace period amber, granted by an admin blue. */
const subscriptionTone: Readonly<Record<AdminUserPurchases['subscriptions'][number]['status'], StateTone>> = {
  renewing: 'green',
  until_expiry: 'amber',
  grace: 'amber',
  granted: 'blue',
};

/**
 * The read-only tabs of a person's page; each reads once, when it is first
 * opened. Every table sits in the same bordered panel, full width, under its
 * title when it has one.
 */

/** Nothing in a list: a quiet line with its icon, inside the list's card. */
export function Empty({ text, icon }: { text: string; icon?: LucideIcon }) {
  return <EmptyState compact icon={icon} title={text} />;
}

/** The next page of a list, under it. */
export function More({ show, busy, onMore }: { show: boolean; busy: boolean; onMore: () => void }) {
  const { t } = useI18n();
  if (!show) return null;
  return (
    <div className="flex justify-center border-t px-4 py-3">
      <Button variant="outline" size="sm" onClick={onMore} disabled={busy}>
        <ChevronDown aria-hidden="true" />
        {t('common.loadMore')}
      </Button>
    </div>
  );
}

/** A list's card: edge-to-edge content under an optional subtle header (icon, title, actions). */
export function Panel({ title, icon, actions, children, className }: { title?: string; icon?: LucideIcon; actions?: ReactNode; children: ReactNode; className?: string }) {
  if (title) {
    return (
      <SectionCard title={title} icon={icon} actions={actions} flush className={className}>
        {children}
      </SectionCard>
    );
  }
  return <section className={cn('min-w-0 overflow-hidden rounded-xl border bg-card text-card-foreground shadow-card', className)}>{children}</section>;
}

const when = (iso: string | null, locale: Parameters<typeof formatDate>[1], none: string) => (iso ? formatDateTime(iso, locale) : none);

// ─── Reports ────────────────────────────────────────────────────────────

export function ReportsTab({ user }: { user: AdminUserDetail }) {
  const { t, dir } = useI18n();
  const [side, setSide] = useState<'received' | 'filed'>('received');
  return (
    <Tabs value={side} onValueChange={(value) => setSide(value as 'received' | 'filed')} dir={dir} className="gap-3">
      <TabsList aria-label={t('user.tab.reports')} className="h-9">
        <TabsTrigger value="received">{t('reports.side.received')}</TabsTrigger>
        <TabsTrigger value="filed">{t('reports.side.filed')}</TabsTrigger>
      </TabsList>
      <TabsContent value="received">{side === 'received' && <ReportList user={user} side="received" />}</TabsContent>
      <TabsContent value="filed">{side === 'filed' && <ReportList user={user} side="filed" />}</TabsContent>
    </Tabs>
  );
}

function ReportList({ user, side }: { user: AdminUserDetail; side: 'received' | 'filed' }) {
  const { t, locale } = useI18n();
  const pages = useUserPages<AdminReportSummary>(user.id, 'reports', `/v1/admin/users/${user.id}/reports?side=${side}`, side);
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Panel>
      {pages.isPending ? (
        <TableSkeleton rows={3} />
      ) : pages.isError ? (
        <div className="p-4">
          <LoadError error={pages.error} onRetry={() => void pages.refetch()} />
        </div>
      ) : items.length === 0 ? (
        <Empty icon={Flag} text={t('reports.empty')} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>{t('reports.col.reason')}</TableHead>
              <TableHead>{side === 'received' ? t('reports.col.reporter') : t('reports.col.reported')}</TableHead>
              <TableHead className="hidden sm:table-cell">{t('reports.col.context')}</TableHead>
              <TableHead className="hidden sm:table-cell">{t('reports.col.status')}</TableHead>
              <TableHead className="hidden md:table-cell">{t('reports.col.priority')}</TableHead>
              <TableHead className="hidden sm:table-cell">{t('reports.col.filed')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((report) => {
              const other = side === 'received' ? report.reporter : report.reported;
              return (
                <TableRow key={report.id}>
                  <TableCell>
                    <span className="grid justify-items-start gap-1">
                      <Badge variant={report.reason === 'child_safety' ? 'destructive' : 'secondary'} className="whitespace-normal sm:whitespace-nowrap">
                        {t(`reportReason.${report.reason}` as MessageKey)}
                      </Badge>
                      {/* On a phone the status sits under the reason (its column is hidden). */}
                      <StatePill tone={reportTone[report.status]} className="sm:hidden">
                        {t(`reportStatus.${report.status}` as MessageKey)}
                      </StatePill>
                    </span>
                  </TableCell>
                  <TableCell className="max-w-56">{other ? <UserRef user={other} /> : <span className="text-sm text-muted-foreground">{t('common.automatic')}</span>}</TableCell>
                  <TableCell className="hidden text-sm sm:table-cell">{t(`reportContext.${report.context}` as MessageKey)}</TableCell>
                  <TableCell className="hidden text-sm whitespace-nowrap sm:table-cell">
                    <StatePill tone={reportTone[report.status]}>{t(`reportStatus.${report.status}` as MessageKey)}</StatePill>
                  </TableCell>
                  <TableCell className="hidden text-sm tabular-nums md:table-cell">{formatNumber(report.priority, locale)}</TableCell>
                  <TableCell className="hidden text-sm whitespace-nowrap text-muted-foreground sm:table-cell">{formatDate(report.filedAt, locale)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <More show={pages.hasNextPage} busy={pages.isFetchingNextPage} onMore={() => void pages.fetchNextPage()} />
    </Panel>
  );
}

// ─── Purchases ──────────────────────────────────────────────────────────

const sourceKey = (store: string | null): MessageKey => (store === null ? 'store.admin' : (`store.${store}` as MessageKey));

export function PurchasesTab({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const billing = can(me, 'billing.read');
  const tab = useUserTab<AdminUserPurchases>(user.id, 'purchases', `/v1/admin/users/${user.id}/purchases`);
  if (tab.isPending) return <TableSkeleton rows={3} />;
  if (tab.isError) return <LoadError error={tab.error} onRetry={() => void tab.refetch()} />;
  const { subscriptions, items } = tab.data;
  return (
    <div className="grid gap-6">
      <Panel title={t('purchases.subscriptions')} icon={CalendarClock}>
        {subscriptions.length === 0 ? (
          <Empty icon={CalendarClock} text={t('purchases.noSubscription')} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t('purchases.col.plan')}</TableHead>
                <TableHead>{t('purchases.col.store')}</TableHead>
                <TableHead>{t('purchases.col.status')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('purchases.col.started')}</TableHead>
                <TableHead>{t('purchases.col.expires')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {subscriptions.map((s) => (
                <TableRow key={`${s.store ?? 'admin'}-${s.plan}`}>
                  <TableCell>
                    <PlanName planKey={s.plan} />
                  </TableCell>
                  <TableCell className="text-sm">{t(sourceKey(s.store))}</TableCell>
                  <TableCell>
                    <StatePill tone={subscriptionTone[s.status]}>{t(`subscriptionStatus.${s.status}` as MessageKey)}</StatePill>
                  </TableCell>
                  <TableCell className="hidden text-sm whitespace-nowrap text-muted-foreground sm:table-cell">{formatDate(s.startedAt, locale)}</TableCell>
                  <TableCell className="text-sm text-muted-foreground sm:whitespace-nowrap">{formatDate(s.expiresAt, locale)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
      <Panel title={t('purchases.items')} icon={Receipt}>
        {items.length === 0 ? (
          <Empty icon={Receipt} text={t('purchases.empty')} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t('purchases.col.product')}</TableHead>
                <TableHead>{t('purchases.col.state')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('purchases.col.store')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('purchases.col.order')}</TableHead>
                <TableHead>{t('purchases.col.purchased')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((p) => (
                <TableRow key={p.id}>
                  <TableCell>
                    <span className="grid justify-items-start gap-0.5">
                      {billing ? (
                        <Link to={`/revenue/purchases/${p.id}`} dir="ltr" className="rounded-sm font-mono text-xs font-medium text-primary hover:underline">
                          {p.productId}
                          {p.quantity > 1 && <span> {t('purchases.quantity', { count: p.quantity })}</span>}
                        </Link>
                      ) : (
                        <span dir="ltr" className="font-mono text-xs">
                          {p.productId}
                          {p.quantity > 1 && <span> {t('purchases.quantity', { count: p.quantity })}</span>}
                        </span>
                      )}
                      <span className="flex gap-1">
                        <Badge variant="outline">{t(`productKind.${p.kind}` as MessageKey)}</Badge>
                        {p.isTest && <Badge variant="secondary">{t('purchases.test')}</Badge>}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell>
                    <PurchaseStateDot state={p.state} />
                  </TableCell>
                  <TableCell className="hidden text-sm sm:table-cell">{t(sourceKey(p.store))}</TableCell>
                  <TableCell className="hidden md:table-cell">
                    <span dir="ltr" className="font-mono text-xs text-muted-foreground">
                      {p.orderId ?? t('common.none')}
                    </span>
                  </TableCell>
                  <TableCell className="text-sm whitespace-nowrap text-muted-foreground">{formatDate(p.purchasedAt, locale)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Panel>
      {billing && <GivenPlanDays user={user} />}
    </div>
  );
}

/** The plan days admins gave this person, newest first; "Give plan days" and "End now" by permission. */
function GivenPlanDays({ user }: { user: AdminUserDetail }) {
  const { t } = useI18n();
  const { me } = useSession();
  const grants = useGrants('all', user.id);
  const [giving, setGiving] = useState(false);
  const rows = grants.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Panel
      title={t('user.purchases.grants')}
      icon={Gift}
      actions={
        mayGift(me) &&
        user.status !== 'purged' && (
          <Button variant="outline" size="sm" onClick={() => setGiving(true)}>
            <Gift aria-hidden="true" />
            {t('grants.new')}
          </Button>
        )
      }
    >
      {grants.isPending ? (
        <TableSkeleton rows={2} />
      ) : grants.isError ? (
        <div className="p-4">
          <LoadError error={grants.error} onRetry={() => void grants.refetch()} />
        </div>
      ) : rows.length === 0 ? (
        <Empty icon={Gift} text={t('grants.empty')} />
      ) : (
        <GrantTable rows={rows} showPerson={false} canEnd={mayCorrect(me)} />
      )}
      <More show={grants.hasNextPage} busy={grants.isFetchingNextPage} onMore={() => void grants.fetchNextPage()} />
      {giving && <GrantDialog person={user} onClose={() => setGiving(false)} />}
    </Panel>
  );
}

// ─── Wallet ─────────────────────────────────────────────────────────────

export function WalletTab({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [adjusting, setAdjusting] = useState(false);
  const pages = useInfiniteQuery({
    queryKey: queryKeys.userTab(user.id, 'wallet'),
    initialPageParam: null as string | null,
    getNextPageParam: (last: AdminUserWallet) => last.ledger.nextCursor,
    queryFn: ({ pageParam, signal }) => apiRequest<AdminUserWallet>(`/v1/admin/users/${user.id}/wallet?limit=20${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`, { signal }),
  });
  if (pages.isPending) return <TableSkeleton rows={3} />;
  if (pages.isError) return <LoadError error={pages.error} onRetry={() => void pages.refetch()} />;
  const balances = pages.data.pages[0]?.balances ?? [];
  const ledger = pages.data.pages.flatMap((page) => page.ledger.items);
  return (
    <div className="grid gap-6">
      <SectionCard
        icon={Wallet}
        title={t('wallet.balances')}
        actions={
          mayGift(me) &&
          user.status !== 'purged' && (
            <Button variant="outline" size="sm" onClick={() => setAdjusting(true)}>
              <Wallet aria-hidden="true" />
              {t('walletAdjust.new')}
            </Button>
          )
        }
      >
        {balances.length === 0 ? (
          <EmptyState compact icon={Wallet} title={t('wallet.noBalance')} className="py-2" />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {balances.map((b) => (
              <li key={`${b.item}-${b.store ?? 'admin'}`} className="flex items-center gap-3 rounded-xl border bg-card px-4 py-3.5">
                <IconChip icon={ITEM_ICON[b.item] ?? Sparkles} tone={b.item === 'superlike' ? 'pink' : 'violet'} />
                <span className="grid min-w-0 gap-0.5">
                  <span className="truncate text-xs text-muted-foreground">
                    {joinFacts([t(`walletItem.${b.item}` as MessageKey), t(sourceKey(b.store))], locale)}
                  </span>
                  <span className="text-xl leading-7 font-semibold tabular-nums">{formatNumber(b.balance, locale)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
      <Panel title={t('wallet.ledger')} icon={History}>
        {ledger.length === 0 ? (
          <Empty icon={History} text={t('wallet.empty')} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t('wallet.col.when')}</TableHead>
                <TableHead>{t('wallet.col.item')}</TableHead>
                <TableHead>{t('wallet.col.change')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('wallet.col.after')}</TableHead>
                <TableHead>{t('wallet.col.reason')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {ledger.map((l) => (
                <TableRow key={l.id}>
                  <TableCell className="text-sm text-muted-foreground sm:whitespace-nowrap">{formatDateTime(l.at, locale)}</TableCell>
                  <TableCell className="text-sm">{t(`walletItem.${l.item}` as MessageKey)}</TableCell>
                  <TableCell className={cn('text-sm font-medium tabular-nums', l.delta > 0 && 'text-success')}>
                    <span dir="ltr">{l.delta > 0 ? `+${formatNumber(l.delta, locale)}` : formatNumber(l.delta, locale)}</span>
                  </TableCell>
                  <TableCell className="hidden text-sm tabular-nums sm:table-cell">{formatNumber(l.balanceAfter, locale)}</TableCell>
                  <TableCell className="text-sm">
                    <span className="flex flex-wrap gap-x-2">
                      <span>{t(`ledgerReason.${l.reason}` as MessageKey)}</span>
                      {l.admin && <bdi className="text-muted-foreground">{l.admin.displayName}</bdi>}
                    </span>
                    {l.note && (
                      <p dir="auto" className="mt-0.5 line-clamp-2 max-w-56 text-xs break-words text-muted-foreground" title={l.note}>
                        {l.note}
                      </p>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <More show={pages.hasNextPage} busy={pages.isFetchingNextPage} onMore={() => void pages.fetchNextPage()} />
      </Panel>
      {adjusting && <WalletAdjustDialog person={user} onClose={() => setAdjusting(false)} />}
    </div>
  );
}

// ─── Devices ────────────────────────────────────────────────────────────

export function DevicesTab({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const tab = useUserTab<{ items: AdminUserDevice[] }>(user.id, 'devices', `/v1/admin/users/${user.id}/devices`);
  if (tab.isPending) return <TableSkeleton rows={3} />;
  if (tab.isError) return <LoadError error={tab.error} onRetry={() => void tab.refetch()} />;
  if (tab.data.items.length === 0) return <Panel><Empty icon={Smartphone} text={t('devices.empty')} /></Panel>;
  return (
    <ul className="grid gap-4 md:grid-cols-2">
      {tab.data.items.map((device) => (
        <li key={device.id} className="flex min-w-0 flex-col rounded-xl border bg-card shadow-card">
          <div className="flex min-h-14 flex-wrap items-center gap-x-2.5 gap-y-2 border-b px-5 py-3">
            <IconChip icon={Smartphone} size="sm" />
            <span className="text-card-title font-semibold">{t(`devices.${device.platform}` as MessageKey)}</span>
            <Badge variant="outline">{t(sourceKey(device.store))}</Badge>
            {device.disabledAt && <Badge variant="muted">{t('devices.disabled')}</Badge>}
          </div>
          <dl className="grid px-5 py-2 text-sm">
            {/* The id the users search takes ("Device id"). */}
            <Fact label={t('devices.id')}>
              <CopyId value={device.id} />
            </Fact>
            <Fact label={t('devices.appVersion')}>
              <span className="tabular-nums">{formatPlain(device.appVersion, locale)}</span>
            </Fact>
            <Fact label={t('devices.integrity')}>{t(`integrity.${device.integrity}` as MessageKey)}</Fact>
            <Fact label={t('user.field.locale')}>{device.locale ? languageName(device.locale, locale) : t('common.none')}</Fact>
            <Fact label={t('devices.push')}>{device.push ? t('common.yes') : t('common.no')}</Fact>
            <Fact label={t('devices.updated')}>{formatDateTime(device.updatedAt, locale)}</Fact>
          </dl>
          {device.linked.length > 0 && (
            <div className="grid gap-2.5 border-t px-5 pt-3.5 pb-4">
              <span className="text-xs font-semibold text-muted-foreground">{t('devices.linked')}</span>
              <ul className="grid gap-2.5">
                {device.linked.map((linked) => (
                  <li key={linked.id}>
                    <UserRef user={linked} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

// ─── Sessions ───────────────────────────────────────────────────────────

export function SessionsTab({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const tab = useUserTab<{ items: AdminUserSession[] }>(user.id, 'sessions', `/v1/admin/users/${user.id}/sessions`);
  if (tab.isPending) return <TableSkeleton rows={3} />;
  if (tab.isError) return <LoadError error={tab.error} onRetry={() => void tab.refetch()} />;
  if (tab.data.items.length === 0) return <Panel><Empty icon={KeyRound} text={t('sessions.empty')} /></Panel>;
  return (
    <Panel>
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>{t('sessions.col.started')}</TableHead>
            <TableHead className="hidden sm:table-cell">{t('sessions.col.refreshed')}</TableHead>
            <TableHead className="hidden md:table-cell">{t('purchases.col.store')}</TableHead>
            <TableHead className="hidden md:table-cell">{t('devices.appVersion')}</TableHead>
            <TableHead className="hidden lg:table-cell">{t('sessions.col.integrity')}</TableHead>
            <TableHead>{t('sessions.col.state')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tab.data.items.map((s) => (
            <TableRow key={s.id}>
              <TableCell className="text-sm whitespace-nowrap">{formatDateTime(s.createdAt, locale)}</TableCell>
              <TableCell className="hidden text-sm whitespace-nowrap text-muted-foreground sm:table-cell">{formatDateTime(s.refreshedAt, locale)}</TableCell>
              <TableCell className="hidden text-sm md:table-cell">{t(sourceKey(s.store))}</TableCell>
              <TableCell className="hidden text-sm tabular-nums md:table-cell">{s.appVersion !== null ? formatPlain(s.appVersion, locale) : t('common.none')}</TableCell>
              <TableCell className="hidden text-sm lg:table-cell">{t(`sessionIntegrity.${s.integrity ?? 'none'}` as MessageKey)}</TableCell>
              <TableCell>
                {s.revokedAt ? (
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <StatePill tone="gray">{s.revokeReason ? t(`revokeReason.${s.revokeReason}` as MessageKey) : t('common.none')}</StatePill>
                    <span className="text-xs whitespace-nowrap text-muted-foreground">{formatDate(s.revokedAt, locale)}</span>
                  </span>
                ) : (
                  <StatePill tone="green">{t('sessions.active')}</StatePill>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}

// ─── Consents ───────────────────────────────────────────────────────────

export function ConsentsTab({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const tab = useUserTab<{ items: AdminUserConsent[] }>(user.id, 'consents', `/v1/admin/users/${user.id}/consents`);
  if (tab.isPending) return <TableSkeleton rows={3} />;
  if (tab.isError) return <LoadError error={tab.error} onRetry={() => void tab.refetch()} />;
  if (tab.data.items.length === 0) return <Panel><Empty icon={ScrollText} text={t('consents.empty')} /></Panel>;
  return (
    <Panel>
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>{t('consents.col.kind')}</TableHead>
            <TableHead>{t('consents.col.version')}</TableHead>
            <TableHead>{t('consents.col.accepted')}</TableHead>
            <TableHead className="hidden sm:table-cell">{t('consents.col.withdrawn')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tab.data.items.map((c) => (
            <TableRow key={`${c.kind}-${c.version}`}>
              <TableCell className="text-sm">{t(`consentKind.${c.kind}` as MessageKey)}</TableCell>
              <TableCell className="text-sm tabular-nums">{formatNumber(c.version, locale)}</TableCell>
              <TableCell className="text-sm whitespace-nowrap text-muted-foreground">{formatDate(c.acceptedAt, locale)}</TableCell>
              <TableCell className="hidden text-sm whitespace-nowrap text-muted-foreground sm:table-cell">{c.withdrawnAt ? formatDate(c.withdrawnAt, locale) : t('common.none')}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}

// ─── Audit ──────────────────────────────────────────────────────────────

export function AuditTab({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const pages = useUserPages<AuditEntry>(user.id, 'audit', `/v1/admin/users/${user.id}/audit`);
  const [open, setOpen] = useState<string | null>(null);
  if (pages.isPending) return <TableSkeleton rows={3} />;
  if (pages.isError) return <LoadError error={pages.error} onRetry={() => void pages.refetch()} />;
  const items = pages.data.pages.flatMap((page) => page.items);
  if (items.length === 0) return <Panel><Empty icon={ScrollText} text={t('audit.empty')} /></Panel>;
  return (
    <Panel>
      <ul className="divide-y">
        {items.map((entry) => (
          <li key={entry.id} className="grid gap-2 px-5 py-3.5 text-sm">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="whitespace-nowrap text-muted-foreground tabular-nums">{when(entry.at, locale, '')}</span>
              <span className="grid gap-0.5">
                <span className="font-medium">{auditActionLabel(entry.action, t)}</span>
                <span dir="ltr" className="font-mono text-xs text-muted-foreground">
                  {entry.action}
                </span>
              </span>
              <span className="text-muted-foreground">{entry.admin?.displayName ?? t('audit.system')}</span>
              {entry.ip && (
                <span dir="ltr" className="font-mono text-xs text-muted-foreground">
                  {entry.ip}
                </span>
              )}
              {entry.detail && Object.keys(entry.detail).length > 0 && (
                <Button variant="ghost" size="sm" className="ms-auto" aria-expanded={open === entry.id} onClick={() => setOpen(open === entry.id ? null : entry.id)}>
                  {open === entry.id ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
                  {open === entry.id ? t('audit.hideDetail') : t('audit.showDetail')}
                </Button>
              )}
            </div>
            {open === entry.id && entry.detail && <DetailJson value={entry.detail} />}
          </li>
        ))}
      </ul>
      <More show={pages.hasNextPage} busy={pages.isFetchingNextPage} onMore={() => void pages.fetchNextPage()} />
    </Panel>
  );
}


/** One fact of a card: its name at the start, the value at the end, a hairline between rows. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-4 border-b py-2 last:border-b-0">
      <dt className="shrink-0 text-[0.8125rem] text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-end font-medium">{children}</dd>
    </div>
  );
}

const ITEM_ICON: Readonly<Partial<Record<string, LucideIcon>>> = { superlike: Star, boost: Zap, spotlight: Sparkles };
