import type { Locale } from '@app/shared';
import type { ReactNode } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { localeNames } from '@/i18n/localeNames';
import { useI18n } from '@/i18n/useI18n';
import { onlyLanguage, textLanguages } from '@/lib/market';
import { cn } from '@/lib/utils';

/**
 * What a form asks for once per language of the texts ([children] draws it
 * for one). In a market of one language it is asked plainly and no language
 * is named; with several each has its tab, whose dot says that it is
 * written whole or holds a mistake.
 */
export function PerLanguage({
  language,
  onLanguage,
  label,
  wrongWord,
  state,
  children,
}: {
  language: Locale;
  onLanguage: (code: Locale) => void;
  /** What the tabs are, for a screen reader. */
  label: string;
  /** Said of a tab that holds a mistake. */
  wrongWord: string;
  state: (code: Locale) => 'written' | 'wrong' | null;
  children: (code: Locale) => ReactNode;
}) {
  const { dir } = useI18n();
  if (onlyLanguage) {
    return (
      <div lang={onlyLanguage} className="grid gap-4">
        {children(onlyLanguage)}
      </div>
    );
  }
  return (
    <Tabs value={language} onValueChange={(value) => onLanguage(value as Locale)} dir={dir} className="gap-4">
      <TabsList aria-label={label}>
        {textLanguages.map((code) => {
          const now = state(code);
          return (
            <TabsTrigger key={code} value={code} className="gap-2">
              {localeNames[code]}
              {now && <span aria-hidden="true" className={cn('size-1.5 rounded-full', now === 'wrong' ? 'bg-destructive-dot' : 'bg-success-dot')} />}
              {now === 'wrong' && <span className="sr-only">{wrongWord}</span>}
            </TabsTrigger>
          );
        })}
      </TabsList>
      {textLanguages.map((code) => (
        <TabsContent key={code} value={code} lang={code} className="grid gap-4">
          {children(code)}
        </TabsContent>
      ))}
    </Tabs>
  );
}
