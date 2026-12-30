import type { AdminAppText } from '@app/shared';
import { Lock } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { previewParts, storesChanged } from '@/lib/content';
import { cn } from '@/lib/utils';

/** What a text is: changed here (for every build or one store's), locked, one build's only, the words for one of a sentence with a number, unknown to this version. */
export function TextBadges({ text }: { text: AdminAppText }) {
  const { t } = useI18n();
  const stores = storesChanged(text);
  // Changed here: the brand's pill with its dot; locked: an outline with a lock; one build's only: quiet; unknown to this version: amber.
  const badges: { key: string; label: string; tone: 'default' | 'muted' | 'warning' | 'outline'; dot?: boolean; lock?: boolean }[] = [];
  if (text.override) badges.push({ key: 'changed', label: t('content.texts.changed'), tone: 'default', dot: true });
  for (const store of stores) badges.push({ key: `changed-${store}`, label: t('content.texts.changedFor', { store: t(`store.${store}` as MessageKey) }), tone: 'default', dot: true });
  if (text.locked) badges.push({ key: 'locked', label: t('content.texts.locked'), tone: 'outline', lock: true });
  if (text.flavor) badges.push({ key: 'flavor', label: t('content.texts.only', { store: t(`store.${text.flavor}` as MessageKey) }), tone: 'muted' });
  if (text.count === 'one') badges.push({ key: 'one', label: t('content.texts.forOne'), tone: 'muted' });
  if (text.default === null) badges.push({ key: 'unknown', label: t('content.texts.unknown'), tone: 'warning', dot: true });
  if (badges.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {badges.map((badge) => (
        <Badge key={badge.key} variant={badge.tone} dot={badge.dot ?? false}>
          {badge.lock && <Lock aria-hidden="true" />}
          {badge.label}
        </Badge>
      ))}
    </span>
  );
}

/**
 * A text with what the app fills in it (`%1$s`, `{name}`, `{appName}`) as
 * small left-to-right chips, so a specifier keeps its order inside Persian
 * text. `appName` fills `{appName}` (the preview); null keeps it as a chip.
 */
export function TextValue({ value, kind, appName = null, className }: { value: string; kind: 'android' | 'template'; appName?: string | null; className?: string }) {
  return (
    <span className={className}>
      {previewParts(value, appName, kind).map((part, index) =>
        part.kind === 'text' ? (
          <span key={index}>{part.text}</span>
        ) : (
          <code key={index} dir="ltr" className={cn('mx-0.5 inline-block rounded-md bg-muted px-1.5 font-mono text-[0.75em] leading-normal text-secondary-foreground ring-1 ring-border ring-inset')}>
            {part.text}
          </code>
        ),
      )}
    </span>
  );
}
