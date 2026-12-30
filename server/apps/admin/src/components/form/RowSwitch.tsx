import type { ComponentProps } from 'react';
import { Switch } from '@/components/ui/switch';

/** The kit's switch at the end of a row: drawn as it is everywhere, with room around it that a finger hits too. */
export function RowSwitch(props: Omit<ComponentProps<typeof Switch>, 'className'>) {
  return <Switch {...props} className="relative before:absolute before:-inset-x-3 before:-inset-y-2.5" />;
}
