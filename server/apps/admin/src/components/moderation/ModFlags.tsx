import { Badge } from '@/components/ui/badge';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { isSensitive } from '@/lib/moderation';

/** What the automatic checks say of a photo or a clip, on it: what may hurt in red, the rest in amber. */
export function ModFlags({ flags }: { flags: readonly string[] }) {
  const { t } = useI18n();
  if (flags.length === 0) return null;
  return (
    <span className="pointer-events-none absolute start-2.5 top-2.5 flex max-w-[calc(100%-1.25rem)] flex-wrap gap-1.5">
      {flags.map((flag) => (
        <Badge key={flag} variant={isSensitive([flag]) ? 'destructive' : 'warning'} dot className="shadow-card">
          {t(`modFlag.${flag}` as MessageKey)}
        </Badge>
      ))}
    </span>
  );
}
