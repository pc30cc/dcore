import { SUPPORT_TICKET_TAGS_MAX, type AdminTicketDetail, type AdminTicketHistoryEntry } from '@app/shared';
import { ChevronRight, Gift, History, MessagesSquare, Plus } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { NativeSelect } from '@/components/ui/select';
import { Avatar } from '@/components/UserRef';
import { hasMessage, type Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { auditActionLabel } from '@/lib/audit';
import { formatDate, formatDateTime, joinFacts, languageName, listOf } from '@/lib/format';
import { mayGift } from '@/lib/grants';
import { keptText, planName } from '@/lib/people';
import { purchaseStateTone, type PurchaseState } from '@/lib/purchases';
import { can } from '@/lib/session';
import { isSupportCategory, supportCategories, ticketTitle, useNow, useSupportAgents, useSupportTags, type TicketChange } from '@/lib/support';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { lastVisit, since } from '@/lib/when';
import { cityName, personFacts } from '@/lib/who';
import { PurchaseStateDot } from '../revenue/parts';
import { Bought } from '../users/Bought';
import { Fact, Facts } from '../users/Facts';
import { Fold } from '../users/Fold';
import { StatusBadge } from '../users/parts';
import { CategoryBadge, TagChips, TicketStatusDot } from './parts';

export interface TicketSideProps {
  ticket: AdminTicketDetail;
  team: boolean;
  /** May change requests. */
  writer: boolean;
  busy: boolean;
  change: (body: Omit<TicketChange, 'rev'>) => Promise<boolean>;
  onGift: () => void;
  /** In a sheet, which is a card already: parts under each other instead of cards. */
  flat?: boolean;
}

/**
 * Beside a talk: who this is with their plan and what they bought last, a
 * gift and their chats a press away; what else they asked; what the request
 * is about; and, folded, what was done with it.
 */
export function TicketSide({ flat = false, ...props }: TicketSideProps) {
  const { ticket } = props;
  const part = flat ? 'min-w-0' : 'min-w-0 overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-card';
  return (
    <div className={flat ? '-mx-6 divide-y border-y' : 'grid min-w-0 content-start gap-4'}>
      <section className={part}>
        <Person {...props} />
      </section>
      {ticket.others.length > 0 && (
        <section className={part}>
          <Others ticket={ticket} />
        </section>
      )}
      <section className={part}>
        <Details {...props} flat={flat} />
      </section>
      <div className={part}>
        <Happened ticket={ticket} />
      </div>
    </div>
  );
}

function Title({ children }: { children: ReactNode }) {
  return <h2 className="px-4 pt-4 text-card-title font-bold sm:px-5">{children}</h2>;
}

/** Whether a purchase did not go as it should: it waits, is at risk, or its money went back. What is asked about is often this. */
const troubled = (state: PurchaseState) => purchaseStateTone[state] === 'amber' || purchaseStateTone[state] === 'red';

/** Who writes: the face, how old, where; their plan, what they bought last, when they were last here. */
function Person({ ticket, onGift }: TicketSideProps) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const now = useNow();
  const { user, person, lastPurchase } = ticket;
  const gone = user.status === 'purged';
  const name = user.name ?? t('users.noName');
  const city = cityName(person?.city, locale);
  const facts = person ? [...personFacts(person, t), ...(city ? [city] : [])] : [];
  const gives = person !== undefined && mayGift(me) && user.status !== 'deleted';
  const chats = !gone && can(me, 'users.chats');
  const paid = keptText(lastPurchase?.paid, t, locale);
  return (
    <>
      <div className="flex min-w-0 items-center gap-3.5 px-4 pt-4 pb-3 sm:px-5">
        <Avatar url={user.photoUrl} size={56} />
        <div className="grid min-w-0 flex-1 justify-items-start gap-0.5">
          <h2 className="flex max-w-full min-w-0 items-center text-card-title font-bold">
            {can(me, 'users.read') && !gone ? (
              <Link to={`/users/${user.id}`} className="flex min-w-0 items-center rounded-sm underline-offset-4 hover:underline max-sm:min-h-10 max-sm:min-w-10">
                <bdi className="truncate">{name}</bdi>
              </Link>
            ) : (
              <bdi className="truncate">{name}</bdi>
            )}
          </h2>
          {facts.length > 0 && <p className="max-w-full truncate text-[0.8125rem] leading-[1.6] text-muted-foreground">{joinFacts(facts, locale)}</p>}
          {user.status !== 'active' && <StatusBadge status={user.status} className="mt-1" />}
        </div>
      </div>
      {person && (
        <Facts className="border-t">
          <Fact label={t('users.col.plan')}>
            {person.plan ? (
              <Two under={t(person.plan.renews ? 'user.plan.renews' : 'user.plan.until', { date: formatDate(person.plan.until, locale) })}>{planName(person.plan, locale)}</Two>
            ) : (
              <span className="font-normal text-muted-foreground">{t('users.noPlan')}</span>
            )}
          </Fact>
          {lastPurchase !== undefined && (
            <Fact label={t('ticket.lastPurchase')}>
              {lastPurchase === null ? (
                <span className="font-normal text-muted-foreground">{t('ticket.noPurchase')}</span>
              ) : (
                <Two
                  under={joinFacts([since(lastPurchase.at, now, t), ...(paid ? [paid] : [])], locale)}
                  mark={troubled(lastPurchase.state) && <PurchaseStateDot state={lastPurchase.state} className="mt-1" />}
                >
                  {can(me, 'billing.read') ? (
                    <Link to={`/revenue/purchases/${lastPurchase.id}`} className="rounded-sm underline-offset-4 hover:underline max-sm:-my-2.5 max-sm:inline-block max-sm:py-2.5">
                      <Bought purchase={lastPurchase} />
                    </Link>
                  ) : (
                    <Bought purchase={lastPurchase} />
                  )}
                </Two>
              )}
            </Fact>
          )}
          <Fact label={t('users.col.lastActive')}>{lastVisit(person, now, t)}</Fact>
        </Facts>
      )}
      {(gives || chats) && (
        <div className="flex flex-wrap gap-2 border-t px-4 py-3.5 *:flex-1 sm:px-5">
          {gives && (
            <Button variant="outline" onClick={onGift}>
              <Gift aria-hidden="true" />
              {t('gift.give')}
            </Button>
          )}
          {chats && (
            // This request is the reason their chats may be opened for.
            <Button variant="outline" asChild>
              <Link to={`/users/${user.id}?tab=chats`} state={{ opens: `ticket-${ticket.id}` }}>
                <MessagesSquare aria-hidden="true" />
                {t('ticket.chats')}
              </Link>
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/** A value and the quiet line under it. */
function Two({ under, mark, children }: { under: string; mark?: ReactNode; children: ReactNode }) {
  return (
    <span className="grid justify-items-end">
      <span>{children}</span>
      <span className="text-xs leading-5 font-normal text-muted-foreground">{under}</span>
      {mark}
    </span>
  );
}

function Others({ ticket }: { ticket: AdminTicketDetail }) {
  const { t, locale } = useI18n();
  const now = useNow();
  return (
    <>
      <Title>{t('ticket.others')}</Title>
      <ul className="grid gap-0.5 p-1.5">
        {ticket.others.map((other) => (
          <li key={other.id} className="grid">
            <Link to={`/support/${other.id}`} className="flex min-h-13 items-center gap-3 rounded-xl px-2.5 py-1.5 transition-colors duration-160 ease-standard hover:bg-accent sm:px-3.5">
              <span className="grid min-w-0 flex-1">
                <bdi className="truncate text-sm leading-6 font-medium">{ticketTitle(other, t)}</bdi>
                <span className="text-xs leading-5 text-muted-foreground">{joinFacts([t(`ticketStatus.${other.status}`), since(other.lastMessageAt, now, t)], locale)}</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

/** What it is about, its tags and, for a team, whose it is: each change is one write from the state it was seen in. To be read only without the permission, or once the account is erased. */
function Details({ ticket, team, writer, busy, change, flat }: TicketSideProps) {
  const { t, locale } = useI18n();
  const id = useId();
  const editable = writer && ticket.canReply;
  const row = 'flex min-h-11 items-center justify-between gap-4 py-1.5 text-sm';
  const name = 'shrink-0 text-[0.8125rem] text-muted-foreground';
  return (
    <>
      {/* A phone's bar cuts what they wrote over it short: here it stands whole. */}
      <Title>{(flat && ticket.subject?.trim() && <bdi>{ticket.subject.trim()}</bdi>) || t('ticket.details')}</Title>
      <div className="grid px-4 pt-1.5 pb-2.5 sm:px-5">
        <div className={row}>
          <label htmlFor={`${id}-category`} className={name}>
            {t('ticket.category')}
          </label>
          {editable ? (
            <NativeSelect id={`${id}-category`} value={ticket.category} disabled={busy} onChange={(event) => isSupportCategory(event.target.value) && void change({ category: event.target.value })} className="max-w-52">
              {supportCategories.map((code) => (
                <option key={code} value={code}>
                  {t(`supportCategory.${code}`)}
                </option>
              ))}
            </NativeSelect>
          ) : (
            <span id={`${id}-category`}>
              <CategoryBadge category={ticket.category} />
            </span>
          )}
        </div>
        {team && <Assignee id={`${id}-assignee`} row={row} name={name} ticket={ticket} editable={editable} busy={busy} change={change} />}
        <Tags row={row} name={name} ticket={ticket} editable={editable} busy={busy} change={change} />
        <dl className="grid">
          <div className={row}>
            <dt className={name}>{t('ticket.began')}</dt>
            <dd className="text-end font-medium">{formatDateTime(ticket.createdAt, locale)}</dd>
          </div>
          {ticket.store && (
            <div className={row}>
              <dt className={name}>{t('ticket.from')}</dt>
              <dd className="text-end font-medium">{t(`store.${ticket.store}`)}</dd>
            </div>
          )}
          {ticket.locale && (
            <div className={row}>
              <dt className={name}>{t('ticket.language')}</dt>
              <dd className="text-end font-medium">{languageName(ticket.locale, locale)}</dd>
            </div>
          )}
        </dl>
      </div>
    </>
  );
}

interface RowProps {
  row: string;
  name: string;
  ticket: AdminTicketDetail;
  editable: boolean;
  busy: boolean;
  change: TicketSideProps['change'];
}

function Assignee({ id, row, name, ticket, editable, busy, change }: RowProps & { id: string }) {
  const { t } = useI18n();
  const agents = useSupportAgents();
  // Whose it is stays a choice even when they no longer answer requests.
  const list = [...(agents.data?.items ?? [])];
  if (ticket.assignee && !list.some((agent) => agent.id === ticket.assignee?.id)) list.unshift(ticket.assignee);
  return (
    <div className={row}>
      <label htmlFor={id} className={name}>
        {t('ticket.assignee')}
      </label>
      {editable ? (
        <NativeSelect id={id} value={ticket.assignee?.id ?? ''} disabled={busy || agents.isPending} onChange={(event) => void change({ assignee: event.target.value || null })} className="max-w-52">
          <option value="">{t('ticket.nobody')}</option>
          {list.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.displayName}
            </option>
          ))}
        </NativeSelect>
      ) : (
        <span id={id} className="font-medium">
          <bdi>{ticket.assignee?.displayName ?? t('ticket.nobody')}</bdi>
        </span>
      )}
    </div>
  );
}

/** The request's tags, and behind one press all there are, each to put on it or take off. */
function Tags({ row, name, ticket, editable, busy, change }: RowProps) {
  const { t, dir } = useI18n();
  const known = useSupportTags().data?.items ?? [];
  // A tag that was turned off is offered only where it is still on the request, to take it off.
  const offered = known.filter((tag) => tag.active || ticket.tags.includes(tag.id));
  const full = ticket.tags.length >= SUPPORT_TICKET_TAGS_MAX;
  // Nothing to say and nothing to choose from: no line for it.
  if (ticket.tags.length === 0 && (!editable || offered.length === 0)) return null;
  return (
    <div className={cn(row, 'flex-wrap')}>
      <span className={name}>{t('ticket.tags')}</span>
      <span className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        <TagChips ids={ticket.tags} tags={known} className="justify-end" />
        {editable && offered.length > 0 && (
          <DropdownMenu dir={dir}>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" disabled={busy} aria-label={t('ticket.addTag')} title={t('ticket.addTag')} className="size-7 rounded-full border-dashed shadow-none max-sm:size-10">
                <Plus aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-80 min-w-52 overflow-y-auto">
              {full && <DropdownMenuLabel className="text-xs text-muted-foreground">{t('ticket.tagsMax', { count: SUPPORT_TICKET_TAGS_MAX })}</DropdownMenuLabel>}
              {offered.map((tag) => {
                const on = ticket.tags.includes(tag.id);
                return (
                  <DropdownMenuCheckboxItem
                    key={tag.id}
                    checked={on}
                    disabled={full && !on}
                    onCheckedChange={() => void change({ tags: on ? ticket.tags.filter((it) => it !== tag.id) : [...ticket.tags, tag.id] })}
                  >
                    <bdi>{tag.active ? tag.name : t('support.filter.tagOff', { name: tag.name })}</bdi>
                  </DropdownMenuCheckboxItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </span>
    </div>
  );
}

/** A line of the history as a sentence: who did what, never what was written. */
function historyText(entry: AdminTicketHistoryEntry, t: Translate, locale: Parameters<typeof listOf>[1]): string {
  const name = entry.admin?.displayName ?? t('audit.system');
  switch (entry.action) {
    case 'ticket.start':
      return t('ticket.history.start', { name });
    case 'ticket.reply':
      return t(entry.status === 'closed' ? 'ticket.history.replyClosed' : 'ticket.history.reply', { name });
    case 'ticket.note':
      return t('ticket.history.note', { name });
    case 'ticket.update':
      return t('ticket.history.update', {
        name,
        fields: listOf(
          (entry.changed ?? []).map((field) => t(`ticket.field.${field}`)),
          locale,
        ),
      });
    default:
      return hasMessage(`auditAction.${entry.action}`) ? auditActionLabel(entry.action, t) : entry.action;
  }
}

/** Who did what with it, the newest first, and when it was first answered. */
function Happened({ ticket }: { ticket: AdminTicketDetail }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <Fold icon={History} title={t('ticket.history')} open={open} onToggle={() => setOpen(!open)}>
      <div className="grid gap-3.5 px-4 py-4 text-sm sm:px-5">
        {ticket.firstResponseAt && <p className="text-[0.8125rem] text-muted-foreground">{t('ticket.firstResponse', { time: formatDateTime(ticket.firstResponseAt, locale) })}</p>}
        {ticket.history.length === 0 ? (
          <p className="text-muted-foreground">{t('ticket.history.empty')}</p>
        ) : (
          <ul className="grid gap-3.5">
            {ticket.history.map((entry) => (
              <li key={entry.id} className="grid gap-0.5">
                <span className="leading-6 font-medium">{historyText(entry, t, locale)}</span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <time dateTime={entry.at}>{formatDateTime(entry.at, locale)}</time>
                  {entry.status && entry.action === 'ticket.update' && entry.changed?.includes('status') && <TicketStatusDot status={entry.status} className="text-xs" />}
                  {entry.changed?.includes('assignee') && entry.assignee !== undefined && <Badge variant="muted">{entry.assignee ? t('ticket.assignedTo', { name: entry.assignee.displayName }) : t('ticket.nobody')}</Badge>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Fold>
  );
}
