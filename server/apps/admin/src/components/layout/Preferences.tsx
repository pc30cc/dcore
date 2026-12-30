import type { Locale } from '@app/shared';
import { ChevronDown, Languages, Monitor, Moon, Sun } from 'lucide-react';
import { useId } from 'react';
import { Segmented } from '@/components/ui/segmented';
import { localeNames } from '@/i18n/localeNames';
import { useI18n } from '@/i18n/useI18n';
import { useTheme, type ThemeChoice } from '@/lib/theme';
import { cn } from '@/lib/utils';

const themeIcons = { light: Sun, dark: Moon, system: Monitor } as const;
const THEMES = ['light', 'dark', 'system'] as const satisfies readonly ThemeChoice[];

/** Language and theme pickers, used in the frame and on the sign-in page; a brand of one language has nothing to pick there. */
export function Preferences({ className }: { className?: string }) {
  const { t, locale, locales, setLocale } = useI18n();
  const { theme, setTheme } = useTheme();
  // The header and the drawer of a small screen both hold one: each its own id.
  const id = useId();
  const several = locales.length > 1;
  return (
    <div className={cn('flex items-center gap-2', className)}>
      {several && (
        <>
          <label className="sr-only" htmlFor={id}>
            {t('language.label')}
          </label>
          <div className="relative">
            <Languages className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <select
              id={id}
              value={locale}
              onChange={(event) => setLocale(event.target.value as Locale)}
              className="h-9 appearance-none rounded-lg max-sm:h-10 border border-border-strong bg-card ps-8 pe-7 text-[0.8125rem] font-medium text-secondary-foreground shadow-xs transition-colors hover:bg-accent dark:bg-muted [&>option]:bg-popover [&>option]:text-popover-foreground"
            >
              {locales.map((code) => (
                <option key={code} value={code} lang={code}>
                  {localeNames[code]}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute end-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          </div>
        </>
      )}
      <Segmented
        label={t('theme.label')}
        value={theme}
        options={THEMES}
        text={(choice) => t(`theme.${choice}`)}
        icon={(choice) => themeIcons[choice]}
        onChange={setTheme}
        className={several ? 'shrink-0' : 'min-w-32 flex-1'}
      />
    </div>
  );
}
