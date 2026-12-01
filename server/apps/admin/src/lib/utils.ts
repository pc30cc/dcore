import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/** The panel's own utilities (index.css), so a later size or shadow replaces them instead of fighting them. */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': ['text-page-title', 'text-kpi', 'text-card-title'],
      shadow: ['shadow-card', 'shadow-raised', 'shadow-float'],
      'bg-image': ['bg-brand-gradient'],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
