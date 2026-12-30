import { controlIds, controlKey, readControls, type AuditEntry, type ControlId, type ControlValue } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from './api';
import { CONTROLS_KEY, sameControl } from './controls';

/**
 * What was changed in the control centre, from the record every write of it
 * leaves (`config.update`, with the setting before and after): read back as
 * the controls themselves, so each can be put back.
 */

export interface ControlChange {
  key: string;
  id: ControlId;
  before: ControlValue | null;
  after: ControlValue | null;
  at: string;
  by: string | null;
}

/** As many records as fill a short list: one write may have changed settings that are not controls. */
const RECORDS = 20;

/** The controls one record changed; a record of another setting names none. */
export function changesIn({ id: record, detail, at, admin }: Pick<AuditEntry, 'id' | 'detail' | 'at' | 'admin'>): ControlChange[] {
  const key = detail?.key;
  if (typeof key !== 'string') return [];
  const ids = controlIds.filter((id) => controlKey(id) === key);
  if (ids.length === 0) return [];
  const said = (value: unknown) => readControls(value === null || value === undefined ? {} : { [key]: value }, ids).values;
  const before = said(detail?.before);
  const after = said(detail?.after);
  return ids.filter((id) => !sameControl(before[id], after[id])).map((id) => ({ key: `${record}-${id}`, id, before: before[id], after: after[id], at, by: admin?.displayName ?? null }));
}

/** The newest changes of controls (`audit.read`). Under the controls' own key, so publishing reads them again. */
export function useLastChanges(enabled: boolean, count: number) {
  return useQuery({
    queryKey: [...CONTROLS_KEY, 'changes'],
    enabled,
    queryFn: async ({ signal }) => {
      const { items } = await apiRequest<{ items: AuditEntry[] }>(`/v1/admin/audit?action=config.update&limit=${RECORDS}`, { signal });
      return items.flatMap(changesIn);
    },
    select: (changes) => changes.slice(0, count),
  });
}

/** Whether a change can be put back with one press: the control still says what it was changed to. */
export function canGoBack(change: ControlChange, now: ControlValue | null): boolean {
  return sameControl(change.after, now) && !sameControl(change.before, now);
}
