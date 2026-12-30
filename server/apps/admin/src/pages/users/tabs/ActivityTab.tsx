import type { AdminUserDetail, AdminUserStats } from '@app/shared';
import { ChevronRight, Heart, HeartHandshake, LockKeyhole, Mail, MessageCircleReply, MessagesSquare, Star, ThumbsUp, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { LoadError } from '@/components/QueryState';
import { Skeleton } from '@/components/ui/skeleton';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { useUserTab } from '@/lib/queries';
import { can } from '@/lib/session';
import { formatPercent } from '@/lib/stats';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { Fact, FactCell, FactGrid, Facts } from '../Facts';
import { Fold, Folds } from '../Fold';

const GRID = 'grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3';
const TILE = 'grid min-w-0 content-start gap-1.5 rounded-2xl border bg-card p-4 text-card-foreground shadow-card sm:p-5';

type Tally = AdminUserStats['requests']['sent'];
const REQUEST_STATES: readonly (keyof Tally)[] = ['pending', 'accepted', 'declined', 'expired', 'withdrawn'];

/**
 * How somebody lives in the app: six figures that say it (are they liked,
 * do they match, do they answer), then the rest, folded. A figure the
 * server could not read is a dash. For the roles that may, the way to
 * their private chats, which says that going in is written down.
 */
export function ActivityTab({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const read = useUserTab<AdminUserStats>(user.id, 'stats', `/v1/admin/users/${user.id}/stats`);
  const stats = read.data;
  const n = (value: number | null) => (value === null ? null : formatNumber(value, locale));
  return (
    <div className="grid grid-cols-1 gap-5">
      {read.isPending ? (
        <div className={GRID} aria-busy="true">
          <span className="sr-only">{t('common.loading')}</span>
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className={TILE}>
              <Skeleton className="h-4 w-20" />
              <Skeleton className="my-1 h-7 w-14" />
              <Skeleton className="h-3 w-28 max-w-full" />
            </div>
          ))}
        </div>
      ) : !stats ? (
        <LoadError error={read.error} onRetry={() => void read.refetch()} />
      ) : (
        <>
          <dl className={GRID}>
            <Figure icon={Heart} label={t('user.stats.likes.received')} value={n(stats.likes.received)} sub={t('user.stats.lastDays', { days: stats.likes.windowDays })} />
            <Figure icon={Star} label={t('user.stats.likes.superReceived')} value={n(stats.likes.superReceived)} sub={t('user.stats.lastDays', { days: stats.likes.windowDays })} />
            <Figure icon={HeartHandshake} label={t('user.stats.matches.total')} value={n(stats.matches.total)} sub={t('user.stats.matches.activeSub', { count: stats.matches.active })} />
            <Figure icon={MessagesSquare} label={t('user.stats.conversations.withMessages')} value={n(stats.conversations.withMessages)} sub={t('user.stats.conversations.withMessagesSub', { count: stats.conversations.matches })} />
            <Figure
              icon={MessageCircleReply}
              label={t('user.stats.conversations.replyRate')}
              value={stats.conversations.replyRate === null ? null : formatPercent(stats.conversations.replyRate, locale)}
              sub={t(stats.conversations.replyRate === null ? 'user.stats.conversations.replyRateNone' : 'user.stats.conversations.replyRateSub')}
            />
            <Figure
              icon={ThumbsUp}
              label={t('user.stats.likes.givenToday')}
              value={n(stats.likes.givenToday)}
              sub={stats.likes.superGivenThisWeek ? t('user.stats.likes.superGivenSub', { count: stats.likes.superGivenThisWeek }) : t('user.stats.likes.givenTodaySub')}
            />
          </dl>
          <Rest stats={stats} />
        </>
      )}
      {can(me, 'users.chats') && <ChatsDoor user={user} />}
    </div>
  );
}

function Figure({ icon: Icon, label, value, sub }: { icon: LucideIcon; label: string; value: string | null; sub: string }) {
  return (
    <div className={TILE}>
      <dt className="flex items-center gap-2 text-[0.8125rem] leading-5 font-medium text-secondary-foreground">
        <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
        {label}
      </dt>
      <dd className={cn('text-kpi max-sm:text-2xl', value === null && 'text-muted-foreground')}>{value ?? '—'}</dd>
      <dd className="text-[0.78125rem] leading-5 text-muted-foreground">{sub}</dd>
    </div>
  );
}

/** The rest of the figures, each group a fold; what is zero is written quietly. */
function Rest({ stats }: { stats: AdminUserStats }) {
  const { t } = useI18n();
  const [open, setOpen] = useState<string | null>(null);
  const { matches, requests, conversations } = stats;
  const fold = (key: string) => ({ open: open === key, onToggle: () => setOpen(open === key ? null : key) });
  const from: readonly [MessageKey, number][] = [
    ['user.stats.matches.like', matches.bySource.like],
    ['user.stats.matches.superLike', matches.bySource.superLike],
    ['user.stats.matches.request', matches.bySource.request],
    ['user.stats.matches.itemLike', matches.bySource.itemLike],
    ['user.stats.matches.social', matches.bySource.social],
  ];
  const ended: readonly [MessageKey, number][] = [
    ['user.stats.matches.byThem', matches.ended.byThem],
    ['user.stats.matches.byOther', matches.ended.byOther],
    ['user.stats.matches.byBlock', matches.ended.byBlock],
    ['user.stats.matches.byAccount', matches.ended.byBanOrDeletion],
    ['user.stats.matches.byAdmin', matches.ended.byAdmin],
  ];
  const talks: readonly [MessageKey, number][] = [
    ['user.stats.conversations.matches', conversations.matches],
    ['user.stats.conversations.bothWrote', conversations.bothWrote],
    ['user.stats.conversations.startedByThem', conversations.startedByThem],
  ];
  const states = (tally: Tally) => REQUEST_STATES.map((state): [MessageKey, number] => [`requestStatus.${state}` as MessageKey, tally[state]]);
  return (
    <Folds>
      <Fold icon={HeartHandshake} title={t('user.stats.matches.title')} hint={t('user.stats.matches.hint')} {...fold('matches')}>
        <Sides>
          <Side title={t('user.stats.matches.bySource')} rows={from} />
          <Side title={t('user.stats.matches.ended')} rows={ended} />
        </Sides>
      </Fold>
      <Fold icon={Mail} title={t('chats.requests.title')} hint={t('user.stats.requests.hint')} {...fold('requests')}>
        <Sides>
          <Side title={t('chats.requests.sent')} rows={states(requests.sent)} />
          <Side title={t('chats.requests.received')} rows={states(requests.received)} />
        </Sides>
        <Note>{t('user.stats.requests.note', { days: requests.keptDays })}</Note>
      </Fold>
      <Fold icon={MessagesSquare} title={t('user.stats.conversations.title')} hint={t('user.stats.conversations.hint')} {...fold('conversations')}>
        <FactGrid className="px-4 py-4 sm:grid-cols-3 sm:px-5">
          {talks.map(([label, value]) => (
            <FactCell key={label} label={t(label)}>
              <Count value={value} />
            </FactCell>
          ))}
        </FactGrid>
        <Note>{t('user.stats.conversations.note')}</Note>
      </Fold>
    </Folds>
  );
}

function Sides({ children }: { children: ReactNode }) {
  return <div className="grid divide-y sm:grid-cols-2 sm:divide-x sm:divide-y-0">{children}</div>;
}

function Side({ title, rows }: { title: string; rows: readonly (readonly [MessageKey, number])[] }) {
  const { t } = useI18n();
  return (
    <section className="grid content-start">
      <h3 className="px-4 pt-3.5 text-[0.8125rem] font-semibold text-secondary-foreground sm:px-5">{title}</h3>
      <Facts>
        {rows.map(([label, value]) => (
          <Fact key={label} label={t(label)}>
            <Count value={value} />
          </Fact>
        ))}
      </Facts>
    </section>
  );
}

function Count({ value }: { value: number }) {
  const { locale } = useI18n();
  return <span className={cn('tabular-nums', value === 0 && 'font-normal text-muted-foreground')}>{formatNumber(value, locale)}</span>;
}

/** What the figures leave out, under them. */
function Note({ children }: { children: ReactNode }) {
  return <p className="border-t px-4 py-3 text-xs leading-5 text-muted-foreground sm:px-5">{children}</p>;
}

/** The way to what somebody wrote to others: it asks why, and is written down. */
function ChatsDoor({ user }: { user: AdminUserDetail }) {
  const { t } = useI18n();
  return (
    <Link
      to={`/users/${user.id}/chats`}
      className="flex min-h-17 items-center gap-3.5 rounded-2xl border bg-card px-4 py-3 text-card-foreground shadow-card transition-colors duration-160 ease-standard hover:bg-accent sm:px-5"
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-secondary text-secondary-foreground [&_svg]:size-[18px]">
        <LockKeyhole aria-hidden="true" />
      </span>
      <span className="grid min-w-0 flex-1">
        <span className="text-[0.9375rem] leading-6 font-semibold">{t('chats.title')}</span>
        <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{t('chats.door')}</span>
      </span>
      <ChevronRight className="size-5 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden="true" />
    </Link>
  );
}
