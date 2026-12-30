import type { AdminPerson } from '@app/shared';
import { BadgeCheck, ChevronRight, FlaskConical } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { Avatar } from '@/components/UserRef';
import { Badge } from '@/components/ui/badge';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { BULK_USERS_MAX, type Chosen } from '@/lib/bulk';
import { factSeparator, joinFacts } from '@/lib/format';
import { useListKeys } from '@/lib/listKeys';
import { listState } from '@/lib/listState';
import { planName, type FoundPerson } from '@/lib/people';
import { useNow } from '@/lib/support';
import { cn } from '@/lib/utils';
import { lastVisit, since } from '@/lib/when';
import { cityName, personFacts } from '@/lib/who';
import { StandingWord } from './parts';

export type PeopleRow = AdminPerson & Partial<Pick<FoundPerson, 'matchedBy' | 'device'>>;

/** The columns of a wide page: who, where they live, their plan, when they were last here, their standing. */
const COLUMNS = 'md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_8.5rem_8rem_8.5rem_1rem]';

export interface PeopleChoice {
  chosen: Chosen;
  toggle: (person: AdminPerson, on: boolean) => void;
}

/**
 * People, a row each: the face, the name, how old and woman or man, their
 * city, their plan, when they were last here and how they stand. A row
 * opens the person; while several are being chosen (`choice`) the whole row
 * is their box instead. On a phone the row is a card: the face and the
 * words beside it, the plan and the last visit at its end.
 */
export function PeopleList({ rows, choice, label }: { rows: readonly PeopleRow[]; choice: PeopleChoice | null; label: string }) {
  const { t } = useI18n();
  // The person's page goes back to this list as it is now.
  const state = listState(useLocation().search);
  const { rowProps } = useListKeys({ items: rows, enabled: choice === null });
  const now = useNow();
  const heading = 'text-xs font-medium text-muted-foreground';
  return (
    <>
      <div aria-hidden="true" className={cn('hidden min-h-10 items-center gap-x-4 border-b bg-muted/40 px-5 md:grid', COLUMNS)}>
        <span className={cn(heading, choice && 'ps-9')}>{t('users.col.person')}</span>
        <span className={heading}>{t('users.col.city')}</span>
        <span className={heading}>{t('users.col.plan')}</span>
        <span className={heading}>{t('users.col.lastActive')}</span>
        <span className={heading}>{t('users.col.status')}</span>
      </div>
      <ul aria-label={label} className="divide-y">
        {rows.map((person, index) => {
          const on = choice?.chosen.has(person.id) ?? false;
          const full = choice !== null && !on && choice.chosen.size >= BULK_USERS_MAX;
          const row = cn('grid min-h-17 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-2.5 transition-colors duration-160 ease-standard hover:bg-accent sm:px-5 md:min-h-16', COLUMNS);
          return (
            // The tint says where J and K are; while people are chosen it says who is, and nothing else.
            <li key={person.id} {...rowProps(index)} className={cn(!choice && 'data-active:bg-primary-soft')}>
              {choice ? (
                <label className={cn(row, 'cursor-pointer select-none', on && 'bg-primary-soft hover:bg-primary-soft', full && 'cursor-default opacity-50')}>
                  <RowBody
                    person={person}
                    now={now}
                    box={
                      <input
                        type="checkbox"
                        aria-label={t('users.bulk.choose', { name: person.name ?? t('users.noName') })}
                        className="size-5 shrink-0 accent-primary"
                        checked={on}
                        disabled={full}
                        onChange={(event) => choice.toggle(person, event.target.checked)}
                      />
                    }
                  />
                </label>
              ) : (
                <Link to={`/users/${person.id}`} state={state} className={row}>
                  <RowBody person={person} now={now} />
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function RowBody({ person, now, box }: { person: PeopleRow; now: number; box?: React.ReactNode }) {
  const { t, locale } = useI18n();
  const facts = personFacts(person, t);
  const place = cityName(person.city, locale);
  const found = person.device
    ? t('users.deviceUsed', { when: since(person.device.lastUsedAt, now, t) })
    : person.matchedBy && person.matchedBy !== 'name'
      ? t(`users.match.${person.matchedBy}` as MessageKey)
      : null;
  return (
    <>
      <span className="flex min-w-0 items-center gap-3.5">
        {box}
        <Avatar url={person.photoUrl} size={44} />
        <span className="grid min-w-0">
          <span className="flex min-w-0 items-center gap-1.5">
            <span dir="auto" title={person.name ?? undefined} className={cn('truncate text-[0.9375rem] leading-6 font-semibold', !person.name && 'font-medium text-muted-foreground')}>
              {person.name ?? t('users.noName')}
            </span>
            {person.verified && <BadgeCheck role="img" aria-label={t('user.badge.verified')} className="size-4 shrink-0 text-primary" />}
            {person.test && <FlaskConical role="img" aria-label={t('user.badge.test')} className="size-3.5 shrink-0 text-muted-foreground" />}
          </span>
          {/* On a phone a second line, where a long state beside it leaves no room for the city. */}
          <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground max-md:line-clamp-2 md:truncate">
            {joinFacts(facts, locale)}
            {place && (
              <span className="md:hidden">
                {facts.length > 0 && factSeparator(locale)}
                {place}
              </span>
            )}
          </span>
          {found && <span className="truncate text-xs leading-5 text-primary">{found}</span>}
        </span>
      </span>
      <span className="truncate text-sm text-secondary-foreground max-md:hidden">{place ?? t('common.none')}</span>
      <span className="grid justify-items-end gap-1.5 md:contents">
        <span className={cn('min-w-0', !person.plan && 'max-md:hidden')}>
          {person.plan ? <Badge className="max-w-full">{planName(person.plan, locale)}</Badge> : <span className="text-[0.8125rem] text-muted-foreground">{t('users.noPlan')}</span>}
        </span>
        <span className="text-[0.8125rem] whitespace-nowrap text-muted-foreground max-md:order-first md:text-sm md:text-secondary-foreground">{lastVisit(person, now, t)}</span>
        <StandingWord person={person} className={cn(person.status === 'active' && !person.shadowbanned && 'max-md:hidden')} />
      </span>
      {/* A press on a row with a box opens nobody: its place stays empty. */}
      {!box && <ChevronRight className="size-4 text-muted-foreground max-md:hidden rtl:-scale-x-100" aria-hidden="true" />}
    </>
  );
}
