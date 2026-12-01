import { countryCodes, type CountryCode } from '@app/shared';
import { Globe2, Pencil, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { regionName } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Folded for a search: lower case, Persian ی/ک for Arabic ي/ك, no half-space or accents. */
function fold(text: string): string {
  return text
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/‌/g, ' ');
}

/**
 * Countries of an audience or a rule: the chosen ones as chips (each
 * removable), "every country" when none; a dialog lists every country by
 * its name in the panel's language, searchable by name or code.
 */
export function CountryPicker({
  id,
  label,
  value,
  onChange,
  disabled = false,
}: {
  id: string;
  label: string;
  value: readonly string[];
  onChange: (value: CountryCode[]) => void;
  disabled?: boolean;
}) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const named = useMemo(
    () => countryCodes.map((code) => ({ code, name: regionName(code, locale) })).sort((a, b) => a.name.localeCompare(b.name, locale)),
    [locale],
  );
  const chosen = named.filter((country) => value.includes(country.code));
  return (
    <div className="grid gap-2" role="group" aria-labelledby={`${id}-label`}>
      <span id={`${id}-label`} className="text-sm font-medium">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {chosen.length === 0 ? (
          <Badge variant="secondary">
            <Globe2 aria-hidden="true" />
            {t('campaign.countries.all')}
          </Badge>
        ) : (
          chosen.map((country) => (
            <Badge key={country.code} variant="default" className="gap-1 pe-1">
              {country.name}
              {!disabled && (
                <button
                  type="button"
                  className="grid size-4 place-items-center rounded-full hover:bg-primary/15"
                  aria-label={t('campaign.countries.remove', { name: country.name })}
                  onClick={() => onChange(value.filter((code) => code !== country.code) as CountryCode[])}
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              )}
            </Badge>
          ))
        )}
        {!disabled && (
          <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => setOpen(true)}>
            <Pencil aria-hidden="true" />
            {t('campaign.countries.choose')}
          </Button>
        )}
      </div>
      {open && <CountryDialog title={label} named={named} value={value} onClose={() => setOpen(false)} onChange={onChange} />}
    </div>
  );
}

function CountryDialog({
  title,
  named,
  value,
  onClose,
  onChange,
}: {
  title: string;
  named: readonly { code: CountryCode; name: string }[];
  value: readonly string[];
  onClose: () => void;
  onChange: (value: CountryCode[]) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([...value]);
  const shown = useMemo(() => {
    const q = fold(query.trim());
    return q === '' ? named : named.filter((country) => fold(country.name).includes(q) || country.code.toLowerCase() === q);
  }, [named, query]);
  const toggle = (code: string) => setPicked((current) => (current.includes(code) ? current.filter((c) => c !== code) : [...current, code]));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="grid-rows-[auto_auto_minmax(0,1fr)_auto]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{title}</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('campaign.countries.search')}
            aria-label={t('campaign.countries.search')}
            autoComplete="off"
            className="h-10 ps-9"
          />
        </div>
        <ul className="-mx-2 grid max-h-[min(22rem,50dvh)] content-start overflow-y-auto" aria-label={title}>
          {shown.map((country) => {
            const on = picked.includes(country.code);
            return (
              <li key={country.code}>
                <label className={cn('flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2 text-sm hover:bg-muted', on && 'font-medium')}>
                  <input type="checkbox" className="size-4 shrink-0 accent-primary" checked={on} onChange={() => toggle(country.code)} />
                  <span className="min-w-0 flex-1 truncate">{country.name}</span>
                  <span dir="ltr" className="font-mono text-xs text-muted-foreground">
                    {country.code}
                  </span>
                </label>
              </li>
            );
          })}
          {shown.length === 0 && <li className="px-2 py-6 text-center text-sm text-muted-foreground">{t('campaign.countries.none')}</li>}
        </ul>
        <DialogFooter className="items-center sm:justify-between">
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {picked.length === 0 ? t('campaign.countries.all') : t('campaign.countries.count', { count: picked.length })}
          </span>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button type="button" variant="ghost" onClick={() => setPicked([])} disabled={picked.length === 0}>
              {t('campaign.countries.clear')}
            </Button>
            <Button
              type="button"
              onClick={() => {
                onChange(named.filter((country) => picked.includes(country.code)).map((country) => country.code));
                onClose();
              }}
            >
              {t('campaign.countries.done')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

