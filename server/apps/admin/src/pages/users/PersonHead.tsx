import type { AdminUserDetail } from '@app/shared';
import { ArrowLeft, ArrowRight, Copy, Lock } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { Link } from 'react-router';
import { setPageCrumb } from '@/components/layout/pageCrumb';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Avatar } from '@/components/UserRef';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, joinFacts } from '@/lib/format';
import { useFromList } from '@/lib/listState';
import { planName } from '@/lib/people';
import { useNow } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { lastVisit } from '@/lib/when';
import { cityName, personFacts } from '@/lib/who';
import { PersonMarks, StandingWord } from './parts';

const CARD = 'overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-card';
const TOP = 'flex flex-wrap items-center gap-x-5 gap-y-4 p-4 sm:p-5';
/** Four facts in a row, two by two on a phone; the hairlines are the ground showing between them. */
const STRIP = 'grid grid-cols-2 gap-px border-t bg-border md:grid-cols-4';

/** The way back to the people, as they were listed. A narrow screen has it in the bar over the page, beside the name. */
export function BackToPeople() {
  const { t, dir } = useI18n();
  const from = useFromList();
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  return (
    <Link to={`/users${from}`} className="inline-flex min-h-8 w-fit items-center gap-1.5 rounded-sm text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:text-foreground max-lg:hidden">
      <Back className="size-4" aria-hidden="true" />
      {t('users.title')}
    </Link>
  );
}

/**
 * Who this is, answered at the first glance: the face, the name with the
 * marks it carries, how old, woman or man; under a hairline where they
 * live, their plan and until when, when they were last here and how they
 * stand. What is done with a person stands at its end: on a phone in a row
 * of its own, where the thumb is.
 */
export function PersonHead({ user, actions }: { user: AdminUserDetail; actions?: ReactNode }) {
  const { t, locale } = useI18n();
  const now = useNow();
  const name = user.name ?? t('users.noName');
  // The top bar's trail ends with the person.
  useEffect(() => {
    setPageCrumb(name);
    return () => setPageCrumb(null);
  }, [name]);
  return (
    <header className={CARD}>
      <div className={TOP}>
        <Avatar url={user.photoUrl} size={88} className="max-sm:size-16" />
        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {/* A long name takes a second line rather than losing its end. */}
            <h1 className="text-page-title min-w-0 text-foreground">
              <bdi className="line-clamp-2 break-words" title={user.name ?? undefined}>
                {name}
              </bdi>
            </h1>
            <span className="flex flex-wrap items-center gap-1.5 empty:hidden">
              <PersonMarks verified={user.verified} shadowbanned={user.shadowbanned} test={user.test} />
              {user.heldNow && (
                <Badge variant="destructive">
                  <Lock aria-hidden="true" />
                  {t('user.badge.held')}
                </Badge>
              )}
              {user.status === 'deleted' && user.purgeAt && <Badge variant="muted">{t('user.badge.deleted', { date: formatDate(user.purgeAt, locale) })}</Badge>}
            </span>
          </div>
          <p className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-sm text-secondary-foreground">
            {joinFacts(personFacts(user, t), locale)}
            <CopyTheirId id={user.id} />
          </p>
        </div>
        {/* On a phone they share one row; where the words of a language are too long for it, the last takes a row of its own. */}
        {actions && <div className="flex shrink-0 gap-2 empty:hidden max-lg:w-full max-lg:flex-wrap max-lg:*:flex-1">{actions}</div>}
      </div>
      <dl className={STRIP}>
        <HeadFact label={t('users.col.city')}>{cityName(user.city, locale) ?? t('common.none')}</HeadFact>
        <HeadFact
          label={t('users.col.plan')}
          under={user.plan && (user.plan.renews ? t('user.plan.renews', { date: formatDate(user.plan.until, locale) }) : t('user.plan.until', { date: formatDate(user.plan.until, locale) }))}
        >
          {user.plan ? planName(user.plan, locale) : user.plan === null ? t('users.noPlan') : t('common.none')}
        </HeadFact>
        <HeadFact label={t('users.col.lastActive')}>{lastVisit(user, now, t)}</HeadFact>
        <HeadFact label={t('users.col.status')}>
          <StandingWord person={user} className="text-[0.9375rem]" />
        </HeadFact>
      </dl>
    </header>
  );
}

/** The id somebody is known by to machines: nothing to read, now and then something to hand on. */
function CopyTheirId({ id }: { id: string }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className="-mx-1.5 inline-flex min-h-6 items-center gap-1.5 rounded-md px-1.5 text-[0.8125rem] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground max-sm:min-h-10"
      aria-label={t('common.copyId', { id })}
      title={id}
      onClick={() => void navigator.clipboard?.writeText(id).then(() => showToast((t) => t('common.copied')))}
    >
      <Copy className="size-3.5" aria-hidden="true" />
      {t('user.copyId')}
    </button>
  );
}

function HeadFact({ label, under, children }: { label: string; under?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-0.5 bg-card px-4 py-3 sm:px-5">
      <dt className="text-xs leading-5 text-muted-foreground">{label}</dt>
      <dd className="grid min-w-0 text-[0.9375rem] leading-6 font-semibold break-words">
        {children}
        {under && <span className="text-xs leading-5 font-normal text-muted-foreground">{under}</span>}
      </dd>
    </div>
  );
}

/** The head while it is read: as tall as it will be, so nothing under it jumps. */
export function PersonHeadLoading() {
  return (
    <div className={CARD} aria-busy="true">
      <div className={TOP}>
        <Skeleton className="size-22 rounded-full max-sm:size-16" />
        <span className="grid flex-1 gap-3">
          <Skeleton className="h-7 w-44 max-w-full" />
          <Skeleton className="h-4 w-32" />
        </span>
      </div>
      <div className={STRIP}>
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="grid content-start gap-2 bg-card px-4 py-3.5 sm:px-5">
            <Skeleton className="h-3 w-12" />
            <Skeleton className="h-4 w-24" />
          </div>
        ))}
      </div>
    </div>
  );
}
