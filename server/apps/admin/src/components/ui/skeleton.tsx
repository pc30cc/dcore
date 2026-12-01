import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** A grey block where content will be (pulses unless motion is reduced). */
export function Skeleton({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="skeleton" className={cn('animate-pulse rounded-md bg-accent', className)} {...props} />;
}
