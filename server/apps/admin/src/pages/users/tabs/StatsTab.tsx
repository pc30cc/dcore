import { ADMIN_USER_STATS_DAYS, ADMIN_USER_STATS_MATCHES, type AdminUserDetail, type AdminUserStats } from '@app/shared';
import { Heart, HeartHandshake, Inbox, MessagesSquare } from 'lucide-react';
import type { ReactNode } from 'react';
import { Figures } from '@/components/charts/StatsCard';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatNumber } from '@/lib/format';
import { useUserTab } from '@/lib/queries';
import { formatPercent } from '@/lib/stats';
import { SectionCard } from '../SectionCard';

type RequestTally = AdminUserStats['requests']['sent'];

/** A request status and the line under its figure (the label is the status's own word). */
const REQUEST_STATUSES: readonly { status: keyof RequestTally; sub: MessageKey }[] = [
  { status: 'pending', sub: 'user.stats.requests.pendingSub' },
  { status: 'accepted', sub: 'user.stats.requests.acceptedSub' },
  { status: 'declined', sub: 'user.stats.requests.declinedSub' },
  { status: 'expired', sub: 'user.stats.requests.expiredSub' },
  { status: 'withdrawn', sub: 'user.stats.requests.withdrawnSub' },
];

/**
 * A person's figures (`GET /v1/admin/users/{id}/stats`), read once when the
 * tab opens: likes, matches, message requests and conversations, each
 * figure with a line saying what it counts and over which window. A figure
 * the server could not read (null) shows as a dash.
 */
export function StatsTab({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const tab = useUserTab<AdminUserStats>(user.id, 'stats', `/v1/admin/users/${user.id}/stats`);
  if (tab.isPending) return <TableSkeleton rows={4} />;
  if (tab.isError) return <LoadError error={tab.error} onRetry={() => void tab.refetch()} />;
  const { likes, matches, requests, conversations } = tab.data;
  const count = (value: number | null) => (value === null ? null : formatNumber(value, locale));
  const requestFigures = (tally: RequestTally) =>
    REQUEST_STATUSES.map(({ status, sub }) => ({ key: status, label: t(`requestStatus.${status}`), value: count(tally[status]), sub: t(sub) }));

  return (
    <div className="grid gap-6">
      <SectionCard icon={Heart} tone="pink" title={t('user.stats.likes.title')}>
        <Figures
          items={[
            { key: 'received', label: t('user.stats.likes.received'), value: count(likes.received), sub: t('user.stats.likes.receivedSub', { days: likes.windowDays }) },
            { key: 'superReceived', label: t('user.stats.likes.superReceived'), value: count(likes.superReceived), sub: t('user.stats.likes.superReceivedSub', { days: likes.windowDays }) },
            { key: 'givenToday', label: t('user.stats.likes.givenToday'), value: count(likes.givenToday), sub: t('user.stats.likes.givenTodaySub') },
            { key: 'superGiven', label: t('user.stats.likes.superGiven'), value: count(likes.superGivenThisWeek), sub: t('user.stats.likes.superGivenSub') },
          ]}
        />
        <Note>{t('user.stats.likes.note')}</Note>
      </SectionCard>

      <SectionCard icon={HeartHandshake} tone="violet" title={t('user.stats.matches.title')}>
        <Figures
          items={[
            { key: 'total', label: t('user.stats.matches.total'), value: count(matches.total), sub: t('user.stats.matches.totalSub') },
            { key: 'active', label: t('user.stats.matches.active'), value: count(matches.active), sub: t('user.stats.matches.activeSub') },
          ]}
        />
        <Group title={t('user.stats.matches.bySource')}>
          <Figures
            items={[
              { key: 'like', label: t('user.stats.matches.like'), value: count(matches.bySource.like), sub: t('user.stats.matches.likeSub') },
              { key: 'superLike', label: t('user.stats.matches.superLike'), value: count(matches.bySource.superLike), sub: t('user.stats.matches.superLikeSub') },
              { key: 'request', label: t('user.stats.matches.request'), value: count(matches.bySource.request), sub: t('user.stats.matches.requestSub') },
              { key: 'itemLike', label: t('user.stats.matches.itemLike'), value: count(matches.bySource.itemLike), sub: t('user.stats.matches.itemLikeSub') },
              { key: 'social', label: t('user.stats.matches.social'), value: count(matches.bySource.social), sub: t('user.stats.matches.socialSub') },
            ]}
          />
        </Group>
        <Group title={t('user.stats.matches.ended')}>
          <Figures
            items={[
              { key: 'byThem', label: t('user.stats.matches.byThem'), value: count(matches.ended.byThem), sub: t('user.stats.matches.byThemSub') },
              { key: 'byOther', label: t('user.stats.matches.byOther'), value: count(matches.ended.byOther), sub: t('user.stats.matches.byOtherSub') },
              { key: 'byBlock', label: t('user.stats.matches.byBlock'), value: count(matches.ended.byBlock), sub: t('user.stats.matches.byBlockSub') },
              { key: 'byAccount', label: t('user.stats.matches.byAccount'), value: count(matches.ended.byBanOrDeletion), sub: t('user.stats.matches.byAccountSub') },
              { key: 'byAdmin', label: t('user.stats.matches.byAdmin'), value: count(matches.ended.byAdmin), sub: t('user.stats.matches.byAdminSub') },
            ]}
          />
        </Group>
      </SectionCard>

      <SectionCard icon={Inbox} tone="blue" title={t('chats.requests.title')}>
        <Group title={t('chats.requests.sent')}>
          <Figures items={requestFigures(requests.sent)} />
        </Group>
        <Group title={t('chats.requests.received')}>
          <Figures items={requestFigures(requests.received)} />
        </Group>
        <Note>{t('user.stats.requests.note', { days: requests.keptDays })}</Note>
      </SectionCard>

      <SectionCard icon={MessagesSquare} tone="green" title={t('user.stats.conversations.title')}>
        <Figures
          items={[
            {
              key: 'matches',
              label: t('user.stats.conversations.matches'),
              value: count(conversations.matches),
              sub: t('user.stats.conversations.matchesSub', { count: ADMIN_USER_STATS_MATCHES, days: ADMIN_USER_STATS_DAYS }),
            },
            { key: 'withMessages', label: t('user.stats.conversations.withMessages'), value: count(conversations.withMessages), sub: t('user.stats.conversations.withMessagesSub') },
            { key: 'bothWrote', label: t('user.stats.conversations.bothWrote'), value: count(conversations.bothWrote), sub: t('user.stats.conversations.bothWroteSub') },
            { key: 'startedByThem', label: t('user.stats.conversations.startedByThem'), value: count(conversations.startedByThem), sub: t('user.stats.conversations.startedByThemSub') },
            {
              key: 'replyRate',
              label: t('user.stats.conversations.replyRate'),
              value: conversations.replyRate === null ? null : formatPercent(conversations.replyRate, locale),
              sub: t('user.stats.conversations.replyRateSub'),
            },
          ]}
        />
        <Note>{t('user.stats.conversations.note')}</Note>
      </SectionCard>
    </div>
  );
}

/** A titled group of figures inside a card. */
function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-3 border-t pt-4">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

/** What a card's figures leave out, under them. */
function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>;
}
