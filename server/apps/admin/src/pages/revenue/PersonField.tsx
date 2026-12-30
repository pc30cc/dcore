import type { AdminPerson } from '@app/shared';
import { ChevronRight, Search, SearchX } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Avatar } from '@/components/UserRef';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { joinFacts } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { searchPeople } from '@/lib/people';
import { problemText } from '@/lib/problemText';
import { useRecentPeople } from '@/lib/recentPeople';
import { usePeople } from '@/lib/search';
import { useSearchHint } from '@/lib/searchHints';
import { showToast } from '@/lib/toast';
import { cityName, personFacts } from '@/lib/who';

/**
 * Who something is for, found by a name or a number instead of an id. A
 * name is looked for while it is typed; a phone or an order only when it is
 * asked for, never letter by letter, because each such look is counted and
 * written down. With nothing typed: the people opened last.
 */
export function PersonField({ label, onFound }: { label: string; onFound: (person: AdminPerson) => void }) {
  const { t } = useI18n();
  const id = useId();
  const hint = useSearchHint('users');
  const [typed, setTyped] = useState('');
  const [asked, setAsked] = useState<{ people: AdminPerson[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const recent = useRecentPeople(typed === '');
  const named = usePeople(typed, asked === null);
  const people: readonly AdminPerson[] = asked?.people ?? (typed === '' ? recent : named);

  async function look(event: FormEvent) {
    event.preventDefault();
    if (busy || typed.trim() === '') return;
    setBusy(true);
    try {
      // The handset's own search stays on the people's page: here one person is wanted.
      const found = await searchPeople(typed, 'person', false);
      const [only] = found;
      if (only && found.length === 1) onFound(only);
      else setAsked({ people: found });
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form role="search" onSubmit={(event) => void look(event)} className="grid grid-cols-1 gap-4" noValidate>
      <label htmlFor={`${id}-who`} className="sr-only">
        {label}
      </label>
      <div className="relative">
        <Search className="pointer-events-none absolute start-4 top-1/2 size-[18px] -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          id={`${id}-who`}
          type="text"
          enterKeyHint="search"
          autoComplete="off"
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setAsked(null);
          }}
          placeholder={hint.placeholder}
          {...hint.description}
          className="h-12 rounded-full ps-11 pe-24 text-ellipsis max-sm:h-13"
        />
        <Button type="submit" variant="secondary" className="absolute inset-y-1.5 end-1.5 h-9 rounded-full px-4 max-sm:h-10" disabled={busy || typed.trim() === ''}>
          {t('common.search')}
        </Button>
      </div>
      {people.length > 0 ? (
        <section aria-label={t(typed === '' ? 'people.recent' : 'users.title')} className="grid gap-1.5">
          {typed === '' && <h3 className="text-[0.8125rem] font-medium text-muted-foreground">{t('people.recent')}</h3>}
          <ul className="-mx-2 grid max-h-[19rem] overflow-y-auto">
            {people.map((person) => (
              <li key={person.id} className="grid">
                <PersonRow person={person} onClick={() => onFound(person)} />
              </li>
            ))}
          </ul>
        </section>
      ) : (
        asked && <EmptyState compact icon={SearchX} title={t('users.noMatch')} />
      )}
    </form>
  );
}

function PersonRow({ person, onClick }: { person: AdminPerson; onClick: () => void }) {
  const { t, locale } = useI18n();
  const place = cityName(person.city, locale);
  return (
    <button type="button" onClick={onClick} className="flex min-h-15 items-center gap-3.5 rounded-xl px-2 py-2 text-start transition-colors duration-160 ease-standard hover:bg-accent">
      <Avatar url={person.photoUrl} size={44} />
      <span className="grid min-w-0 flex-1">
        <span dir="auto" className="truncate text-[0.9375rem] leading-6 font-semibold">
          {person.name ?? t('users.noName')}
        </span>
        <span className="truncate text-[0.8125rem] leading-[1.6] text-muted-foreground">{joinFacts([...personFacts(person, t), ...(place ? [place] : [])], locale)}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden="true" />
    </button>
  );
}
