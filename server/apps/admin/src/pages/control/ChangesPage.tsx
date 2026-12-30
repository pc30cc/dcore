import { latestGoesBack, zonedDate, type AdminChange, type ControlId } from '@app/shared';
import { History } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ChangeLine, changeRowId } from '@/components/control/ChangeLine';
import { TakeBackDialogs } from '@/components/control/TakeBackDialogs';
import { useTakeBack } from '@/components/control/useTakeBack';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { useChanges } from '@/lib/changes';
import { dayHeading } from '@/lib/moments';
import { can } from '@/lib/session';
import { motionBehavior } from '@/lib/useSelectedInView';
import { useSession } from '@/lib/useSession';

/**
 * `/control/changes`: every publish of the app's settings as one sentence,
 * by day, with who and when, what it was and what it became, and a way back
 * for each part of it as long as nobody changed that part since: the pages
 * read so far are one list, so a line on the second knows of the first.
 * `#<change>` leads to one of them.
 */
export function ChangesPage() {
  const { t, locale } = useI18n();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const query = useChanges();
  const takeBack = useTakeBack();
  const { me } = useSession();
  // Which part goes back is each part's own rule; who writes none of them is not asked to take one back.
  const may = can(me, 'config.write') || can(me, 'content.write');
  const changes = useMemo(() => latestGoesBack(joined(query.data?.pages.flatMap((page) => page.items) ?? [])), [query.data]);
  // Read once an answer: "today" is the day the list was read on.
  const nowMs = query.dataUpdatedAt;
  const days = useMemo(() => {
    const byDay = new Map<string, AdminChange[]>();
    for (const change of changes) {
      const day = zonedDate(Date.parse(change.at));
      byDay.set(day, [...(byDay.get(day) ?? []), change]);
    }
    return [...byDay.values()];
  }, [changes]);

  // A link to one change (`#<id>`) leads to its line, which glows once.
  const anchor = decodeURIComponent(hash.slice(1));
  const linked = changes.find((change) => change.id === anchor)?.id ?? null;
  const [found, setFound] = useState<string | null>(null);
  const [followed, setFollowed] = useState<string | null>(null);
  if (linked !== followed) {
    setFollowed(linked);
    setFound(linked);
  }
  useEffect(() => {
    if (found === null) return;
    document.getElementById(changeRowId(found))?.scrollIntoView?.({ block: 'center', behavior: motionBehavior() });
    const timer = window.setTimeout(() => setFound(null), 1_700);
    return () => window.clearTimeout(timer);
  }, [found]);
  const look = (change: AdminChange | undefined) => change && setFound(change.id);

  /** The newest change of a control that came after another one: what stands in its way back. */
  const newerOf = (than: AdminChange) => (id: ControlId) => {
    const newest = changes.find((change) => change.parts.some((part) => part.id === id));
    return newest === than ? undefined : newest;
  };

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader title={t('changes.title')} description={t(may ? 'changes.intro' : 'changes.intro.look')} />
      {query.isPending ? (
        <ChangesSkeleton />
      ) : !query.data ? (
        <LoadError error={query.error} onRetry={() => void query.refetch()} />
      ) : changes.length === 0 ? (
        <div className="rounded-2xl border bg-card shadow-card">
          <EmptyState icon={History} title={t('changes.none')} body={t('changes.none.hint')} />
        </div>
      ) : (
        <>
          {days.map((day) => {
            const heading = dayHeading(t, Date.parse(day[0]!.at), nowMs, locale);
            return (
              <section key={zonedDate(Date.parse(day[0]!.at))} aria-label={heading} className="grid min-w-0 gap-2.5">
                <h2 className="px-1 text-sm leading-6 font-semibold text-secondary-foreground">{heading}</h2>
                <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-card">
                  {day.map((change) => (
                    <ChangeLine key={change.id} change={change} nowMs={nowMs} busy={takeBack.busy} found={found === change.id} newerOf={newerOf(change)} onBack={(ids) => takeBack.back(change, ids)} onLook={look} />
                  ))}
                </ul>
              </section>
            );
          })}
          {query.isFetchNextPageError && <LoadError error={query.error} onRetry={() => void query.fetchNextPage()} />}
          {query.hasNextPage && (
            <Button type="button" variant="outline" className="justify-self-center" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
              {t(query.isFetchingNextPage ? 'common.loading' : 'changes.older')}
            </Button>
          )}
        </>
      )}
      <TakeBackDialogs
        takeBack={takeBack}
        onLook={(id) => {
          // The list was read again with the refusal: what somebody else did stands in it, else the control itself says it.
          const newest = changes.find((change) => change.parts.some((part) => part.id === id));
          if (newest) look(newest);
          else void navigate(`/control/brakes#${id}`);
        }}
      />
    </div>
  );
}

/** Saves of plans, products or texts by one person on one day are one line, also where the end of a page cut them in two. */
function joined(changes: readonly AdminChange[]): AdminChange[] {
  const lines: AdminChange[] = [];
  for (const change of changes) {
    const last = lines.at(-1);
    const same = last && change.count !== undefined && last.count !== undefined && last.kind === change.kind && last.admin?.id === change.admin?.id && zonedDate(Date.parse(last.at)) === zonedDate(Date.parse(change.at));
    if (same) lines[lines.length - 1] = { ...last, count: last.count! + change.count! };
    else lines.push(change);
  }
  return lines;
}

function ChangesSkeleton() {
  const { t } = useI18n();
  return (
    <div className="grid gap-2.5" aria-busy="true">
      <span className="sr-only">{t('common.loading')}</span>
      <Skeleton aria-hidden="true" className="h-4 w-16" />
      <div aria-hidden="true" className="divide-y rounded-2xl border bg-card shadow-card">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex min-h-18 items-center gap-3.5 px-5">
            <Skeleton className="size-9 rounded-[11px]" />
            <div className="grid flex-1 gap-2">
              <Skeleton className="h-4 w-52" />
              <Skeleton className="h-3 w-36" />
            </div>
            <Skeleton className="h-8 w-20 rounded-lg" />
          </div>
        ))}
      </div>
    </div>
  );
}
