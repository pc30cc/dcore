import { EXPLORE_COLLECTIONS_MAX, EXPLORE_COLLECTION_OPTIONS_MAX, EXPLORE_LABEL_MAX, type AdminConfigItem, type AdminField, type AppConfig } from '@app/shared';
import { ArrowDown, ArrowUp, CalendarRange, Info, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { DayField } from '@/components/form/DayField';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/select';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { appKeys, COLLECTIONS_KEY, EXPLORE_KEY, latestChange, putConfig, storeConfigItem, useExploreCollections } from '@/lib/appSettings';
import { contentName, moved, textsOf, useFields } from '@/lib/content';
import { collectionsFormOf, collectionsOf, collectionsProblem, eligibleFields, hasCollectionTab, thisWeek, type CollectionForm } from '@/lib/exploreCollections';
import { fullDay } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { fieldText, problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { SettingsCard } from '../app/SettingsCard';
import { LocalizedInputs, SwitchRow } from './CatalogParts';

type Collections = AppConfig['explore.collections'];

const sameList = (a: Collections, b: Collections) => JSON.stringify(a) === JSON.stringify(b);

/**
 * `/content/collections`: Explore's weekly collections (`explore.collections`),
 * in order, each made from a choice field of the catalogue and some of its
 * options, with an optional window of days; this week's one at the top, as
 * the app gets it. Saved whole with the version read.
 */
export function CollectionsPage() {
  const { t } = useI18n();
  const config = useExploreCollections();
  const fields = useFields();
  const item = config.data?.items.find((held) => held.key === COLLECTIONS_KEY);
  const tabs = config.data?.items.find((held) => held.key === EXPLORE_KEY);
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader icon={Sparkles} title={t('collections.title')} description={t('collections.intro')} />
      {config.isPending || fields.isPending ? (
        <Card className="gap-0 overflow-hidden py-0">
          <TableSkeleton />
        </Card>
      ) : config.isError || fields.isError || !item ? (
        <LoadError error={config.error ?? fields.error} onRetry={() => void (config.isError ? config.refetch() : fields.refetch())} />
      ) : (
        <>
          <WeekNotice list={item.value as Collections} tabs={tabs?.value as AppConfig['explore.tabs'] | undefined} />
          <CollectionsCard key={item.version} item={item} fields={fields.data.items} />
        </>
      )}
    </div>
  );
}

/** "This week: <name> until <day>", from the stored list; a word when no Explore tab shows collections. */
function WeekNotice({ list, tabs }: { list: Collections; tabs: AppConfig['explore.tabs'] | undefined }) {
  const { t, locale } = useI18n();
  const week = thisWeek(list);
  return (
    <div className="grid gap-3">
      <Alert>
        <CalendarRange aria-hidden="true" />
        <AlertDescription>
          {week
            ? t('collections.week', { name: contentName(week.collection.label, locale, week.collection.id), day: fullDay(week.lastDay, locale) })
            : t('collections.week.none')}
        </AlertDescription>
      </Alert>
      {!hasCollectionTab(tabs) && (
        <Alert>
          <Info aria-hidden="true" />
          <AlertDescription>{t('collections.noTab')}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}

function CollectionsCard({ item, fields }: { item: AdminConfigItem; fields: readonly AdminField[] }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const id = useId();
  const stored = item.value as Collections;
  const [form, setForm] = useState<CollectionForm[]>(() => collectionsFormOf(stored));
  const [notice, setNoticeState] = useState<Wording | null>(null);
  // A wording may be a function: never read as React's state updater.
  const setNotice = (next: Wording | null) => setNoticeState(() => next);
  const [saving, setSaving] = useState(false);
  const writable = item.write !== null && can(me, item.write);
  const value = collectionsOf(form);
  const dirty = !sameList(value, collectionsOf(collectionsFormOf(stored)));
  const eligible = eligibleFields(fields);
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const current = thisWeek(stored)?.collection.id;

  const nameOf = (c: CollectionForm) => contentName(textsOf(c.label), locale, c.id.trim() || t('common.none'));
  const fieldName = (field: AdminField) => contentName(field.labels, locale, field.key);

  function change(index: number, patch: Partial<CollectionForm>) {
    setForm(form.map((c, i) => (i === index ? { ...c, ...patch } : c)));
    setNotice(null);
  }

  async function submit() {
    const problem = collectionsProblem(form, fields);
    if (problem) {
      const name = nameOf(form[problem.index]!);
      setNotice((t) => t(problem.key, { name }));
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const saved = await putConfig(COLLECTIONS_KEY, value, item.version);
      storeConfigItem(saved);
      showToast((t) => t('common.saved'));
    } catch (error) {
      const failure = asApiError(error);
      const issue = failure.code === 'field_invalid' ? failure.errors[0] : undefined;
      const at = issue ? /^\/value\/(\d+)(\/|$)/.exec(issue.pointer) : null;
      const row = at ? form[Number(at[1])] : undefined;
      if (failure.code === 'conflict' && failure.reason === 'settings_changed') {
        showToast((t) => t('settings.conflict'), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: appKeys.collections });
      } else if (issue && row) {
        const name = nameOf(row);
        setNotice((t, lang) => t('collections.problem.at', { name, problem: fieldText(issue.code, t, issue.pointer) ?? problemText(failure, t, lang) }));
      } else {
        setNotice((t, lang) => problemText(failure, t, lang));
      }
    } finally {
      setSaving(false);
    }
  }

  function add() {
    const taken = new Set(form.map((c) => c.id.trim()));
    let n = form.length + 1;
    while (taken.has(`collection_${String(n)}`)) n += 1;
    setForm([
      ...form,
      {
        key: `new-${String(n)}-${String(form.length)}`,
        id: `collection_${String(n)}`,
        enabled: false,
        label: { fa: '', en: '', tr: '' },
        field: eligible[0]?.key ?? '',
        options: [],
        from: '',
        until: '',
        saved: false,
      },
    ]);
    setNotice(null);
  }

  return (
    <SettingsCard
      icon={Sparkles}
      title={t('collections.list')}
      badges={<Badge variant="secondary">{t('collections.count', { count: form.length, max: EXPLORE_COLLECTIONS_MAX })}</Badge>}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice}
      changed={latestChange([item])}
      onSubmit={() => void submit()}
      onDiscard={() => {
        setForm(collectionsFormOf(stored));
        setNotice(null);
      }}
    >
      {form.length === 0 && <p className="text-sm text-muted-foreground">{t('collections.empty')}</p>}
      {form.length > 0 && eligible.length === 0 && <p className="text-sm text-muted-foreground">{t('collections.noFields')}</p>}
      <ol className="grid gap-4">
        {form.map((c, index) => {
          const rowId = `${id}-${String(index)}`;
          const name = nameOf(c);
          const field = byKey.get(c.field);
          const offered = field ? field.options.filter((option) => option.active || c.options.includes(option.id)) : [];
          const fieldUsable = eligible.some((f) => f.key === c.field);
          return (
            <li key={c.key} className="grid gap-4 rounded-lg border p-4" aria-label={name}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
                {c.saved && c.id === current && <Badge>{t('collections.current')}</Badge>}
                {!c.enabled && <Badge variant="muted">{t('collections.off')}</Badge>}
                {(c.from || c.until) && <Badge variant="outline">{t('collections.windowed')}</Badge>}
                {writable && (
                  <span className="flex gap-1">
                    <Button type="button" variant="ghost" size="icon" disabled={index === 0} aria-label={t('content.order.up', { name })} onClick={() => setForm(moved(form, index, -1))}>
                      <ArrowUp aria-hidden="true" />
                    </Button>
                    <Button type="button" variant="ghost" size="icon" disabled={index === form.length - 1} aria-label={t('content.order.down', { name })} onClick={() => setForm(moved(form, index, 1))}>
                      <ArrowDown aria-hidden="true" />
                    </Button>
                    <Button type="button" variant="ghost" size="icon" aria-label={t('collections.remove', { name })} onClick={() => setForm(form.filter((_, i) => i !== index))}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </span>
                )}
              </div>
              <SwitchRow id={`${rowId}-on`} label={t('collections.enabled')} checked={c.enabled} disabled={!writable} onCheckedChange={(on) => change(index, { enabled: on })} />
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor={`${rowId}-id`}>{t('collections.id')}</Label>
                  {/* A saved collection keeps its id: the lists built for it are named by it. */}
                  <Input id={`${rowId}-id`} dir="ltr" value={c.id} readOnly={c.saved || !writable} maxLength={24} autoComplete="off" onChange={(event) => change(index, { id: event.target.value })} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${rowId}-field`}>{t('collections.field')}</Label>
                  <NativeSelect id={`${rowId}-field`} value={c.field} disabled={!writable} onChange={(event) => change(index, { field: event.target.value, options: [] })}>
                    {!field && <option value={c.field}>{c.field ? t('collections.field.unknown', { key: c.field }) : t('collections.field.choose')}</option>}
                    {field && !fieldUsable && <option value={field.key}>{t('collections.field.unfit', { name: fieldName(field) })}</option>}
                    {eligible.map((f) => (
                      <option key={f.key} value={f.key}>
                        {fieldName(f)}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              </div>
              <div className="grid gap-1.5">
                <span id={`${rowId}-options`} className="text-sm font-medium">
                  {t('collections.options', { max: EXPLORE_COLLECTION_OPTIONS_MAX })}
                </span>
                {offered.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('collections.options.none')}</p>
                ) : (
                  <div role="group" aria-labelledby={`${rowId}-options`} className="flex flex-wrap gap-2">
                    {offered.map((option) => {
                      const on = c.options.includes(option.id);
                      const label = contentName(option.labels, locale, String(option.id));
                      return (
                        <label
                          key={option.id}
                          className={cn(
                            'inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm transition-colors has-[:disabled]:cursor-default has-[:disabled]:opacity-70',
                            on ? 'border-primary-line bg-primary-soft font-medium text-primary' : 'border-border-strong text-secondary-foreground hover:bg-muted',
                          )}
                        >
                          <input
                            type="checkbox"
                            className="size-4 shrink-0 accent-primary"
                            checked={on}
                            disabled={!writable || (!on && c.options.length >= EXPLORE_COLLECTION_OPTIONS_MAX)}
                            onChange={(event) => change(index, { options: event.target.checked ? [...c.options, option.id] : c.options.filter((o) => o !== option.id) })}
                          />
                          {option.active ? label : t('collections.option.off', { name: label })}
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor={`${rowId}-from`}>{t('collections.from')}</Label>
                  <DayField id={`${rowId}-from`} value={c.from} max={c.until || undefined} disabled={!writable} onChange={(from) => change(index, { from })} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${rowId}-until`}>{t('collections.until')}</Label>
                  <DayField id={`${rowId}-until`} value={c.until} min={c.from || undefined} disabled={!writable} onChange={(until) => change(index, { until })} />
                </div>
                <p className="text-sm text-muted-foreground sm:col-span-2">{t('collections.window.hint')}</p>
              </div>
              <div className="grid gap-1.5">
                <span className="text-sm font-medium">{t('collections.label')}</span>
                <LocalizedInputs id={`${rowId}-label`} value={c.label} max={EXPLORE_LABEL_MAX} readOnly={!writable} invalid={false} onChange={(label) => change(index, { label })} />
              </div>
            </li>
          );
        })}
      </ol>
      {writable && form.length < EXPLORE_COLLECTIONS_MAX && (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={add}>
            <Plus aria-hidden="true" />
            {t('collections.add')}
          </Button>
        </div>
      )}
    </SettingsCard>
  );
}
