import * as DialogPrimitive from '@radix-ui/react-dialog';
import { CornerDownLeft, Search } from 'lucide-react';
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router';
import { OVERLAY } from '@/components/ui/dialog';
import { Kbd } from '@/components/ui/kbd';
import { useI18n } from '@/i18n/useI18n';
import { useReturnFocus } from '@/lib/dialogFocus';
import { filterEntries, type PaletteEntry } from '@/lib/palette';
import { cn } from '@/lib/utils';

/**
 * Ctrl+K (⌘K on a Mac) from anywhere: a list of the sections this admin
 * may open, filtered as they type; the arrow keys move, Enter opens,
 * Escape closes (focus goes back where it was). A polite status says how
 * many sections the query leaves, or that none matches.
 */
export function CommandPalette({ open, onOpenChange, entries }: { open: boolean; onOpenChange: (open: boolean) => void; entries: readonly PaletteEntry[] }) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={OVERLAY} />
        {open && <PaletteBody entries={entries} close={() => onOpenChange(false)} />}
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** The search field suggests from the list below it. */
const AUTOCOMPLETE = 'list';

function PaletteBody({ entries, close }: { entries: readonly PaletteEntry[]; close: () => void }) {
  const { t, dir } = useI18n();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const optionId = (index: number) => `${listId}-${index}`;
  const list = useRef<HTMLUListElement>(null);
  const focus = useReturnFocus();

  const shown = useMemo(() => filterEntries(entries, query, (entry) => [t(entry.label), t(entry.group)]), [entries, query, t]);
  const current = Math.min(active, Math.max(0, shown.length - 1));

  const go = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    close();
    void navigate(`/${entry.path}`);
  };

  const move = (index: number) => {
    setActive(index);
    list.current?.children[index]?.scrollIntoView?.({ block: 'nearest' });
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
      className="fixed inset-x-4 top-[12vh] z-50 mx-auto grid max-h-[70dvh] max-w-lg grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-float data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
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
        <ul ref={list} id={listId} role="listbox" aria-label={t('nav.label')} hidden={shown.length === 0} className="p-2">
          {shown.map((entry, index) => {
            const Icon = entry.icon;
            return (
              <li
                key={entry.path}
                id={optionId(index)}
                role="option"
                aria-selected={index === current}
                onMouseMove={() => index !== current && setActive(index)}
                onClick={() => go(entry)}
                className={cn('flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-sm', index === current && 'bg-primary-soft text-primary')}
              >
                <Icon className={cn('size-[17px] shrink-0', index === current ? 'text-primary' : 'text-muted-foreground')} strokeWidth={1.75} aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate font-medium">{t(entry.label)}</span>
                {entry.spec !== undefined && <span className="rounded-full border px-2 text-[0.6875rem] text-muted-foreground">{t('nav.soon')}</span>}
                <span className={cn('shrink-0 text-xs', index === current ? 'text-primary' : 'text-muted-foreground')}>{t(entry.group)}</span>
              </li>
            );
          })}
        </ul>
        {/* Read out as the query changes: the count while sections match (for a screen reader only), the "no match" line when none does. */}
        <p role="status" className={shown.length === 0 ? 'px-3 py-8 text-center text-sm text-muted-foreground' : 'sr-only'}>
          {shown.length === 0 ? t('palette.empty', { query: query.trim() }) : t('palette.found', { count: shown.length })}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t bg-muted px-4 py-2.5 text-xs text-muted-foreground" aria-hidden="true">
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
