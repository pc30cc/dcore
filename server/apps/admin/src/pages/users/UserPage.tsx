import type { AdminUserDetail } from '@app/shared';
import { useEffect, useRef } from 'react';
import { Navigate, useLocation, useParams, useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Tabs, TabsContent, TabsList, TabsScroller, TabsTrigger } from '@/components/ui/tabs';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { joinFacts } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { useUser } from '@/lib/queries';
import { useRemembered } from '@/lib/recentPeople';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { openComplaints, personPlaceOf, personTabs, type PersonTab, type RecordPart } from '@/lib/users';
import { ChatsTab } from './chats/ChatsTab';
import { chatSearch } from './chats/parts';
import { PersonActions } from './PersonActions';
import { BackToPeople, PersonHead, PersonHeadLoading } from './PersonHead';
import { StandingCard } from './StandingCard';
import { ActivityTab } from './tabs/ActivityTab';
import { MoneyTab } from './tabs/MoneyTab';
import { ProfileTab } from './tabs/ProfileTab';
import { OpenComplaintsCount, RecordTab } from './tabs/RecordTab';

/**
 * `/users/:id`: who somebody is, what is done with them, and all there is
 * to know of them in parts, their private chats one of them. While they are read, or when that failed,
 * the page keeps the way back.
 */
export function UserPage() {
  const { t } = useI18n();
  const { id = '' } = useParams();
  const user = useUser(id);
  const code = user.isError ? asApiError(user.error).code : null;
  // An id the API does not know, or one that is not an id at all: nothing to try again.
  const missing = code === 'not_found' || code === 'validation_failed';
  useRemembered(id, user.isSuccess ? true : missing ? false : null);
  // Reading them again may fail (a weak line): what is open, and what is being written, stays. Not once they may not be seen any more.
  if (user.data && !missing && code !== 'forbidden') {
    // The next one's page begins with its own open parts and dialogs.
    return <Person key={id} user={user.data} />;
  }
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      {missing ? (
        <PageHeader eyebrow={<BackToPeople />} title={t('user.notFound')} />
      ) : (
        <div className="grid gap-2">
          <BackToPeople />
          {user.isPending && <PersonHeadLoading />}
        </div>
      )}
      {user.isPending && <TableSkeleton rows={4} />}
      {user.isError && !missing && <LoadError error={user.error} onRetry={() => void user.refetch()} />}
    </div>
  );
}

function Person({ user }: { user: AdminUserDetail }) {
  const { t, dir, locale } = useI18n();
  const { me } = useSession();
  const [params, setParams] = useSearchParams();
  const place = personPlaceOf(params);
  // Their chats are only there for the roles that may read them.
  const chats = can(me, 'users.chats');
  const tab = place.tab === 'chats' && !chats ? 'profile' : place.tab;
  const { part } = place;
  const top = useRef<HTMLDivElement>(null);
  const shown = useRef(tab);

  // Another part begins at its beginning: when the page was scrolled past it, back to right under the strip.
  useEffect(() => {
    if (shown.current === tab) return;
    shown.current = tab;
    const mark = top.current;
    if (mark && mark.getBoundingClientRect().top < 0) mark.scrollIntoView?.({ block: 'start' });
  }, [tab]);

  function go(next: PersonTab, of: RecordPart | null = null) {
    const query = next === 'profile' ? undefined : of === null ? { tab: next } : { tab: next, part: of };
    setParams(query ?? {}, { replace: true, preventScrollReset: true });
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <div className="grid gap-2">
        <BackToPeople />
        <PersonHead user={user} actions={<PersonActions user={user} />} />
      </div>
      <StandingCard user={user} />
      <Tabs value={tab} onValueChange={(value) => go(value as PersonTab)} dir={dir} className="min-w-0 gap-3">
        <div ref={top} className="scroll-mt-(--shell-head)" aria-hidden="true" />
        <div className="sticky top-(--shell-head) z-20 -mx-4 bg-background/92 py-2 backdrop-blur-md sm:-mx-6 lg:-mx-10">
          <TabsScroller value={tab} className="mx-0 my-0 px-4 sm:px-6 lg:px-10">
            <TabsList className="max-sm:flex max-sm:w-full">
              {personTabs.filter((it) => it !== 'chats' || chats).map((it) => {
                const name = t(`user.tab.${it}` as MessageKey);
                const waiting = it === 'record' && user.openReports.count > 0 && can(me, 'reports.read');
                return (
                  <TabsTrigger key={it} value={it} className="h-9 px-4 text-sm max-sm:px-2" aria-label={waiting ? joinFacts([name, openComplaints(user, t)], locale) : undefined}>
                    {name}
                    {waiting && <OpenComplaintsCount user={user} />}
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </TabsScroller>
        </div>
        <TabsContent value="profile">{tab === 'profile' && <ProfileTab user={user} />}</TabsContent>
        {chats && <TabsContent value="chats">{tab === 'chats' && <ChatsTab user={user} />}</TabsContent>}
        <TabsContent value="activity">{tab === 'activity' && <ActivityTab user={user} />}</TabsContent>
        <TabsContent value="money">{tab === 'money' && <MoneyTab user={user} />}</TabsContent>
        <TabsContent value="record">{tab === 'record' && <RecordTab user={user} part={part} onPart={(it) => go('record', it)} />}</TabsContent>
      </Tabs>
    </div>
  );
}

/** `/users/:id/chats`, where the chats had a page of their own once: the same conversation in their page's part. */
export function ToChats() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const state: unknown = useLocation().state;
  return <Navigate to={{ pathname: `/users/${id}`, search: chatSearch(params.get('c')?.replace(/\D/g, '') || undefined) }} state={state} replace />;
}
