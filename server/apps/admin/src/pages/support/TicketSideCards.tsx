import { SUPPORT_TICKET_TAGS_MAX, type AdminTicketDetail, type AdminTicketHistoryEntry } from '@app/shared';
import { CheckCircle2, FlaskConical, History, Plus, SlidersHorizontal, UserRound, X } from 'lucide-react';
import { useId } from 'react';
import { Link } from 'react-router';
import { Field } from '@/components/form/Field';
import { Badge } from '@/components/ui/badge';
import { NativeSelect } from '@/components/ui/select';
import { UserRef } from '@/components/UserRef';
import { hasMessage, type Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { auditActionLabel } from '@/lib/audit';
import { formatDateTime, listOf } from '@/lib/format';
import { can } from '@/lib/session';
import { isSupportCategory, supportCategories, ticketTitle, useSupportAgents, useSupportTags, type TicketChange } from '@/lib/support';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { StatusBadge } from '../users/parts';
import { SectionCard } from '../users/SectionCard';
import { CategoryBadge, TagChips, TicketStatusBadge, TicketStatusDot } from './parts';

/** The side column of a request's page: the person, the request's details, its history. */

export function PersonCard({ ticket }: { ticket: AdminTicketDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const readsPeople = can(me, 'users.read');
  return (
    <SectionCard title={t('ticket.person')} icon={UserRound}>
      <div className="grid gap-2.5">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <UserRef user={ticket.user} link={readsPeople} wrap size={40} className="min-w-0" />
          <StatusBadge status={ticket.user.status} className="mt-1" />
        </div>
        {ticket.test && (
          <Badge variant="outline">
            <FlaskConical aria-hidden="true" />
            {t('support.test')}
          </Badge>
        )}
      </div>
      <div className="grid gap-1.5 border-t pt-4">
        <h3 className="text-[0.8125rem] font-medium text-muted-foreground">{t('ticket.others')}</h3>
        {ticket.others.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('ticket.othersNone')}</p>
        ) : (
          <ul className="-mx-2 grid gap-0.5 text-sm">
            {ticket.others.map((other) => (
              <li key={other.id}>
                <Link to={`/support/${other.id}`} className="grid gap-1.5 rounded-lg px-2 py-2 transition-colors hover:bg-muted">
                  <span className="truncate font-semibold">
                    <bdi>{ticketTitle(other, t)}</bdi>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground tabular-nums">
                    <TicketStatusBadge status={other.status} className="min-h-5 px-2" />
                    <span>{formatDateTime(other.lastMessageAt, locale)}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </SectionCard>
  );
}

/** Category, tags and assignee; each change is one write naming the rev it was made from. Read-only text without `support.write` or once the account is erased. */
export function DetailsCard({ ticket, writer, busy, change }: { ticket: AdminTicketDetail; writer: boolean; busy: boolean; change: (body: Omit<TicketChange, 'rev'>) => Promise<boolean> }) {
  const { t } = useI18n();
  const id = useId();
  const editable = writer && ticket.canReply;
  const tags = useSupportTags();
  const agents = useSupportAgents(editable);
  const known = tags.data?.items ?? [];
  const addable = known.filter((tag) => tag.active && !ticket.tags.includes(tag.id));
  const full = ticket.tags.length >= SUPPORT_TICKET_TAGS_MAX;
  // The assignee stays a choice even when it no longer answers requests (a disabled admin).
  const agentList = [...(agents.data?.items ?? [])];
  if (ticket.assignee && !agentList.some((agent) => agent.id === ticket.assignee?.id)) agentList.unshift(ticket.assignee);

  return (
    <SectionCard title={t('ticket.details')} icon={SlidersHorizontal}>
      <div className="grid gap-5 text-sm">
        <Field id={`${id}-category`} label={t('ticket.category')}>
          {(control) =>
            editable ? (
              <NativeSelect {...control} value={ticket.category} disabled={busy} onChange={(event) => isSupportCategory(event.target.value) && void change({ category: event.target.value })}>
                {supportCategories.map((code) => (
                  <option key={code} value={code}>
                    {t(`supportCategory.${code}`)}
                  </option>
                ))}
              </NativeSelect>
            ) : (
              <span id={control.id}>
                <CategoryBadge category={ticket.category} />
              </span>
            )
          }
        </Field>
        <Field id={`${id}-assignee`} label={t('ticket.assignee')}>
          {(control) =>
            editable ? (
              <NativeSelect {...control} value={ticket.assignee?.id ?? ''} disabled={busy || agents.isPending} onChange={(event) => void change({ assignee: event.target.value || null })}>
                <option value="">{t('ticket.nobody')}</option>
                {agentList.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.displayName}
                  </option>
                ))}
              </NativeSelect>
            ) : (
              <span id={control.id}>{ticket.assignee ? <bdi>{ticket.assignee.displayName}</bdi> : <span className="text-muted-foreground">{t('ticket.nobody')}</span>}</span>
            )
          }
        </Field>
        <Field id={`${id}-tags`} label={t('ticket.tags')} hint={editable && full ? t('ticket.tagsMax', { count: SUPPORT_TICKET_TAGS_MAX }) : undefined}>
          {(control) => (
            <div className="grid gap-2">
              {ticket.tags.length === 0 ? (
                <span className="text-muted-foreground">{t('ticket.tagsNone')}</span>
              ) : editable ? (
                <ul className="flex flex-wrap gap-1.5" aria-label={t('ticket.tags')}>
                  {ticket.tags.map((tagId) => {
                    const tag = known.find((item) => item.id === tagId);
                    const name = tag?.name ?? String(tagId);
                    return (
                      <li key={tagId}>
                        <Badge variant={tag?.active === false ? 'muted' : 'outline'} className="min-h-7 gap-1 bg-card py-0 ps-3 pe-1 text-[0.8125rem] font-medium">
                          <bdi>{name}</bdi>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void change({
                                tags: ticket.tags.filter((other) => other !== tagId),
                              })
                            }
                            aria-label={t('ticket.removeTag', { name })}
                            className="grid size-5 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50 [&>svg]:size-3"
                          >
                            <X aria-hidden="true" />
                          </button>
                        </Badge>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <TagChips ids={ticket.tags} tags={known} />
              )}
              {editable && !full && addable.length > 0 && (
                <div className="relative">
                  <Plus className="pointer-events-none absolute start-3 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                  <NativeSelect
                    {...control}
                    aria-label={t('ticket.addTag')}
                    value=""
                    disabled={busy}
                    onChange={(event) => {
                      const tagId = Number(event.target.value);
                      if (tagId > 0) void change({ tags: [...ticket.tags, tagId] });
                    }}
                    // An invitation, not a value: the dashed edge (still the field's 3:1 ink) and the plus.
                    className="border-dashed ps-9 text-muted-foreground"
                  >
                    <option value="">{t('ticket.addTag')}</option>
                    {addable.map((tag) => (
                      <option key={tag.id} value={String(tag.id)}>
                        {tag.name}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              )}
            </div>
          )}
        </Field>
      </div>
    </SectionCard>
  );
}

/** A history line's sentence: who did what, never a message's text. */
function historyText(entry: AdminTicketHistoryEntry, t: Translate, locale: Parameters<typeof listOf>[1]): string {
  const name = entry.admin?.displayName ?? t('audit.system');
  switch (entry.action) {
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

export function HistoryCard({ ticket }: { ticket: AdminTicketDetail }) {
  const { t, locale } = useI18n();
  return (
    <SectionCard title={t('ticket.history')} icon={History}>
      {ticket.firstResponseAt && (
        <p className="flex items-start gap-2 rounded-lg bg-muted px-3 py-2.5 text-[0.8125rem] text-secondary-foreground">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
          <span className="tabular-nums">
            {t('ticket.firstResponse', {
              time: formatDateTime(ticket.firstResponseAt, locale),
            })}
          </span>
        </p>
      )}
      {ticket.history.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('ticket.history.empty')}</p>
      ) : (
        // A timeline: the newest entry's dot in the accent, the older ones hollow, a hairline between them.
        <ul className="grid text-sm">
          {ticket.history.map((entry, index) => (
            <li
              key={entry.id}
              className={cn('relative grid gap-1 ps-6 pb-4 last:pb-0', 'before:absolute before:start-[4.5px] before:top-[1.1rem] before:bottom-0 before:w-px before:bg-border last:before:hidden')}
            >
              <span
                aria-hidden="true"
                className={cn('absolute start-0 top-[0.4rem] size-2.5 rounded-full', index === 0 ? 'bg-primary ring-[3px] ring-primary-soft' : 'border-[1.5px] border-muted-foreground/55 bg-card')}
              />
              <span className="font-medium">{historyText(entry, t, locale)}</span>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                <time dateTime={entry.at}>{formatDateTime(entry.at, locale)}</time>
                {entry.status && entry.action === 'ticket.update' && entry.changed?.includes('status') && <TicketStatusDot status={entry.status} className="text-xs" />}
                {entry.changed?.includes('assignee') && entry.assignee !== undefined && (
                  <span>
                    {t('ticket.assignedTo', {
                      name: entry.assignee?.displayName ?? t('ticket.nobody'),
                    })}
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
