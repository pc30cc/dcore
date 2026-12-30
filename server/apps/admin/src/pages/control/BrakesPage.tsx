import { isBrakeId, type BrakeId } from '@app/shared';
import { BellOff, BellRing, Info, MoonStar, Server, Smartphone, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { openNow } from '@/components/control/brakes';
import { rowId } from '@/components/control/row';
import { namesOf } from '@/components/control/undo';
import { controlTitle } from '@/components/control/words';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadError } from '@/components/QueryState';
import { Skeleton } from '@/components/ui/skeleton';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { closedAt, useBrakes, type ClosedNow } from '@/lib/brakes';
import { clockSkew, useNow } from '@/lib/clock';
import { formatNumber } from '@/lib/format';
import { can } from '@/lib/session';
import { useStatsLive } from '@/lib/stats';
import { useSession } from '@/lib/useSession';
import { motionBehavior } from '@/lib/useSelectedInView';
import { BrakeDialog } from './BrakeDialog';
import { BrakeRow } from './BrakeRow';

const WHOLE: BrakeId = 'app.closed';
/** What people do in the app, and what the app sends them. The whole app stands over both. */
const PEOPLE: readonly BrakeId[] = ['open.signups', 'open.uploads', 'open.first_messages', 'calls.voice', 'calls.video', 'open.sales'];
const SENT: readonly BrakeId[] = ['open.campaigns', 'open.pushes'];

/**
 * `/control/brakes`: something is wrong, and it has to stop now. One row a
 * thing, each with what people see while it is closed and what goes on. For
 * how long is chosen before the button, and nothing else ends it.
 * `#open.sales` leads to a row, and `?close=open.sales` asks at once for how
 * long (the search over everything does).
 */
export function BrakesPage() {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const { hash } = useLocation();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const query = useBrakes();
  const live = useStatsLive(can(me, 'dashboard.read'));
  const list = query.data;
  const online = live.data?.online;
  const may = can(me, 'config.write');
  const [busy, setBusy] = useState(false);

  const asked = params.get('close');
  const asking = may && list && asked !== null && isBrakeId(asked) ? asked : null;
  const now = useNow(asking !== null || (list?.items.some((item) => item.closed) ?? false));
  const nowMs = now + clockSkew(list?.at, query.dataUpdatedAt);
  const shut = new Map<BrakeId, ClosedNow>(closedAt(list?.items.filter((item) => item.closed), nowMs).map((it) => [it.id, it]));

  // Somebody else closed or opened one meanwhile: the answer every page waits for says so, and this page reads the rest.
  const { refetch } = query;
  const differs = list !== undefined && live.data?.closed !== undefined && live.dataUpdatedAt > query.dataUpdatedAt && shapeOf(live.data.closed) !== shapeOf(list.items.filter((item) => item.closed));
  useEffect(() => {
    if (differs) void refetch();
  }, [differs, refetch]);

  // A link to one of them (`#open.sales`) leads to its row, which glows once.
  const anchor = decodeURIComponent(hash.slice(1));
  const linked = list && isBrakeId(anchor) ? anchor : null;
  const [found, setFound] = useState<BrakeId | null>(null);
  const [followed, setFollowed] = useState<BrakeId | null>(null);
  if (linked !== followed) {
    setFollowed(linked);
    setFound(linked);
  }
  useEffect(() => {
    if (linked === null) return;
    document.getElementById(rowId(linked))?.scrollIntoView({ behavior: motionBehavior(), block: 'center' });
    const timer = window.setTimeout(() => setFound(null), 1_700);
    return () => window.clearTimeout(timer);
  }, [linked]);

  const ask = (id: BrakeId | null) => setParams(id === null ? {} : { close: id }, { replace: true, preventScrollReset: true });
  // What was asked last stands while its dialog leaves the screen; each time one is asked it starts anew.
  const [question, setQuestion] = useState<{ id: BrakeId | null; asked: BrakeId | null; times: number }>({ id: null, asked: null, times: 0 });
  if (question.asked !== asking) setQuestion(asking === null ? { ...question, asked: null } : { id: asking, asked: asking, times: question.times + 1 });

  const page = useRef<HTMLDivElement>(null);
  async function open(id: BrakeId) {
    setBusy(true);
    const opened = await openNow([id], () => void navigate('/control/changes'));
    setBusy(false);
    // «باز کن» went with the red row: the keyboard stays at the same one.
    if (opened) requestAnimationFrame(() => document.activeElement === document.body && page.current?.querySelector<HTMLElement>(`[id="${rowId(id)}"] button`)?.focus());
  }

  const row = (id: BrakeId, note?: string) => {
    const brake = list?.items.find((item) => item.id === id);
    return brake && <BrakeRow key={id} brake={brake} shut={shut.get(id)} nowMs={nowMs} may={may} busy={busy} found={found === id} note={note} onClose={() => ask(id)} onOpen={() => void open(id)} />;
  };

  const closed = [...shut.keys()];
  const words = list?.message.fa;
  /** Whom closing the app would meet; while it is closed, what they read. */
  const about = shut.has(WHOLE) ? (words ? t('brakes.message.now', { text: words }) : undefined) : online ? t('brakes.online', { n: formatNumber(online, locale) }) : undefined;
  const lead = shut.has(WHOLE) ? t('brakes.lead.app') : closed.length === 0 ? t('brakes.lead.open') : closed.length <= 2 ? t('brakes.lead.names', { name: namesOf(closed)(t, locale) }) : t('brakes.lead.closed', { n: closed.length });

  return (
    <div ref={page} className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader title={t('brakes.title')} description={list && lead} />
      {list && !may && (
        <p className="flex items-center gap-2.5 rounded-2xl border bg-card px-4 py-3.5 text-sm leading-6 text-secondary-foreground shadow-card sm:px-5">
          <Info className="size-4.5 shrink-0 text-muted-foreground" strokeWidth={1.9} aria-hidden="true" />
          {t('brakes.readOnly')}
        </p>
      )}
      {query.isPending ? (
        <BrakesSkeleton />
      ) : !list ? (
        <LoadError error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <Group label={controlTitle(t, WHOLE)}>{row(WHOLE, about)}</Group>
          <div className="grid grid-cols-1 items-start gap-4 sm:gap-5 xl:grid-cols-[minmax(0,1.38fr)_minmax(0,1fr)]">
            <Group title={t('brakes.group.people')}>{PEOPLE.map((id) => row(id))}</Group>
            <div className="grid min-w-0 gap-4 sm:gap-5">
              <Group title={t('brakes.group.sent')}>{SENT.map((id) => row(id))}</Group>
              <HowSoon reminds={list.reminds} />
            </div>
          </div>
        </>
      )}
      {question.id !== null && list && <BrakeDialog key={question.times} id={question.id} open={asking !== null} closed={shut.has(question.id)} list={list} nowMs={nowMs} onClose={() => ask(null)} />}
    </div>
  );
}

/** What is closed and until when, as one word to compare two answers by. */
const shapeOf = (closed: readonly { id: string; until: string | null }[]) =>
  closed
    .map(({ id, until }) => `${id}:${until ?? ''}`)
    .sort()
    .join(' ');

function Group({ title, label, children }: { title?: string; label?: string | undefined; children: ReactNode }) {
  return (
    <section aria-label={label ?? title} className="min-w-0 overflow-hidden rounded-2xl border bg-card shadow-card">
      {title && <h2 className="text-card-title flex min-h-14 items-center border-b px-4 py-3 font-semibold sm:px-5">{title}</h2>}
      <ul className="divide-y">{children}</ul>
    </section>
  );
}

const SOON: readonly { icon: LucideIcon; text: MessageKey }[] = [
  { icon: Server, text: 'brakes.soon.server' },
  { icon: Smartphone, text: 'brakes.soon.open' },
  { icon: MoonStar, text: 'brakes.soon.others' },
];

/** How soon a brake works, and what reminds of one that was forgotten: the strip alone where alerts have nowhere to go. */
function HowSoon({ reminds }: { reminds: boolean }) {
  const { t } = useI18n();
  const lines = [...SOON, reminds ? ({ icon: BellRing, text: 'brakes.soon.reminder' } as const) : ({ icon: BellOff, text: 'brakes.soon.noReminder' } as const)];
  return (
    <section aria-label={t('brakes.group.how')} className="min-w-0 rounded-2xl border bg-card px-4 py-4 shadow-card sm:px-5">
      <h2 className="text-card-title font-semibold">{t('brakes.group.how')}</h2>
      <ul className="mt-2.5 grid gap-2.5">
        {lines.map(({ icon: Icon, text }) => (
          <li key={text} className="flex items-start gap-3 text-[0.8125rem] leading-[1.7] text-secondary-foreground">
            <Icon className="mt-[3px] size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            {t(text)}
          </li>
        ))}
      </ul>
    </section>
  );
}

function BrakesSkeleton() {
  const { t } = useI18n();
  const rows = (n: number) => (
    <div className="divide-y rounded-2xl border bg-card shadow-card">
      {Array.from({ length: n }, (_, i) => (
        <div key={i} className="flex min-h-20 items-center gap-3.5 px-5">
          <Skeleton className="size-9 rounded-[11px]" />
          <div className="grid flex-1 gap-2">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-3 w-3/5" />
          </div>
          <Skeleton className="h-9 w-16 rounded-lg" />
        </div>
      ))}
    </div>
  );
  return (
    <div className="grid gap-5" aria-busy="true">
      <span className="sr-only">{t('common.loading')}</span>
      {rows(1)}
      <div aria-hidden="true" className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.38fr)_minmax(0,1fr)]">
        {rows(6)}
        {rows(2)}
      </div>
    </div>
  );
}
