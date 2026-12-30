import { Hourglass } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/i18n/useI18n';
import { formatDue, useNow } from '@/lib/support';

/** How long the first of a queue has waited: amber past half the time it should take, red past all of it (`late` 0: never). */
export function OldestWait({ since, late }: { since: string; late: number }) {
  const { t, locale } = useI18n();
  const waited = Math.max(0, useNow() - Date.parse(since));
  const share = late > 0 ? waited / (late * 60_000) : 0;
  return (
    <Badge variant={share > 1 ? 'destructive' : share > 0.5 ? 'warning' : 'muted'}>
      <Hourglass aria-hidden="true" />
      {t('queue.oldest', { time: formatDue(waited, locale, { minutes: false }) })}
    </Badge>
  );
}
