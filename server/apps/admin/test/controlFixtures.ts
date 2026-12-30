import { adminConfigWritePermission, controlIds, controlOf, isAdminConfigKey, ownValue, type AdminControl, type AdminControlChange, type ControlId } from '@app/shared';
import { fakeApi, type Call } from './panel';

/** The controls as `/v1/admin/controls` answers them, for the control centre's and the first page's tests. */

/** Who may change it, as the API says it: a part of a setting follows that setting's rule. */
export function permissionOf(id: ControlId): AdminControl['write'] {
  const { setting, content } = controlOf(id);
  if (setting) return isAdminConfigKey(setting.key) ? adminConfigWritePermission(setting.key) : null;
  return content ? 'content.write' : 'config.write';
}

export function controlItem(id: ControlId, over: Partial<AdminControl> = {}): AdminControl {
  return { id, value: ownValue(id), changed: false, version: `v1-${id}`, write: permissionOf(id), updatedAt: null, updatedBy: null, ...over };
}

/** The controls of the control centre: the brakes have a page, and a list, of their own. */
export const centreIds: readonly ControlId[] = controlIds.filter((id) => controlOf(id).screen !== 'brakes');

/** The API's side: it keeps what is published, and refuses a change read at another version. `others` answer the page's other questions. */
export function controlsApi(over: Partial<Record<ControlId, Partial<AdminControl>>> = {}, put?: (call: Call) => unknown, others: Parameters<typeof fakeApi>[0] = {}) {
  const kept = new Map(centreIds.map((id) => [id, controlItem(id, over[id])]));
  const api = fakeApi({
    ...others,
    'GET /v1/admin/controls': () => ({ items: [...kept.values()] }),
    'PUT /v1/admin/controls': (call) => {
      if (put) return put(call);
      const { changes } = call.body as { changes: AdminControlChange[] };
      const saved = changes.map((change) => ({ ...kept.get(change.id)!, value: change.value ?? ownValue(change.id), changed: change.value !== null, version: `v2-${change.id}` }));
      for (const row of saved) kept.set(row.id, row);
      return { items: saved, change: '900' };
    },
  });
  return { ...api, kept, sent: () => api.of('PUT /v1/admin/controls').map((call) => (call.body as { changes: AdminControlChange[] }).changes) };
}
