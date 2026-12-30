import { Check, ChevronDown, Flag, Gem, Heart, MapPin, Search, SlidersHorizontal, Sparkles, X, type LucideIcon } from 'lucide-react';
import { useDeferredValue, useState, type ComponentProps } from 'react';
import { LoadError } from '@/components/QueryState';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { focusContent } from '@/lib/dialogFocus';
import { formatNumber } from '@/lib/format';
import { foldText } from '@/lib/palette';
import { cityName, genderPlural, isEverybody, partWord, usePeopleCities, type PeoplePart, type PeopleView } from '@/lib/people';
import { cn } from '@/lib/utils';
import type { AdminUserFilter } from '@app/shared';

const PART_ICON: Readonly<Record<PeoplePart, LucideIcon>> = { new: Sparkles, plan: Gem, unliked: Heart, complaint: Flag };

/** A chip: pressed, it wears the page's ink, as an open place of the control centre does. */
function Chip({ on, icon: Icon, opens = false, className, children, ...props }: ComponentProps<'button'> & { on: boolean; icon?: LucideIcon; opens?: boolean }) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex h-9.5 shrink-0 items-center gap-2 rounded-full border px-3.5 text-[0.84375rem] font-medium whitespace-nowrap transition-colors duration-160 ease-standard disabled:opacity-50 max-sm:h-10.5',
        on ? 'border-transparent bg-foreground text-background' : 'bg-card text-secondary-foreground hover:border-border-strong hover:text-foreground',
        className,
      )}
      {...props}
    >
      {Icon && <Icon className="size-4" strokeWidth={1.9} aria-hidden="true" />}
      {children}
      {opens && <ChevronDown className="-me-1 size-3.5 opacity-70" aria-hidden="true" />}
    </button>
  );
}

/**
 * A chip for each part of a view: a city, women or men, who came this week,
 * who pays, whom nobody has liked yet, whom somebody complained about. As
 * many at once as one likes.
 */
export function ViewChips({ view, parts, onChange, disabled = false }: { view: PeopleView; parts: readonly PeoplePart[]; onChange: (view: PeopleView) => void; disabled?: boolean }) {
  const { t, locale } = useI18n();
  const [choosing, setChoosing] = useState(false);
  const cities = usePeopleCities(view.city !== undefined || choosing);
  const city = cityName(cities.data?.items.find((it) => it.id === view.city)?.name, locale);
  const genders = view.gender === 'nonbinary' ? (['woman', 'man', 'nonbinary'] as const) : (['woman', 'man'] as const);
  return (
    <>
      <Chip on={view.city !== undefined} icon={MapPin} opens disabled={disabled} aria-haspopup="dialog" onClick={() => setChoosing(true)}>
        {city ?? t('users.chip.city')}
      </Chip>
      {genders.map((gender) => (
        <Chip key={gender} on={view.gender === gender} disabled={disabled} aria-pressed={view.gender === gender} onClick={() => onChange(view.gender === gender ? without(view, 'gender') : { ...view, gender })}>
          {t(genderPlural[gender])}
        </Chip>
      ))}
      {parts.map((part) => (
        <Chip key={part} on={view[part] === true} icon={PART_ICON[part]} disabled={disabled} aria-pressed={view[part] === true} onClick={() => onChange(view[part] ? without(view, part) : { ...view, [part]: true })}>
          {t(partWord[part])}
        </Chip>
      ))}
      <CityPicker
        open={choosing}
        onOpenChange={setChoosing}
        chosen={view.city}
        onChoose={(id) => {
          setChoosing(false);
          onChange(id === null ? without(view, 'city') : { ...view, city: id });
        }}
      />
    </>
  );
}

const without = (view: PeopleView, key: keyof PeopleView): PeopleView => Object.fromEntries(Object.entries(view).filter(([name]) => name !== key));

/** What the list is narrowed to: its chips in a strip that stays at the head of the page, the state of the account last. */
export function PeopleChips({ view, parts, states, onChange, disabled }: { view: PeopleView; parts: readonly PeoplePart[]; states: readonly AdminUserFilter[]; onChange: (view: PeopleView) => void; disabled: boolean }) {
  const { t, dir } = useI18n();
  return (
    <div className="sticky top-(--shell-head) z-20 -mx-4 bg-background/92 py-2 backdrop-blur-md sm:-mx-6 lg:-mx-10">
      <div role="group" aria-label={t('users.chips')} className="flex gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:px-6 lg:px-10">
        {!isEverybody(view) && (
          <Chip on={false} disabled={disabled} onClick={() => onChange({})} aria-label={t('users.chips.clear')} title={t('users.chips.clear')} className="w-9.5 justify-center px-0 max-sm:w-10.5">
            <X className="size-4" aria-hidden="true" />
          </Chip>
        )}
        <ViewChips view={view} parts={parts} onChange={onChange} disabled={disabled} />
        <DropdownMenu dir={dir}>
          <DropdownMenuTrigger asChild disabled={disabled}>
            <Chip on={view.filter !== undefined} icon={SlidersHorizontal} opens>
              {view.filter ? t(`users.filter.${view.filter}` as MessageKey) : t('users.chip.standing')}
            </Chip>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {states.map((state) => (
              <DropdownMenuCheckboxItem key={state} checked={view.filter === state} onCheckedChange={(on) => onChange(on ? { ...view, filter: state } : without(view, 'filter'))}>
                {t(`users.filter.${state}` as MessageKey)}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

/** The cities people live in, the fullest first, found by a few letters in any of the panel's languages. */
export function CityPicker({ open, onOpenChange, chosen, onChoose }: { open: boolean; onOpenChange: (open: boolean) => void; chosen: number | undefined; onChoose: (id: number | null) => void }) {
  const { t, locale } = useI18n();
  const cities = usePeopleCities(open);
  const [text, setText] = useState('');
  const wanted = useDeferredValue(foldText(text));
  const shown = (cities.data?.items ?? []).filter((city) => wanted === '' || Object.values(city.name).some((name) => foldText(name ?? '').includes(wanted)));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setText('');
        onOpenChange(next);
      }}
    >
      {/* The list has the focus, not the field: on a phone the keyboard would hide the cities one can simply tap. */}
      <DialogContent aria-describedby={undefined} onOpenAutoFocus={focusContent} className="grid-rows-[auto_auto_minmax(0,1fr)] gap-4 overflow-hidden outline-none max-sm:h-[80dvh] sm:h-[34rem] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('users.city.title')}</DialogTitle>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={text} onChange={(event) => setText(event.target.value)} aria-label={t('users.city.search')} placeholder={t('users.city.search')} autoComplete="off" enterKeyHint="search" className="h-10 rounded-full ps-10 max-sm:h-12" />
        </div>
        <div className="-mx-6 overflow-y-auto border-t px-3">
          {cities.isPending ? (
            <div className="grid gap-1 py-2" aria-busy="true">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-11 rounded-lg" />
              ))}
            </div>
          ) : cities.isError ? (
            <div className="p-3">
              <LoadError error={cities.error} onRetry={() => void cities.refetch()} />
            </div>
          ) : shown.length === 0 ? (
            <EmptyState compact icon={MapPin} title={t('users.city.none')} />
          ) : (
            <ul className="grid py-2">
              {chosen !== undefined && wanted === '' && (
                <li className="grid">
                  <CityRow name={t('users.city.all')} on={false} onClick={() => onChoose(null)} />
                </li>
              )}
              {shown.map((city) => (
                <li key={city.id} className="grid">
                  <CityRow name={cityName(city.name, locale) ?? ''} count={t('users.city.people', { count: formatNumber(city.people, locale) })} on={city.id === chosen} onClick={() => onChoose(city.id)} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CityRow({ name, count, on, onClick }: { name: string; count?: string; on: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={cn('flex min-h-11 items-center gap-3 rounded-lg px-3 text-start text-[0.9375rem] transition-colors duration-160 ease-standard hover:bg-accent max-sm:min-h-12', on && 'bg-primary-soft font-semibold text-primary')}>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {count !== undefined && <span className={cn('shrink-0 text-[0.8125rem]', on ? 'text-primary' : 'text-muted-foreground')}>{count}</span>}
      {on && <Check className="size-4 shrink-0" aria-hidden="true" />}
    </button>
  );
}
