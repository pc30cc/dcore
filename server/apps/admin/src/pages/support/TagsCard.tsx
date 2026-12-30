import type { AdminSupportTag } from '@app/shared';
import { Pencil, Plus, Tags } from 'lucide-react';
import { useState } from 'react';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n/useI18n';
import { formatPlain } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { storeTag, updateSupportTag, useSupportTags } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { Fold, Folds } from '../users/Fold';
import { TagDialog } from './TagDialog';

/** The team's own marks on requests, folded: each can be renamed and turned off (one that is off stays on the requests that carry it), and a new one added. */
export function TagsCard({ manager }: { manager: boolean }) {
  const { t, dir, locale } = useI18n();
  const tags = useSupportTags();
  const items = tags.data?.items ?? [];
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState<AdminSupportTag | 'new' | null>(null);
  const [switching, setSwitching] = useState<number | null>(null);

  async function setActive(tag: AdminSupportTag, active: boolean) {
    setSwitching(tag.id);
    try {
      storeTag((await updateSupportTag(tag.id, { active })).tag);
      showToast((t) => t('common.saved'));
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setSwitching(null);
    }
  }

  return (
    <Folds>
      <Fold
        icon={Tags}
        title={t('supportTags.title')}
        hint={t('supportTags.hint')}
        aside={tags.data && <span className="text-sm text-muted-foreground tabular-nums">{formatPlain(items.length, locale)}</span>}
        open={shown}
        onToggle={() => setShown(!shown)}
      >
        {tags.isPending ? (
          <TableSkeleton rows={2} />
        ) : tags.isError && !tags.data ? (
          <div className="p-4">
            <LoadError error={tags.error} onRetry={() => void tags.refetch()} />
          </div>
        ) : items.length === 0 ? (
          <p className="px-4 pt-4 text-sm text-muted-foreground sm:px-5">{t('supportTags.empty')}</p>
        ) : (
          <ul className="divide-y">
            {items.map((tag) => (
              <li key={tag.id} className="flex min-h-13 min-w-0 items-center gap-2 px-4 py-1.5 sm:px-5">
                <bdi className={cn('min-w-0 flex-1 truncate text-sm font-medium', !tag.active && 'text-muted-foreground')} title={tag.name}>
                  {tag.name}
                </bdi>
                {manager ? (
                  <>
                    <Button variant="ghost" size="icon" onClick={() => setOpen(tag)} aria-label={t('supportTags.renameFor', { name: tag.name })} title={t('supportTags.rename')}>
                      <Pencil aria-hidden="true" />
                    </Button>
                    <Switch checked={tag.active} disabled={switching === tag.id} onCheckedChange={(active) => void setActive(tag, active)} aria-label={t('supportTags.activeFor', { name: tag.name })} dir={dir} />
                  </>
                ) : (
                  <Badge variant={tag.active ? 'success' : 'muted'} dot>
                    {tag.active ? t('supportTags.active') : t('supportTags.inactive')}
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        )}
        {manager && tags.data && (
          <div className="px-4 py-3.5 sm:px-5">
            <Button variant="outline" onClick={() => setOpen('new')}>
              <Plus aria-hidden="true" />
              {t('supportTags.add')}
            </Button>
          </div>
        )}
      </Fold>
      {open && <TagDialog tag={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </Folds>
  );
}
