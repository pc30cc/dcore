import { entitlementFeatureKeys, EXPLORE_TABS_MAX, exploreKinds, intention, type AdminConfigItem, type AppConfig, type ExploreKind } from '@app/shared';
import { ArrowDown, ArrowUp, Compass, Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/select';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { appKeys, EXPLORE_KEY, latestChange, putConfig, storeConfigItem, useExploreTabs } from '@/lib/appSettings';
import { contentName, moved, textsOf } from '@/lib/content';
import { EXPLORE_LABEL_MAX, tabsFormOf, tabsOf, tabsProblem, type TabForm } from '@/lib/exploreTabs';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { SettingsCard } from '../app/SettingsCard';
import { LocalizedInputs, SwitchRow } from './CatalogParts';

type Tabs = AppConfig['explore.tabs'];
type Feature = TabForm['feature'];

const sameTabs = (a: Tabs, b: Tabs) => JSON.stringify(a) === JSON.stringify(b);

/** `/content/explore`: the app's Explore tabs, in its order; added, changed, turned off, put behind a plan feature. */
export function ExploreTabsPage() {
  const { t } = useI18n();
  const query = useExploreTabs();
  const item = query.data?.items.find((held) => held.key === EXPLORE_KEY);
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader icon={Compass} title={t('explore.title')} description={t('explore.intro')} />
      {query.isPending ? (
        <Card className="gap-0 overflow-hidden py-0">
          <TableSkeleton />
        </Card>
      ) : query.isError || !item ? (
        <LoadError error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <TabsCard key={item.version} item={item} />
      )}
    </div>
  );
}

function TabsCard({ item }: { item: AdminConfigItem }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const id = useId();
  const stored = item.value as Tabs;
  const [form, setForm] = useState<TabForm[]>(() => tabsFormOf(stored));
  const [notice, setNoticeState] = useState<Wording | null>(null);
  // A wording may be a function: never read as React's state updater.
  const setNotice = (next: Wording | null) => setNoticeState(() => next);
  const [saving, setSaving] = useState(false);
  const writable = item.write !== null && can(me, item.write);
  const value = tabsOf(form);
  // Compared in the form's own shape (the labels' languages in one order).
  const dirty = !sameTabs(value, tabsOf(tabsFormOf(stored)));

  function change(index: number, patch: Partial<TabForm>) {
    setForm(form.map((tab, i) => (i === index ? { ...tab, ...patch } : tab)));
    setNotice(null);
  }

  async function submit() {
    const problem = tabsProblem(form);
    if (problem) {
      const name = nameOf(form[problem.index]!);
      setNotice((t) => t(problem.key, { name }));
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const saved = await putConfig(EXPLORE_KEY, value, item.version);
      storeConfigItem(saved);
      showToast((t) => t('common.saved'));
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code === 'conflict' && failure.reason === 'settings_changed') {
        showToast((t) => t('settings.conflict'), 'error', 6_000);
        void queryClient.invalidateQueries({ queryKey: appKeys.explore });
      } else {
        setNotice((t, lang) => problemText(failure, t, lang));
      }
    } finally {
      setSaving(false);
    }
  }

  const nameOf = (tab: TabForm) => contentName(textsOf(tab.label), locale, tab.id.trim() || t('common.none'));

  function add() {
    const taken = new Set(form.map((tab) => tab.id.trim()));
    let n = form.length + 1;
    while (taken.has(`tab_${String(n)}`)) n += 1;
    setForm([...form, { key: `new-${String(n)}-${String(form.length)}`, id: `tab_${String(n)}`, kind: 'top', goal: null, feature: null, enabled: false, label: { fa: '', en: '', tr: '' }, saved: false }]);
    setNotice(null);
  }

  return (
    <SettingsCard
      icon={Compass}
      title={t('explore.tabs')}
      badges={<Badge variant="secondary">{t('explore.count', { count: form.length, max: EXPLORE_TABS_MAX })}</Badge>}
      writable={writable}
      dirty={dirty}
      saving={saving}
      notice={notice}
      changed={latestChange([item])}
      onSubmit={() => void submit()}
      onDiscard={() => {
        setForm(tabsFormOf(stored));
        setNotice(null);
      }}
    >
      {form.length === 0 && <p className="text-sm text-muted-foreground">{t('explore.empty')}</p>}
      <ol className="grid gap-4">
        {form.map((tab, index) => {
          const rowId = `${id}-${String(index)}`;
          const name = nameOf(tab);
          return (
            <li key={tab.key} className="grid gap-4 rounded-lg border p-4" aria-label={name}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
                {!tab.enabled && <Badge variant="muted">{t('explore.off')}</Badge>}
                {(tab.kind === 'visitors' || tab.feature) && <Badge variant="outline">{t('explore.paid')}</Badge>}
                {writable && (
                  <span className="flex gap-1">
                    <Button type="button" variant="ghost" size="icon" disabled={index === 0} aria-label={t('content.order.up', { name })} onClick={() => setForm(moved(form, index, -1))}>
                      <ArrowUp aria-hidden="true" />
                    </Button>
                    <Button type="button" variant="ghost" size="icon" disabled={index === form.length - 1} aria-label={t('content.order.down', { name })} onClick={() => setForm(moved(form, index, 1))}>
                      <ArrowDown aria-hidden="true" />
                    </Button>
                    <Button type="button" variant="ghost" size="icon" aria-label={t('explore.remove', { name })} onClick={() => setForm(form.filter((_, i) => i !== index))}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </span>
                )}
              </div>
              <SwitchRow id={`${rowId}-on`} label={t('explore.enabled')} checked={tab.enabled} onCheckedChange={(on) => change(index, { enabled: on })} />
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor={`${rowId}-id`}>{t('explore.id')}</Label>
                  {/* A saved tab keeps its id: the app remembers the tab it was on by it. */}
                  <Input id={`${rowId}-id`} dir="ltr" value={tab.id} readOnly={tab.saved} maxLength={24} autoComplete="off" onChange={(event) => change(index, { id: event.target.value })} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${rowId}-kind`}>{t('explore.kind')}</Label>
                  <NativeSelect
                    id={`${rowId}-kind`}
                    value={tab.kind}
                    onChange={(event) => {
                      const kind = event.target.value as ExploreKind;
                      change(index, {
                        kind,
                        goal: kind === 'goal' ? (tab.goal ?? intention.code('marriage')) : null,
                        feature: kind === 'visitors' ? 'profile_views' : tab.feature,
                      });
                    }}
                  >
                    {exploreKinds.map((kind) => (
                      <option key={kind} value={kind}>
                        {t(`explore.kind.${kind}`)}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                {tab.kind === 'collection' && <p className="text-sm text-muted-foreground sm:col-span-2">{t('explore.collectionHint')}</p>}
                {tab.kind === 'goal' && (
                  <div className="grid gap-1.5">
                    <Label htmlFor={`${rowId}-goal`}>{t('explore.goal')}</Label>
                    <NativeSelect id={`${rowId}-goal`} value={String(tab.goal ?? intention.code('marriage'))} onChange={(event) => change(index, { goal: Number(event.target.value) })}>
                      {intention.names.map((goal) => (
                        <option key={goal} value={intention.code(goal)}>
                          {t(`intention.${goal}`)}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                )}
                <div className="grid gap-1.5">
                  <Label htmlFor={`${rowId}-feature`}>{t('explore.feature')}</Label>
                  <NativeSelect
                    id={`${rowId}-feature`}
                    value={tab.kind === 'visitors' ? 'profile_views' : (tab.feature ?? '')}
                    disabled={tab.kind === 'visitors'}
                    onChange={(event) => change(index, { feature: (event.target.value || null) as Feature | null })}
                  >
                    <option value="">{t('explore.feature.none')}</option>
                    {entitlementFeatureKeys.map((key) => (
                      <option key={key} value={key}>
                        {t(`plan.flag.${key}`)}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              </div>
              <div className="grid gap-1.5">
                <span className="text-sm font-medium">{t('explore.label')}</span>
                <LocalizedInputs id={`${rowId}-label`} value={tab.label} max={EXPLORE_LABEL_MAX} readOnly={!writable} invalid={false} onChange={(label) => change(index, { label })} />
              </div>
            </li>
          );
        })}
      </ol>
      {writable && form.length < EXPLORE_TABS_MAX && (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={add}>
            <Plus aria-hidden="true" />
            {t('explore.add')}
          </Button>
        </div>
      )}
    </SettingsCard>
  );
}
