import * as SwitchPrimitive from '@radix-ui/react-switch';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** On: the accent; off: the field edge (3:1), the thumb white on both. 44 by 26, and 52 by 32 under a thumb on a phone. */
export function Switch({ className, ...props }: ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        'peer inline-flex h-[26px] w-11 shrink-0 cursor-pointer items-center rounded-full p-[3px] transition-colors duration-160 ease-standard outline-none max-sm:h-8 max-sm:w-13',
        'disabled:cursor-not-allowed disabled:opacity-50',
        'data-[state=checked]:bg-primary data-[state=unchecked]:bg-input',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          'pointer-events-none block size-5 rounded-full bg-white shadow-sm ring-0 transition-transform duration-160 ease-standard max-sm:size-[26px]',
          'data-[state=unchecked]:translate-x-0 data-[state=checked]:translate-x-[18px] max-sm:data-[state=checked]:translate-x-5',
          'rtl:data-[state=checked]:-translate-x-[18px] max-sm:rtl:data-[state=checked]:-translate-x-5',
          'dark:data-[state=checked]:bg-primary-foreground',
        )}
      />
    </SwitchPrimitive.Root>
  );
}
