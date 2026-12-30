import type { AdminGroupGift } from '@app/shared';
import { Hand, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { LoadError } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { IconChip } from '@/components/ui/icon-chip';
import { EmptyState } from '@/components/ui/empty-state';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatNumber, joinFacts } from '@/lib/format';
import { giftText, mayGiftGroup, stopGroupGift, useGroupGifts } from '@/lib/gifts';
import { asApiError } from '@/lib/http';
import { viewWords } from '@/lib/people';
import { problemText } from '@/lib/problemText';
import { usePlans } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cityName } from '@/lib/who';
import { GrantsLoading, More } from './GrantsLoading';
import { StatePill, type StateTone } from './parts';

const TONE: Readonly<Record<AdminGroupGift['state'], StateTone>> = { running: 'blue', done: 'green', stopped: 'gray' };

/**
 * The gifts given to groups, the newest first: to whom, what each of them
 * got and how far it is. One on its way moves by itself, and the owner can
 * keep the rest of it from going out.
 */
export function GrantGroups() {
  const { t } = useI18n();
  const { me } = useSession();
  const gifts = useGroupGifts(true);
  const [stopping, setStopping] = useState<AdminGroupGift | null>(null);
  const rows = gifts.data?.pages.flatMap((page) => page.items) ?? [];
  // The figures of the one being stopped move under the question too.
  const asked = stopping && (rows.find((gift) => gift.id === stopping.id) ?? stopping);
  return (
    <>
      {gifts.isPending ? (
        <GrantsLoading />
      ) : rows.length === 0 && !gifts.isError ? (
        <EmptyState icon={UsersRound} title={t('gift.group.none')} body={t('gift.group.none.hint')} />
      ) : (
        <ul className="divide-y">
          {rows.map((gift) => (
            <GroupRow key={gift.id} gift={gift} onStop={mayGiftGroup(me) ? () => setStopping(gift) : null} />
          ))}
        </ul>
      )}
      {gifts.isError && (
        <div className="border-t p-4 first:border-t-0">
          <LoadError error={gifts.error} onRetry={() => void gifts.refetch()} />
        </div>
      )}
      <More show={gifts.hasNextPage} busy={gifts.isFetchingNextPage} onMore={() => void gifts.fetchNextPage()} />
      {asked && <StopDialog gift={asked} onClose={() => setStopping(null)} />}
    </>
  );
}

function GroupRow({ gift, onStop }: { gift: AdminGroupGift; onStop: (() => void) | null }) {
  const { t, locale } = useI18n();
  const plans = usePlans().data?.items ?? [];
  const words = viewWords(gift.filter, cityName(gift.city, locale), t);
  const running = gift.state === 'running';
  const share = gift.people === 0 ? 0 : (gift.given + gift.leftOut) / gift.people;
  const progress = t('gift.group.progress', { given: formatNumber(gift.given, locale), people: formatNumber(gift.people, locale) });
  return (
    <li className="grid grid-cols-[2.75rem_minmax(0,1fr)_auto] items-start gap-x-3.5 px-4 py-3.5 sm:px-5 md:min-h-17 md:grid-cols-[2.75rem_minmax(0,1.1fr)_minmax(0,1.2fr)_15rem] md:items-center">
      <span className="grid size-11 place-items-center max-md:row-span-2">
        <IconChip icon={UsersRound} tone="violet" />
      </span>
      <span className="grid min-w-0">
        <span className="text-[0.9375rem] leading-6 font-semibold">{t('gift.group.eachGot', { gift: giftText(t, gift, plans, locale) })}</span>
        <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{words.length > 0 ? joinFacts(words, locale) : t('gift.group.all')}</span>
      </span>
      <span className="grid min-w-0 gap-0.5 text-[0.8125rem] leading-[1.6] max-md:col-start-2 max-md:col-end-4 max-md:mt-1.5">
        {running ? (
          <span className="grid gap-1.5 md:max-w-60">
            <span className="font-medium text-secondary-foreground">{progress}</span>
            <span role="progressbar" aria-label={progress} aria-valuemin={0} aria-valuemax={gift.people} aria-valuenow={gift.given} className="h-1.5 overflow-hidden rounded-full bg-muted">
              <span className="block h-full rounded-full bg-primary transition-[width] duration-320 ease-standard" style={{ width: `${Math.round(share * 100)}%` }} />
            </span>
          </span>
        ) : (
          <span className="text-secondary-foreground">{gift.given === gift.people ? t('gift.group.reached', { count: formatNumber(gift.given, locale) }) : progress}</span>
        )}
        {gift.leftOut > 0 && <span className="text-muted-foreground">{t('gift.group.leftOut', { count: gift.leftOut })}</span>}
        {gift.note && (
          <span dir="auto" title={gift.note} className="line-clamp-2 w-fit max-w-full break-words text-secondary-foreground">
            {gift.note}
          </span>
        )}
        <span className="text-muted-foreground">{joinFacts([...(gift.givenBy ? [gift.givenBy.displayName] : []), formatDate(gift.at, locale)], locale)}</span>
      </span>
      <span className="max-md:contents md:flex md:items-center md:justify-end md:gap-2.5">
        <StatePill tone={TONE[gift.state]} className="max-md:col-start-3 max-md:row-start-1">
          {t(`gift.group.state.${gift.state}` as MessageKey)}
        </StatePill>
        {running && onStop && (
          <Button variant="outline" size="sm" onClick={onStop} className="max-md:col-start-2 max-md:col-end-4 max-md:mt-2.5">
            <Hand aria-hidden="true" />
            {t('gift.group.stop')}
          </Button>
        )}
      </span>
    </li>
  );
}

function StopDialog({ gift, onClose }: { gift: AdminGroupGift; onClose: () => void }) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState(false);

  async function stop() {
    if (busy) return;
    setBusy(true);
    try {
      const { gift: stopped } = await stopGroupGift(gift.id);
      showToast((t, lang) => (stopped.given === 0 ? t('gift.group.stopped.none') : t('gift.group.stopped', { count: formatNumber(stopped.given, lang) })));
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
      onClose();
    }
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={t('gift.group.stop.title')}
      description={gift.given === 0 ? t('gift.group.stop.none') : t('gift.group.stop.body', { count: formatNumber(gift.given, locale) })}
      confirmLabel={t('gift.group.stop')}
      destructive
      busy={busy}
      onConfirm={() => void stop()}
    />
  );
}
