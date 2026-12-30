import type { AdminUserDetail, AuditEntry } from '@app/shared';
import { ChevronDown, ScrollText } from 'lucide-react';
import { useState } from 'react';
import { DetailJson } from '@/components/DetailJson';
import { useI18n } from '@/i18n/useI18n';
import { auditActionLabel } from '@/lib/audit';
import { formatDateTime, joinFacts } from '@/lib/format';
import { useUserPages } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { RecordList, ROW } from './parts';

/** What the team did with somebody's account, newest first: in words, by whom and when; the machine's own words behind a press. */
export function Doings({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const pages = useUserPages<AuditEntry>(user.id, 'audit', `/v1/admin/users/${user.id}/audit`);
  const [open, setOpen] = useState<string | null>(null);
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <RecordList read={pages} icon={ScrollText} empty={t('audit.empty')} count={items.length}>
      {items.map((entry) => (
        <li key={entry.id} className="grid">
          <button
            type="button"
            aria-expanded={open === entry.id}
            onClick={() => setOpen(open === entry.id ? null : entry.id)}
            className={cn(ROW, 'w-full text-start transition-colors duration-160 ease-standard hover:bg-accent focus-visible:shadow-[inset_0_0_0_2px_var(--ring)]')}
          >
            <span className="grid min-w-0 flex-1">
              <span className="text-sm leading-6 font-semibold">{auditActionLabel(entry.action, t)}</span>
              <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{joinFacts([entry.admin?.displayName ?? t('audit.system'), formatDateTime(entry.at, locale)], locale)}</span>
            </span>
            <ChevronDown className={cn('size-5 shrink-0 text-muted-foreground transition-transform duration-240 ease-standard', open === entry.id && 'rotate-180')} aria-hidden="true" />
          </button>
          {open === entry.id && (
            <div className="grid gap-2.5 px-4 pb-4 sm:px-5">
              <p dir="ltr" className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-muted-foreground">
                <span>{entry.action}</span>
                {entry.ip && <span>{entry.ip}</span>}
              </p>
              {entry.detail && Object.keys(entry.detail).length > 0 && <DetailJson value={entry.detail} />}
            </div>
          )}
        </li>
      ))}
    </RecordList>
  );
}
