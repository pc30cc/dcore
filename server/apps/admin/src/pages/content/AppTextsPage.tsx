import { appTextGroups, isLocale, type AdminAppText, type AppTextGroup, type Locale } from '@app/shared';
import { ChevronDown, Languages, Search, SearchX, X } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { NativeSelect } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { localeNames } from '@/i18n/localeNames';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { contentLocales, dirOf, lastChange, storeValues, textInUse, textKindOf, useAppTexts, type TextFilter } from '@/lib/content';
import { formatDateTime } from '@/lib/format';
import { useSearchHint } from '@/lib/searchHints';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { AppTextDialog } from './AppTextDialog';
import { EmptyCatalogue } from './CatalogParts';
import { TextBadges, TextValue } from './TextParts';

const isGroup = (value: string | null): value is AppTextGroup => value !== null && (appTextGroups as readonly string[]).includes(value);

/**
 * `/content/i18n`: every text of the app and of the server's messages in
 * one language, with the changes made here. The language, the search, the
 * area and "changed only" live in the address (texts are not personal
 * data), so a link from the audit log opens the text it names.
 */
export function AppTextsPage() {
  const { t, locale, dir } = useI18n();
  const hint = useSearchHint('appTexts');
  const id = useId();
  const { me } = useSession();
  const writer = can(me, 'content.write');
  const [params, setParams] = useSearchParams();
  const asked = params.get('locale');
  const filter: TextFilter = {
    locale: asked !== null && isLocale(asked) ? asked : locale,
    q: params.get('q')?.trim() ?? '',
    group: isGroup(params.get('group')) ? (params.get('group') as AppTextGroup) : '',
    changed: params.get('changed') === 'true',
  };
  const [draft, setDraft] = useState(filter.q);
  const [seenQ, setSeenQ] = useState(filter.q);
  if (seenQ !== filter.q) {
    // A search set from outside (a link, the back button) shows in the box.
    setSeenQ(filter.q);
    setDraft(filter.q);
  }
  const texts = useAppTexts(filter);
  const items = texts.data?.pages.flatMap((page) => page.items) ?? [];
  const [open, setOpen] = useState<AdminAppText | null>(null);

  function setFilter(patch: Partial<TextFilter>) {
    const next = { ...filter, ...patch };
    const query: Record<string, string> = { locale: next.locale };
    if (next.q) query['q'] = next.q;
    if (next.group) query['group'] = next.group;
    if (next.changed) query['changed'] = 'true';
    setParams(query, { replace: true });
  }

  function search(event: FormEvent) {
    event.preventDefault();
    setFilter({ q: draft.trim() });
  }

  const filtered = filter.q !== '' || filter.group !== '';

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader icon={Languages} title={t('content.texts.title')} description={t('content.texts.intro')} />
      <Card className="gap-0 overflow-hidden py-0">
        {/* One toolbar: the language as a segmented control at the start, the search (its button inside the field), then the area and "changed only". */}
        <div className="grid gap-3 border-b px-4 py-3 md:flex md:flex-wrap md:items-center">
          <Segmented<Locale>
            label={t('content.texts.language')}
            value={filter.locale}
            options={contentLocales}
            text={(code) => localeNames[code]}
            onChange={(code) => setFilter({ locale: code })}
            className="md:w-64"
          />
          <form role="search" className="relative min-w-0 md:min-w-64 md:flex-1" onSubmit={search}>
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input
              type="text"
              enterKeyHint="search"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                // An emptied box ends the search: the hint has the whole box again (no clear button).
                if (event.target.value === '' && filter.q) setFilter({ q: '' });
              }}
              placeholder={hint.placeholder}
              aria-label={hint.full}
              autoComplete="off"
              maxLength={100}
              className={cn('ps-9 max-sm:h-12', filter.q ? 'pe-28 max-sm:pe-36' : 'pe-20 max-sm:pe-28')}
            />
            <span className="absolute inset-y-1 end-1 flex items-center gap-0.5">
              {filter.q && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  aria-label={t('content.texts.searchClear')}
                  onClick={() => {
                    setDraft('');
                    setFilter({ q: '' });
                  }}
                >
                  <X aria-hidden="true" />
                </Button>
              )}
              <Button type="submit" variant="secondary" size="sm" className="h-7">
                {t('common.search')}
              </Button>
            </span>
          </form>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3 md:shrink-0 md:flex-nowrap">
            {/* The select fills its own box (the chevron sits at that box's end): the box is what is sized. A chosen area wears the brand's soft tint. */}
            <div className="w-full md:w-auto md:min-w-40">
              <NativeSelect
                aria-label={t('content.texts.area')}
                className={cn(filter.group && 'border-primary-line bg-primary-soft font-medium')}
                value={filter.group}
                onChange={(event) => setFilter({ group: isGroup(event.target.value) ? event.target.value : '' })}
              >
                <option value="">{t('content.texts.area.all')}</option>
                {appTextGroups.map((group) => (
                  <option key={group} value={group}>
                    {t(`textGroup.${group}` as MessageKey)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <span className="flex items-center gap-2">
              <Switch id={`${id}-changed`} checked={filter.changed} onCheckedChange={(changed) => setFilter({ changed })} dir={dir} />
              <label htmlFor={`${id}-changed`} className="text-sm font-medium whitespace-nowrap text-secondary-foreground">
                {t('content.texts.changedOnly')}
              </label>
            </span>
          </div>
        </div>
        {texts.isPending ? (
          <TableSkeleton rows={6} />
        ) : texts.isError && items.length === 0 ? (
          <div className="p-4">
            <LoadError error={texts.error} onRetry={() => void texts.refetch()} />
          </div>
        ) : items.length === 0 ? (
          <EmptyCatalogue icon={filter.changed && !filtered ? Languages : SearchX} text={filter.changed && !filtered ? t('content.texts.noChanges') : t('content.texts.empty')} />
        ) : (
          <TextTable rows={items} textLocale={filter.locale} onOpen={setOpen} />
        )}
        {texts.hasNextPage && (
          <div className="flex justify-center border-t px-4 py-3">
            <Button variant="outline" size="sm" onClick={() => void texts.fetchNextPage()} disabled={texts.isFetchingNextPage}>
              <ChevronDown aria-hidden="true" />
              {t('common.loadMore')}
            </Button>
          </div>
        )}
      </Card>
      {open && <AppTextDialog key={`${filter.locale}:${open.key}`} text={open} textLocale={filter.locale} writer={writer} onClose={() => setOpen(null)} />}
    </div>
  );
}

function TextTable({ rows, textLocale, onOpen }: { rows: readonly AdminAppText[]; textLocale: Locale; onOpen: (text: AdminAppText) => void }) {
  const { t, locale } = useI18n();
  return (
    <Table className="table-fixed">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t('content.texts.col.text')}</TableHead>
          <TableHead className="hidden w-2/5 md:table-cell">{t('content.texts.col.default')}</TableHead>
          <TableHead className="hidden w-52 lg:table-cell">{t('content.texts.col.changed')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((text) => {
          const shown = textInUse(text);
          const last = lastChange(text);
          return (
            <TableRow key={text.key} className="cursor-pointer" onClick={() => onOpen(text)}>
              <TableCell className="py-3.5 align-top whitespace-normal">
                <button
                  type="button"
                  className="grid w-full min-w-0 gap-1.5 rounded-md text-start"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpen(text);
                  }}
                >
                  <span lang={textLocale} dir={dirOf(textLocale)} className={cn('line-clamp-2 break-words text-foreground', text.override ? 'font-semibold' : 'font-medium')}>
                    {shown === null ? <span className="text-muted-foreground">{t('common.none')}</span> : <TextValue value={shown} kind={textKindOf(text)} />}
                  </span>
                  {storeValues(text).map(({ store, value }) => (
                    <span key={store} className="flex min-w-0 items-baseline gap-2 border-s-2 border-primary-line ps-2 text-sm">
                      <span className="shrink-0 text-xs font-medium text-muted-foreground">{t(`store.${store}` as MessageKey)}</span>
                      <span lang={textLocale} dir={dirOf(textLocale)} className="line-clamp-2 min-w-0 font-medium break-words text-foreground">
                        <TextValue value={value} kind={textKindOf(text)} />
                      </span>
                    </span>
                  ))}
                  <code dir="ltr" className="w-fit max-w-full truncate font-mono text-xs text-muted-foreground">
                    {text.key}
                  </code>
                  <TextBadges text={text} />
                </button>
              </TableCell>
              <TableCell className="hidden py-3.5 align-top whitespace-normal md:table-cell">
                {(text.override || storeValues(text).length > 0) && text.default !== null ? (
                  <span lang={textLocale} dir={dirOf(textLocale)} className="line-clamp-2 text-sm break-words text-secondary-foreground">
                    <TextValue value={text.default} kind={textKindOf(text)} />
                  </span>
                ) : (
                  <span className="text-muted-foreground">{t('common.none')}</span>
                )}
              </TableCell>
              <TableCell className="hidden py-3.5 align-top text-sm whitespace-normal lg:table-cell">
                {last ? (
                  <span className="grid gap-0.5">
                    <span className="text-secondary-foreground tabular-nums">{formatDateTime(last.updatedAt, locale)}</span>
                    {last.updatedBy && (
                      <bdi className="truncate text-xs text-muted-foreground" title={last.updatedBy.displayName}>
                        {last.updatedBy.displayName}
                      </bdi>
                    )}
                  </span>
                ) : (
                  <span className="text-muted-foreground">{t('common.none')}</span>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
