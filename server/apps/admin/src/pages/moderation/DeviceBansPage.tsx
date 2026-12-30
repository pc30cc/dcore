import { ADMIN_PHONE_LOOKUPS_PER_HOUR, type AdminDeviceBan, type DeviceBanKind } from '@app/shared';
import { Phone, Plus, Search, ShieldCheck, Smartphone, X } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { IconChip } from '@/components/ui/icon-chip';
import { Input } from '@/components/ui/input';
import { Avatar } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { apiRequest } from '@/lib/api';
import { banCauses, banFacts, banReasonText, banSentence, fullNumber, lacksCountryCode, type BanCause } from '@/lib/deviceBans';
import { joinFacts } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient, useDeviceBans } from '@/lib/queries';
import { useSearchHint } from '@/lib/searchHints';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { BlockDialog } from './BlockDialog';
import { TickList } from './ChoiceList';
import { LoadMore, PlainRow, RowsBox, RowsSkeleton } from './Rows';
import { AboutBox, WhyDialog } from './WhyDialog';

/**
 * `/moderation/device-bans`: whose phone, number and Google account nobody
 * comes in with, a row for each decision: whose, why, since when, until
 * when, and one press that opens it. A number is looked up here too; it
 * stays in the page, never in an address.
 */
export function DeviceBansPage() {
  const { t } = useI18n();
  const { me } = useSession();
  const writer = can(me, 'moderation.device_bans');
  const bans = useDeviceBans(null);
  const lookup = useLookup();
  const [blocking, setBlocking] = useState<{ number?: string | undefined } | null>(null);
  const [opening, setOpening] = useState<BanCause | null>(null);
  const causes = banCauses(lookup.found ?? bans.data?.pages.flatMap((page) => page.items) ?? []);

  const changed = () => void queryClient.invalidateQueries({ queryKey: ['deviceBans'] });

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader
        title={<span className="text-pretty whitespace-normal">{t('deviceBans.title')}</span>}
        description={t('deviceBans.about')}
        actions={
          writer && (
            <Button gradient onClick={() => setBlocking({})} className="max-sm:h-11 max-sm:w-full">
              <Plus aria-hidden="true" />
              {t('deviceBans.new')}
            </Button>
          )
        }
      />
      <div className="grid gap-4">
        <LookupForm lookup={lookup} />
        {lookup.found === null && bans.isPending ? (
          <RowsSkeleton rows={4} />
        ) : lookup.found === null && bans.isError && causes.length === 0 ? (
          <LoadError error={bans.error} onRetry={() => void bans.refetch()} />
        ) : causes.length === 0 ? (
          <RowsBox>
            {lookup.found === null ? (
              <EmptyState icon={ShieldCheck} title={t('deviceBans.empty')} body={t('deviceBans.empty.hint')} />
            ) : (
              <EmptyState
                icon={ShieldCheck}
                title={t('deviceBans.noMatch')}
                action={
                  writer && (
                    <Button variant="outline" onClick={() => setBlocking({ number: lookup.number })}>
                      {t('deviceBans.create')}
                    </Button>
                  )
                }
              />
            )}
          </RowsBox>
        ) : (
          <>
            <RowsBox>
              <ul className="grid divide-y">
                {causes.map((cause) => (
                  <CauseRow key={cause.key} cause={cause} onOpen={() => setOpening(cause)} />
                ))}
              </ul>
            </RowsBox>
            {lookup.found === null && <LoadMore list={bans} />}
          </>
        )}
      </div>
      {blocking && (
        <BlockDialog
          number={blocking.number}
          onClose={() => setBlocking(null)}
          onDone={() => {
            changed();
            // What was looked up would not have the new one: back to all of them.
            lookup.clear();
            setBlocking(null);
          }}
        />
      )}
      {opening && (
        <OpenDialog
          cause={opening}
          onClose={() => setOpening(null)}
          onDone={(opened) => {
            changed();
            lookup.drop(opened);
            setOpening(null);
          }}
        />
      )}
    </div>
  );
}

function CauseRow({ cause, onOpen }: { cause: BanCause; onOpen: () => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const writer = can(me, 'moderation.device_bans');
  // What the server closed by itself (nobody pressed it, no record stands behind it) is opened by the owner alone.
  const automatic = cause.bans.some((ban) => ban.createdBy === null && ban.actionId === null);
  const held = automatic && !can(me, 'moderation.device_bans_auto');
  const opens = writer && cause.active && !held;
  const toPerson = cause.user !== null && can(me, 'users.read');
  return (
    <PlainRow
      over={!cause.active}
      face={cause.user ? <Avatar url={cause.user.photoUrl} size={40} /> : <IconChip icon={cause.kinds[0] === 'device' ? Smartphone : Phone} size="lg" />}
      sentence={<Worded text={(t, locale) => banSentence(t, cause, locale)} />}
      actions={
        (opens || toPerson) && (
          <>
            {toPerson && (
              <Button asChild variant="ghost">
                <Link to={`/users/${cause.user!.id}`}>{t('holds.openPerson')}</Link>
              </Button>
            )}
            {opens && (
              <Button variant="outline" onClick={onOpen}>
                {t('deviceBans.open')}
              </Button>
            )}
          </>
        )
      }
    >
      <p dir="auto" className="text-[0.8125rem] leading-6 break-words text-secondary-foreground">
        {banReasonText(cause.bans[0]!, t)}
      </p>
      <p className="text-[0.8125rem] leading-5 text-pretty text-muted-foreground">
        <Worded text={(t, locale) => joinFacts([...banFacts(t, cause, locale), ...(writer && cause.active && held ? [t('deviceBans.ownerOnly')] : [])], locale)} />
      </p>
    </PlainRow>
  );
}

/** Opening it again: all of it, or what is ticked of a person's phone, number and Google account. */
function OpenDialog({ cause, onDone, onClose }: { cause: BanCause; onDone: (opened: readonly string[]) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [kinds, setKinds] = useState<readonly DeviceBanKind[]>(cause.kinds);
  const ids = cause.bans.filter((ban) => kinds.includes(ban.kind)).map((ban) => ban.id);
  return (
    <WhyDialog
      title={t('deviceBans.open.title')}
      what={t('deviceBans.open.what')}
      why={t('deviceBans.open.why')}
      button={t('deviceBans.open')}
      ready={ids.length > 0}
      send={(reason) => apiRequest('/v1/admin/device-bans/open', { method: 'POST', body: { ids, reason } })}
      onDone={() => {
        showToast((t) => t('deviceBans.opened'));
        onDone(ids);
      }}
      onClose={onClose}
    >
      <AboutBox>
        <Worded text={(t, locale) => banSentence(t, cause, locale)} />
      </AboutBox>
      {cause.kinds.length > 1 && (
        <TickList
          label={t('deviceBans.open.which')}
          values={kinds}
          options={cause.kinds.map((kind) => ({ value: kind, label: t(`banKind.${kind}` as MessageKey) }))}
          error={kinds.length === 0 ? t('deviceBans.error.kinds') : undefined}
          onChange={setKinds}
        />
      )}
    </WhyDialog>
  );
}

// ─── Looking a number up ────────────────────────────────────────────────

/** A typed number and the bans it has: in the page's memory only. */
function useLookup() {
  const [number, setNumber] = useState('');
  const [found, setFound] = useState<AdminDeviceBan[] | null>(null);
  const [problem, setProblem] = useState<MessageKey | undefined>();
  const [busy, setBusy] = useState(false);
  // Bumped when the box is emptied, so an answer that arrives later is dropped.
  const epoch = useRef(0);

  function clear() {
    epoch.current += 1;
    setNumber('');
    setFound(null);
    setProblem(undefined);
  }

  async function ask() {
    const full = fullNumber(number);
    if (!full || busy) return;
    if (lacksCountryCode(full)) return setProblem('deviceBans.error.phone');
    setBusy(true);
    setProblem(undefined);
    const asked = epoch.current;
    try {
      const { items } = await apiRequest<{ items: AdminDeviceBan[] }>('/v1/admin/device-bans/search', { method: 'POST', body: { phone: full } });
      if (asked === epoch.current) setFound(items);
    } catch (error) {
      const failure = asApiError(error);
      if (failure.errors[0]?.code === 'phone_invalid') setProblem('deviceBans.error.phone');
      else
        showToast(
          (t, locale) =>
            failure.code === 'rate_limited'
              ? t('deviceBans.error.lookupLimit', { count: ADMIN_PHONE_LOOKUPS_PER_HOUR, minutes: Math.max(1, Math.ceil((failure.retryAfterSeconds ?? 60) / 60)) })
              : problemText(failure, t, locale),
          'error',
          6_000,
        );
    } finally {
      setBusy(false);
    }
  }

  return {
    number,
    found,
    problem,
    busy,
    clear,
    ask,
    /** An emptied box ends the lookup: the whole list again. */
    type: (text: string) => {
      if (text === '') return clear();
      setNumber(text);
      setProblem(undefined);
    },
    /** Those that were opened leave what was found. */
    drop: (ids: readonly string[]) => setFound((current) => current?.filter((ban) => !ids.includes(ban.id)) ?? null),
  };
}

function LookupForm({ lookup }: { lookup: ReturnType<typeof useLookup> }) {
  const { t } = useI18n();
  const hint = useSearchHint('deviceBans');
  const id = useId();

  function submit(event: FormEvent) {
    event.preventDefault();
    void lookup.ask();
  }

  return (
    <form role="search" onSubmit={submit} noValidate className="grid min-w-0 gap-1.5 sm:max-w-md">
      <div className="relative min-w-0">
        <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        {/* The digits run left to right in every language; the box itself lies like every other search. */}
        <Input
          type="tel"
          dir="ltr"
          inputMode="tel"
          enterKeyHint="search"
          value={lookup.number}
          onChange={(event) => lookup.type(event.target.value)}
          placeholder={hint.placeholder}
          aria-label={hint.full}
          aria-invalid={Boolean(lookup.problem)}
          aria-describedby={lookup.problem ? `${id}-problem` : undefined}
          autoComplete="off"
          className={cn('h-11 bg-card pl-10 rtl:pr-10 rtl:text-right', lookup.found === null ? 'pr-24 rtl:pl-24' : 'pr-34 rtl:pl-34')}
        />
        <span className="absolute inset-y-1 end-1 flex items-center gap-1">
          {lookup.found !== null && (
            <Button type="button" variant="ghost" size="icon" className="size-9" onClick={lookup.clear} aria-label={t('deviceBans.lookupClear')}>
              <X aria-hidden="true" />
            </Button>
          )}
          <Button type="submit" variant="secondary" size="sm" className="h-9" disabled={lookup.busy || !lookup.number.trim()}>
            {t('common.search')}
          </Button>
        </span>
      </div>
      {lookup.problem && (
        <p id={`${id}-problem`} className="text-[0.8125rem] leading-6 text-destructive">
          {t(lookup.problem)}
        </p>
      )}
    </form>
  );
}
