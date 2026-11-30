import { SUPPORT_TICKET_TAGS_MAX, type AdminTicketDetail, type AdminTicketHistoryEntry } from '@app/shared';
import { X } from 'lucide-react';
import { useId } from 'react';
import { Link } from 'react-router';
import { Field } from '@/components/form/Field';
import { Badge, StatusDot } from '@/components/ui/badge';
import { NativeSelect } from '@/components/ui/select';
import { UserRef } from '@/components/UserRef';
import { hasMessage, type Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { auditActionLabel } from '@/lib/audit';
import { formatDateTime, listOf } from '@/lib/format';
import { can } from '@/lib/session';
import { isSupportCategory, supportCategories, ticketTitle, useSupportAgents, useSupportTags, type TicketChange } from '@/lib/support';
import { useSession } from '@/lib/useSession';
import { statusTone } from '@/lib/users';
import { SectionCard } from '../users/SectionCard';
import { CategoryBadge, TagChips, TicketStatusDot } from './parts';

/** The side column of a request's page: the person, the request's details, its history. */

export function PersonCard({ ticket }: { ticket: AdminTicketDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const readsPeople = can(me, 'users.read');
  return (
    <SectionCard title={t('ticket.person')}>
      <UserRef user={ticket.user} link={readsPeople} wrap />
      <div className="flex flex-wrap items-center gap-2">
        <StatusDot tone={statusTone[ticket.user.status]}>{t(`status.account.${ticket.user.status}`)}</StatusDot>
        {ticket.test && <Badge variant="warning">{t('support.test')}</Badge>}
      </div>
      <div className="grid gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">{t('ticket.others')}</h3>
        {ticket.others.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('ticket.othersNone')}</p>
        ) : (
          <ul className="grid gap-1 text-sm">
            {ticket.others.map((other) => (
              <li key={other.id}>
                <Link to={`/support/${other.id}`} className="grid gap-0.5 rounded-md px-1.5 py-1 outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50">
                  <span className="truncate font-medium">
                    <bdi>{ticketTitle(other, t)}</bdi>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                    <TicketStatusDot status={other.status} className="text-xs" />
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
export function DetailsCard({
  ticket,
  writer,
  busy,
  change,
}: {
  ticket: AdminTicketDetail;
  writer: boolean;
  busy: boolean;
  change: (body: Omit<TicketChange, 'rev'>) => Promise<boolean>;
}) {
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
    <SectionCard title={t('ticket.details')}>
      <div className="grid gap-4 text-sm">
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
                        <Badge variant={tag?.active === false ? 'muted' : 'outline'} className="gap-0.5 py-0 pe-0.5 font-normal">
                          <bdi>{name}</bdi>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void change({ tags: ticket.tags.filter((other) => other !== tagId) })}
                            aria-label={t('ticket.removeTag', { name })}
                            className="grid size-5 place-items-center rounded-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50 [&>svg]:size-3"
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
                <NativeSelect
                  {...control}
                  aria-label={t('ticket.addTag')}
                  value=""
                  disabled={busy}
                  onChange={(event) => {
                    const tagId = Number(event.target.value);
                    if (tagId > 0) void change({ tags: [...ticket.tags, tagId] });
                  }}
                >
                  <option value="">{t('ticket.addTag')}</option>
                  {addable.map((tag) => (
                    <option key={tag.id} value={String(tag.id)}>
                      {tag.name}
                    </option>
                  ))}
                </NativeSelect>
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
      return t('ticket.history.update', { name, fields: listOf((entry.changed ?? []).map((field) => t(`ticket.field.${field}`)), locale) });
    default:
      return hasMessage(`auditAction.${entry.action}`) ? auditActionLabel(entry.action, t) : entry.action;
  }
}

export function HistoryCard({ ticket }: { ticket: AdminTicketDetail }) {
  const { t, locale } = useI18n();
  return (
    <SectionCard title={t('ticket.history')}>
      {ticket.firstResponseAt && <p className="text-sm text-muted-foreground">{t('ticket.firstResponse', { time: formatDateTime(ticket.firstResponseAt, locale) })}</p>}
      {ticket.history.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('ticket.history.empty')}</p>
      ) : (
        <ul className="grid gap-3 text-sm">
          {ticket.history.map((entry) => (
            <li key={entry.id} className="grid gap-0.5">
              <span>{historyText(entry, t, locale)}</span>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                <time dateTime={entry.at}>{formatDateTime(entry.at, locale)}</time>
                {entry.status && entry.action === 'ticket.update' && entry.changed?.includes('status') && <TicketStatusDot status={entry.status} className="text-xs" />}
                {entry.changed?.includes('assignee') && entry.assignee !== undefined && <span>{t('ticket.assignedTo', { name: entry.assignee?.displayName ?? t('ticket.nobody') })}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
