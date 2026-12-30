import type { AdminUserRef } from '@app/shared';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Avatar } from '@/components/UserRef';
import { useI18n } from '@/i18n/useI18n';
import { joinFacts } from '@/lib/format';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';

/**
 * Whose thing is under review: the face, the name (it leads to their page)
 * with a `mark` beside it, and what is known of them in one quiet line. No
 * numbers and no id: nobody is judged by those.
 */
export function PersonLine({
  user,
  age,
  facts,
  mark,
  end,
  size = 40,
  state,
  className,
}: {
  user: AdminUserRef;
  age?: number | null;
  facts: readonly (string | null | undefined | false)[];
  mark?: ReactNode;
  end?: ReactNode;
  size?: 36 | 40;
  state?: unknown;
  className?: string;
}) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const name = user.name ?? t('users.noName');
  const who = (
    <span className="min-w-0 truncate">
      <bdi>{name}</bdi>
      {age !== undefined && age !== null && <span className="font-medium">{t('queue.person.age', { age })}</span>}
    </span>
  );
  const known = facts.filter((fact): fact is string => typeof fact === 'string' && fact !== '');
  return (
    <div className={cn('flex min-w-0 items-center gap-3', className)}>
      <Avatar url={user.photoUrl} size={size} />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <p className="flex min-w-0 items-center gap-2 text-[0.9375rem] leading-6 font-semibold text-foreground">
          {can(me, 'users.read') ? (
            <Link to={`/users/${user.id}`} state={state} className="min-w-0 truncate rounded-sm hover:underline max-sm:-my-2 max-sm:py-2">
              {who}
            </Link>
          ) : (
            who
          )}
          {mark}
        </p>
        {known.length > 0 && <p className="truncate text-[0.8125rem] leading-5 text-muted-foreground">{joinFacts(known, locale)}</p>}
      </div>
      {end}
    </div>
  );
}
