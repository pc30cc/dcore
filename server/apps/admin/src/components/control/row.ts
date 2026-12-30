import type { ControlId } from '@app/shared';

/** A control's row on the page, for the phone's places and the review to lead to. */
export function rowId(id: ControlId): string {
  return `control-${id}`;
}
