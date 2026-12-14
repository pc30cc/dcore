import { intention, type AppConfig, type entitlementFeatureKeys, type ExploreKind } from '@app/shared';
import type { MessageKey } from '@/i18n/messages';
import { textsFormOf, textsOf, type TextsForm } from '@/lib/content';

/** The Explore tabs page's form (`explore.tabs`): the stored list and back, and what keeps it from being saved. */

type Tabs = AppConfig['explore.tabs'];
export type Feature = (typeof entitlementFeatureKeys)[number];

/** A tab as the form holds it: the labels as one text per language, `saved` when the stored list has its id. */
export interface TabForm {
  /** Stable while the form is edited (rows move). */
  key: string;
  id: string;
  kind: ExploreKind;
  goal: number | null;
  feature: Feature | null;
  enabled: boolean;
  label: TextsForm;
  saved: boolean;
}

export const EXPLORE_LABEL_MAX = 24;
const TAB_ID = /^[a-z][a-z0-9_]{1,23}$/;

export function tabsFormOf(tabs: Tabs): TabForm[] {
  return tabs.map((tab) => ({ ...tab, key: tab.id, label: textsFormOf(tab.label), saved: true }));
}

/** The value to save. */
export function tabsOf(form: readonly TabForm[]): Tabs {
  return form.map(({ id, kind, goal, feature, enabled, label }) => ({
    id: id.trim(),
    kind,
    goal: kind === 'goal' ? (goal ?? intention.code('marriage')) : null,
    feature: kind === 'visitors' ? 'profile_views' : feature,
    enabled,
    label: textsOf(label) as Tabs[number]['label'],
  }));
}

/** The first thing that keeps the list from being saved, as a message key, with the tab it is about. */
export function tabsProblem(form: readonly TabForm[]): { key: MessageKey; index: number } | null {
  const seen = new Set<string>();
  let collections = 0;
  for (const [index, tab] of form.entries()) {
    const id = tab.id.trim();
    if (!TAB_ID.test(id)) return { key: 'explore.problem.id', index };
    if (seen.has(id)) return { key: 'explore.problem.duplicate', index };
    seen.add(id);
    if (Object.keys(textsOf(tab.label)).length === 0) return { key: 'explore.problem.label', index };
    if (tab.kind === 'collection' && (collections += 1) > 1) return { key: 'explore.problem.collection', index };
  }
  return null;
}
