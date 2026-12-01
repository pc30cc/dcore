import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Soft pills: a tinted fill and its ink (AA in both themes); `dot` puts the state's dot before the word. */
// eslint-disable-next-line react-refresh/only-export-components
export const badgeVariants = cva(
  'inline-flex min-h-6 w-fit shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-full border border-transparent px-2.5 py-0.5 text-xs font-medium whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3',
  {
    variants: {
      variant: {
        default: 'bg-primary-soft text-primary',
        secondary: 'bg-secondary text-secondary-foreground',
        outline: 'border-border-strong text-secondary-foreground',
        success: 'bg-success-soft text-success',
        warning: 'bg-warning-soft text-warning',
        destructive: 'bg-destructive-soft text-destructive',
        info: 'bg-info-soft text-info',
        muted: 'bg-muted text-muted-foreground',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

const dotColour = {
  default: 'bg-primary',
  secondary: 'bg-muted-foreground/70',
  outline: 'bg-muted-foreground/70',
  success: 'bg-success-dot',
  warning: 'bg-warning-dot',
  destructive: 'bg-destructive-dot',
  info: 'bg-info-dot',
  muted: 'bg-muted-foreground/60',
} as const;

export function Badge({
  className,
  variant,
  dot = false,
  asChild = false,
  children,
  ...props
}: ComponentProps<'span'> & VariantProps<typeof badgeVariants> & { asChild?: boolean; dot?: boolean }) {
  if (asChild) {
    return (
      <Slot data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props}>
        {children}
      </Slot>
    );
  }
  return (
    <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props}>
      {dot && <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', dotColour[variant ?? 'default'])} />}
      {children}
    </span>
  );
}

/** A coloured dot and a word: the state of a row. */
export function StatusDot({ tone, children, className }: { tone: 'green' | 'amber' | 'red' | 'gray' | 'blue'; children: ReactNode; className?: string }) {
  const dot = {
    green: 'bg-success-dot',
    amber: 'bg-warning-dot',
    red: 'bg-destructive-dot',
    gray: 'bg-muted-foreground/50',
    blue: 'bg-info-dot',
  }[tone];
  return (
    <span className={cn('inline-flex items-center gap-2 text-sm whitespace-nowrap', className)}>
      <span className={cn('size-2 shrink-0 rounded-full', dot)} aria-hidden="true" />
      {children}
    </span>
  );
}
