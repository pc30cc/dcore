import { PUBLIC_UID_PATTERN, deckWeightKeys, type AdminDeckPreview, type DeckPreviewEntry, type DeckWeightKey, type Locale } from '@app/shared';
import { ArrowDown, ArrowUp, ChevronDown, Eye, Layers, LoaderCircle, Search, TriangleAlert } from 'lucide-react';
import { Fragment, useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { UserRef } from '@/components/UserRef';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { useI18n } from '@/i18n/useI18n';
import type { Translate, Wording } from '@/i18n/translate';
import { Worded } from '@/i18n/Worded';
import { useWording } from '@/i18n/useWording';
import { PREVIEW_POLLS, previewReads, sameWeights, scoreText, startDeckPreview, useDeckPreview } from '@/lib/deck';
import { formatNumber } from '@/lib/format';
import { personId } from '@/lib/grants';
import { ApiError, asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { cn } from '@/lib/utils';

type Ready = Extract<AdminDeckPreview, { status: 'ready' }>;

/**
 * One person's deck, built by the worker as their next refill would build
 * it (nothing written): the top cards under the weights now in force and,
 * when the form's weights differ from them, under the form's. Opening one is
 * recorded in the audit log; the result is kept 10 minutes for this admin
 * only.
 */
export function DeckPreviewCard({ proposed, saved }: { proposed: Readonly<Record<DeckWeightKey, number>> | null; saved: Readonly<Record<DeckWeightKey, number>> }) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [notice, setNotice] = useWording();
  const [starting, setStarting] = useState(false);
  const preview = useDeckPreview(previewId);
  const withProposed = proposed !== null && !sameWeights(proposed, saved);

  async function start(event: FormEvent) {
    event.preventDefault();
    const user = personId(value);
    if (!PUBLIC_UID_PATTERN.test(user)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setNotice(null);
    setStarting(true);
    try {
      const started = await startDeckPreview({ user, ...(withProposed && proposed ? { weights: { ...proposed } } : {}) });
      setPreviewId(started.previewId);
    } catch (error) {
      const failure = asApiError(error);
      setPreviewId(null);
      setNotice(failure.code === 'not_found' ? (t) => t('deck.preview.unknown') : (t, lang) => problemText(failure, t, lang));
    } finally {
      setStarting(false);
    }
  }

  const data = preview.data;
  const expired = (data?.status === 'pending' && previewId !== null && previewReads(previewId) >= PREVIEW_POLLS) || (preview.error instanceof ApiError && preview.error.status === 404);
  const pending = starting || (previewId !== null && !expired && (preview.isPending || data?.status === 'pending'));
  return (
    <Card className="gap-0 py-0" data-slot="deck-preview">
      <CardHead icon={Eye} tone="green" title={t('deck.preview')} />
      <CardBody className="grid gap-4">
        <form onSubmit={(event) => void start(event)} noValidate className="flex flex-wrap items-end gap-3">
          <Field id="deck-preview-user" label={t('deck.preview.user')} error={invalid ? t('campaign.error.user') : undefined} className="min-w-0 flex-1 sm:max-w-sm">
            {(control) => (
              <Input
                {...control}
                dir="ltr"
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
                maxLength={40}
                value={value}
                onChange={(event) => {
                  setValue(event.target.value);
                  setInvalid(false);
                }}
              />
            )}
          </Field>
          <Button type="submit" variant="outline" disabled={pending || value.trim() === ''}>
            <Search aria-hidden="true" />
            {t('deck.preview.run')}
          </Button>
        </form>
        <div aria-live="polite" className="grid gap-4">
          {notice && (
            <p className="flex items-start gap-2 text-sm text-destructive" role="alert">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <Worded text={notice} />
            </p>
          )}
          {pending && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              {t('deck.preview.pending')}
            </p>
          )}
          {!pending && expired && <Line text={(t) => t('deck.preview.expired')} />}
          {!pending && !expired && preview.isError && <Line text={(t, lang) => problemText(asApiError(preview.error), t, lang)} />}
          {data?.status === 'failed' && <Line text={(t) => t('deck.preview.failed')} />}
          {data?.status === 'not_eligible' && <Line text={(t) => t('deck.preview.notEligible', { reason: t(`deckReason.${data.reason}`) })} />}
          {data?.status === 'ready' && <ReadyPreview preview={data} />}
        </div>
      </CardBody>
    </Card>
  );
}

function Line({ text }: { text: Wording }) {
  return (
    <p className="flex items-start gap-2 text-sm text-destructive" role="alert">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <Worded text={text} />
    </p>
  );
}

function ReadyPreview({ preview }: { preview: Ready }) {
  const { t, locale } = useI18n();
  const [shown, setShown] = useState<'current' | 'proposed'>('current');
  const proposed = preview.proposed;
  const rankNow = new Map(preview.current.map((entry) => [entry.user.id, entry.rank]));
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <UserRef user={preview.viewer} size={36} />
        {preview.store !== 'none' && <Badge variant="secondary">{t(`store.${preview.store}`)}</Badge>}
        {preview.trial && (
          <Badge variant="info" dot>
            {t('deck.preview.trial')}
          </Badge>
        )}
        <span className="text-[0.8125rem] text-muted-foreground">{t('deck.preview.pool', { count: formatNumber(preview.pool, locale) })}</span>
        {preview.likersHidden > 0 && <span className="text-[0.8125rem] text-muted-foreground">{t('deck.preview.likersHidden', { count: formatNumber(preview.likersHidden, locale) })}</span>}
        {preview.capped > 0 && <span className="text-[0.8125rem] text-muted-foreground">{t('deck.preview.capped', { count: formatNumber(preview.capped, locale) })}</span>}
      </div>
      {proposed && (
        <Segmented
          label={t('deck.preview')}
          value={shown}
          options={['current', 'proposed'] as const}
          text={(option) => (option === 'current' ? t('deck.preview.now') : t('deck.preview.proposed'))}
          onChange={setShown}
          className="w-full lg:hidden"
        />
      )}
      {preview.current.length === 0 ? (
        <EmptyState icon={Layers} title={t('deck.preview.empty')} compact />
      ) : (
        <div className={cn('grid gap-4', proposed && 'lg:grid-cols-2')}>
          <PreviewList title={t('deck.preview.now')} entries={preview.current} className={cn(proposed && shown !== 'current' && 'max-lg:hidden')} />
          {proposed && <PreviewList title={t('deck.preview.proposed')} entries={proposed} before={rankNow} className={cn(shown !== 'proposed' && 'max-lg:hidden')} />}
        </div>
      )}
    </div>
  );
}

function PreviewList({ title, entries, before, className }: { title: string; entries: readonly DeckPreviewEntry[]; before?: ReadonlyMap<string, number>; className?: string }) {
  return (
    <section className={cn('min-w-0 overflow-hidden rounded-xl border', className)}>
      <h3 className="border-b bg-muted px-4 py-2 text-xs font-medium text-muted-foreground">{title}</h3>
      <ol>
        {entries.map((entry) => (
          <PreviewRow key={entry.user.id} entry={entry} was={before?.get(entry.user.id)} compared={before !== undefined} />
        ))}
      </ol>
    </section>
  );
}

/** A distance band in the panel's words and digits; none when unknown or hidden by the person. */
function distanceText(distance: DeckPreviewEntry['distance'], t: Translate, locale: Locale): string {
  if (distance === null) return t('deck.preview.distanceNone');
  if (distance === 'far') return t('deck.preview.far', { km: formatNumber(100, locale) });
  return t('deck.preview.under', { km: formatNumber(Number(distance), locale) });
}

/**
 * One card of a list: rank, person, move, score. The score is a button that
 * opens the row's details (each weight's part, the person's like-giving
 * relative to everyone's, 0.5 at the average, the distance band) under it,
 * by keyboard and by tap alike.
 */
function PreviewRow({ entry, was, compared }: { entry: DeckPreviewEntry; was: number | undefined; compared: boolean }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const moved = was === undefined || !compared ? null : was - entry.rank;
  // A hidden distance has no term (null): its row is left out, the distance line says why.
  const parts = deckWeightKeys.flatMap((key) => {
    const value = entry.parts[key];
    return value === null || value === undefined || value === 0 ? [] : [{ key, value }];
  });
  return (
    <li className="border-b px-3 py-2 last:border-b-0">
      <div className="grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-2">
        <span className="text-center text-xs font-semibold text-muted-foreground tabular-nums">{formatNumber(entry.rank, locale)}</span>
        <UserRef user={entry.user} />
        <span className="flex items-center gap-2">
          {moved !== null && moved !== 0 && (
            <span className={cn('inline-flex items-center gap-0.5 text-xs font-medium tabular-nums', moved > 0 ? 'text-success' : 'text-destructive')}>
              {moved > 0 ? <ArrowUp className="size-3" aria-hidden="true" /> : <ArrowDown className="size-3" aria-hidden="true" />}
              <span>{moved > 0 ? t('deck.preview.up', { count: formatNumber(moved, locale) }) : t('deck.preview.down', { count: formatNumber(-moved, locale) })}</span>
            </span>
          )}
          {compared && was === undefined && <Badge variant="info">{t('deck.preview.new')}</Badge>}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="gap-1 px-2 font-medium tabular-nums"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((shown) => !shown)}
          >
            {scoreText(entry.score, locale)}{' '}
            <span className="sr-only">{t('deck.preview.details')}</span>
            <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden="true" />
          </Button>
        </span>
      </div>
      {open && (
        <dl id={detailsId} className="ms-10 mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 rounded-lg bg-muted/50 px-3 py-2 text-[0.8125rem]">
          {parts.map(({ key, value }) => (
            <Fragment key={key}>
              <dt className="min-w-0 text-secondary-foreground">{t(`deck.weight.${key}`)}</dt>
              <dd className="text-end tabular-nums">{scoreText(value, locale)}</dd>
            </Fragment>
          ))}
          {entry.giving !== null && (
            <>
              <dt className="min-w-0 text-secondary-foreground">{t('deck.preview.giving')}</dt>
              <dd className="text-end tabular-nums">{scoreText(entry.giving, locale)}</dd>
            </>
          )}
          <dt className="min-w-0 text-secondary-foreground">{t('deck.preview.distance')}</dt>
          <dd className="text-end">{distanceText(entry.distance, t, locale)}</dd>
        </dl>
      )}
    </li>
  );
}
