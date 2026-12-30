import * as DialogPrimitive from '@radix-ui/react-dialog';
import { CornerDownLeft, Search, UserSearch } from 'lucide-react';
import { Fragment, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router';
import { controlIcons } from '@/components/control/icons';
import { Avatar } from '@/components/UserRef';
import { IconChip } from '@/components/ui/icon-chip';
import { OVERLAY } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { useI18n } from '@/i18n/useI18n';
import { useReturnFocus } from '@/lib/dialogFocus';
import { joinFacts } from '@/lib/format';
import { useRecentPeople } from '@/lib/recentPeople';
import { entriesOf, find, usePeople, type Found } from '@/lib/search';
import type { Place } from '@/lib/sections';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { cityName, personFacts } from '@/lib/who';

/**
 * Ctrl+K (⌘K on a Mac) from anywhere, or the search in the top bar: one
 * field that finds a page, a control of the app or a person, by the words
 * people use for them; before a word is typed, the people opened last and
 * every page. The arrow keys move, Enter opens, Escape closes (focus goes
 * back where it was). A polite status says how many were found.
 */
export function CommandPalette({ open, onOpenChange, places }: { open: boolean; onOpenChange: (open: boolean) => void; places: readonly Place[] }) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={OVERLAY} />
        {open && <PaletteBody places={places} close={() => onOpenChange(false)} />}
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** The search field suggests from the list below it. */
const AUTOCOMPLETE = 'list';

/** With words typed, this many answers: the best are first, and a longer word narrows them. */
const MOST = 12;

function PaletteBody({ places, close }: { places: readonly Place[]; close: () => void }) {
  const { t, dir } = useI18n();
  const { me } = useSession();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const optionId = (index: number) => `${listId}-${index}`;
  const list = useRef<HTMLUListElement>(null);
  const focus = useReturnFocus();

  const readsPeople = can(me, 'users.read');
  const typed = query.trim();
  const entries = useMemo(() => entriesOf(places, t, can(me, 'config.read'), can(me, 'config.write')), [places, t, me]);
  const people = usePeople(query, readsPeople);
  const recent = useRecentPeople(readsPeople && typed === '');
  const shown = useMemo<Found[]>(() => {
    const known = find(entries, query);
    if (typed === '') return [...recent.map((user): Found => ({ kind: 'person', key: `person-${user.id}`, user: { ...user, matchedBy: 'id' } })), ...known];
    return [
      ...known.slice(0, MOST),
      ...people.map((user): Found => ({ kind: 'person', key: `person-${user.id}`, user })),
      ...(readsPeople ? [{ kind: 'people', key: 'people', query: typed } as const] : []),
    ];
  }, [entries, query, typed, people, recent, readsPeople]);
  // The way to the people's page is not something found.
  const found = shown.filter((it) => it.kind !== 'people').length;
  // A number (a phone, an order) is looked for on the people's page alone: nobody has looked yet, so it is not said to match nothing.
  const unasked = found === 0 && readsPeople && /\p{N}/u.test(typed);
  const current = Math.min(active, Math.max(0, shown.length - 1));

  const go = (it: Found | undefined) => {
    if (!it) return;
    close();
    if (it.kind === 'page') void navigate(`/${it.section.path}`);
    else if (it.kind === 'control') void navigate(it.to);
    else if (it.kind === 'person') void navigate(`/users/${it.user.id}`);
    // The words go with the visit, never in the address: they may be a phone number.
    else void navigate('/users', { state: { search: it.query } });
  };

  const move = (index: number) => {
    setActive(index);
    list.current?.querySelectorAll('[role="option"]')[index]?.scrollIntoView?.({ block: 'nearest' });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (shown.length === 0) return;
    const last = shown.length - 1;
    if (event.key === 'ArrowDown') move(current === last ? 0 : current + 1);
    else if (event.key === 'ArrowUp') move(current === 0 ? last : current - 1);
    else if (event.key === 'Home' && event.ctrlKey) move(0);
    else if (event.key === 'End' && event.ctrlKey) move(last);
    else if (event.key === 'Enter') go(shown[current]);
    else return;
    event.preventDefault();
  };

  return (
    <DialogPrimitive.Content
      data-shell-overlay=""
      dir={dir}
      aria-describedby={undefined}
      {...focus}
      className="fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-50 mx-auto grid max-h-[min(70dvh,36rem)] max-w-xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-float data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 sm:top-[12vh]"
    >
      <DialogPrimitive.Title className="sr-only">{t('palette.title')}</DialogPrimitive.Title>
      <div className="flex items-center gap-3 border-b px-4">
        <Search className="size-[18px] shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          data-quiet-focus=""
          role="combobox"
          aria-expanded={shown.length > 0}
          aria-controls={listId}
          aria-autocomplete={AUTOCOMPLETE}
          aria-activedescendant={shown.length > 0 ? optionId(current) : undefined}
          aria-label={t('palette.title')}
          placeholder={t('palette.placeholder')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          className="h-14 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div className="overflow-y-auto">
        {/* Read out as the query changes: the count while something matches (for a screen reader only), the "nothing" line when nothing does. */}
        <p role="status" className={found === 0 && !unasked ? 'px-4 pt-5 pb-2 text-sm text-muted-foreground' : 'sr-only'}>
          {unasked ? null : found === 0 ? t('palette.empty', { query: typed }) : t('palette.found', { count: found })}
        </p>
        <ul ref={list} id={listId} role="listbox" aria-label={t('palette.title')} hidden={shown.length === 0} className="p-2">
          {shown.map((it, index) => (
            <Fragment key={it.key}>
              {recent.length > 0 && (index === 0 || index === recent.length) && (
                <li role="presentation" aria-hidden="true" className={cn('px-2.5 pb-1 text-xs font-medium text-muted-foreground', index === 0 ? 'pt-1' : 'mt-2 border-t pt-3')}>
                  {t(index === 0 ? 'people.recent' : 'palette.pages')}
                </li>
              )}
              <li
                id={optionId(index)}
                role="option"
                aria-selected={index === current}
                onMouseMove={() => index !== current && setActive(index)}
                onClick={() => go(it)}
                className={cn('flex min-h-12 cursor-pointer items-center gap-3 rounded-lg px-2.5 py-1.5 text-sm', index === current && 'bg-primary-soft')}
              >
                <Row found={it} />
              </li>
            </Fragment>
          ))}
        </ul>
      </div>
      <div className="hidden flex-wrap items-center gap-x-4 gap-y-1 border-t bg-muted px-4 py-2.5 text-xs text-muted-foreground sm:flex" aria-hidden="true">
        <span className="inline-flex items-center gap-1.5">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd>
          {t('palette.keys.move')}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Kbd>
            <CornerDownLeft className="size-3" />
          </Kbd>
          {t('palette.keys.open')}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Kbd>Esc</Kbd>
          {t('palette.keys.close')}
        </span>
      </div>
    </DialogPrimitive.Content>
  );
}

/** An answer: its picture, its name, and where it is. */
function Row({ found }: { found: Found }) {
  const { t, locale } = useI18n();
  const name = 'min-w-0 flex-1 truncate font-medium text-foreground';
  const where = 'max-w-[45%] shrink-0 truncate text-xs text-muted-foreground';
  switch (found.kind) {
    case 'page':
      return (
        <>
          <IconChip icon={found.section.icon} size="sm" />
          <span className={name}>{found.name}</span>
          {found.under !== '' && <span className={where}>{found.under}</span>}
        </>
      );
    case 'control':
      return (
        <>
          <IconChip icon={controlIcons[found.id]} tone="violet" size="sm" />
          <span className={name}>{found.name}</span>
          <span className={where}>{joinFacts([t('search.kind.control'), found.under], locale)}</span>
        </>
      );
    case 'person': {
      const city = cityName(found.user.city, locale);
      return (
        <>
          <Avatar url={found.user.photoUrl} size={32} />
          <span dir="auto" className={cn(name, 'text-start')}>
            {found.user.name ?? t('users.noName')}
          </span>
          {/* Which of those with the same name. */}
          <span className={where}>{joinFacts([...personFacts(found.user, t), ...(city ? [city] : [])], locale) || t('search.kind.person')}</span>
        </>
      );
    }
    case 'people':
      return (
        <>
          <IconChip icon={UserSearch} size="sm" />
          <span className={name}>{t('search.people', { query: found.query })}</span>
        </>
      );
  }
}
