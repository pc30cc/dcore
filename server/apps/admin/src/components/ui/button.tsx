import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

const RESTING = 'disabled:bg-secondary disabled:bg-none disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none';

/*
 * Keyboard focus is the panel's two rings (index.css), on every variant.
 * `gradient` paints a default button in the brand's gradient: the one
 * primary action of a screen, never more than one; hovering darkens it a
 * little, so its white words only gain contrast. A main button that cannot
 * be pressed yet rests as a quiet grey one, not as a washed-out gradient.
 * Below 640 px every size is at least 40 px tall (a finger's target).
 */
// eslint-disable-next-line react-refresh/only-export-components
export const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-lg border border-transparent text-sm font-semibold whitespace-nowrap transition-[color,background-color,border-color,box-shadow,filter,scale] duration-160 ease-standard disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive active:scale-[0.98] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: cn('bg-primary text-primary-foreground shadow-[0_1px_2px_rgb(23_16_40/0.12),inset_0_1px_0_rgb(255_255_255/0.14)] hover:bg-primary/90', RESTING),
        // Dark: the light red at 60% (white text 5:1 and more, AA); the full red stays for text and outlines.
        destructive: 'bg-destructive text-white shadow-xs hover:bg-destructive/90 dark:bg-destructive/60 dark:hover:bg-destructive/50',
        outline: 'border-border-strong bg-card text-foreground shadow-xs hover:bg-accent dark:bg-muted dark:hover:bg-accent',
        secondary: 'bg-secondary text-foreground hover:bg-accent',
        ghost: 'text-secondary-foreground hover:bg-accent hover:text-accent-foreground',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-3.5 has-[>svg]:px-3 max-sm:h-10',
        sm: 'h-8 gap-1.5 px-3 text-[0.8125rem] has-[>svg]:px-2.5 max-sm:h-10',
        lg: 'h-10 px-5 has-[>svg]:px-4',
        icon: 'size-9 max-sm:size-10',
      },
      gradient: {
        true: 'border-0 bg-brand-gradient text-on-gradient shadow-[0_8px_20px_-10px_var(--gradient-mid)] hover:brightness-[0.94]',
        false: '',
      },
    },
    compoundVariants: [{ variant: 'link', size: ['default', 'sm', 'lg'], className: 'h-auto px-0 max-sm:h-auto' }],
    defaultVariants: { variant: 'default', size: 'default', gradient: false },
  },
);

export function Button({
  className,
  variant,
  size,
  gradient,
  asChild = false,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : 'button';
  return <Comp data-slot="button" className={cn(buttonVariants({ variant, size, gradient, className }))} {...props} />;
}
