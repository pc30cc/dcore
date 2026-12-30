import type { AdminTicketDetail, AdminTicketMessage, Locale } from '@app/shared';
import { ChevronUp, Lock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ChatBubble } from '@/components/chat/ChatBubble';
import { LoadError } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { Translate } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { useNow, useTicketMessages } from '@/lib/support';
import { dayHead } from '@/lib/when';

/** Messages by the day they were written, the oldest first. */
function byDay(messages: readonly AdminTicketMessage[], now: number, t: Translate, locale: Locale): { label: string; items: AdminTicketMessage[] }[] {
  const groups: { label: string; items: AdminTicketMessage[] }[] = [];
  for (const message of messages) {
    const label = dayHead(message.at, now, t, locale);
    const last = groups.at(-1);
    if (last?.label === label) last.items.push(message);
    else groups.push({ label, items: [message] });
  }
  return groups;
}

/**
 * The talk itself: the person at the start, the team at the end, its notes
 * in amber. It stands at its newest message and stays there while the
 * keyboard, or what is being written, takes room under it; older messages
 * come in above without moving what is read.
 */
export function Thread({ ticket, team }: { ticket: AdminTicketDetail; team: boolean }) {
  const { t, locale } = useI18n();
  const now = useNow();
  const scroller = useRef<HTMLDivElement>(null);
  const [older, setOlder] = useState(false);
  const pages = useTicketMessages(ticket.id, ticket.messagesCursor, older);
  const earlier = pages.data?.pages.flatMap((page) => page.items) ?? [];
  const seen = new Set<string>();
  // The newest first from the server (the page's 50, then the older ones); drawn the oldest first.
  const all = [...ticket.messages, ...earlier].filter((message) => (seen.has(message.id) ? false : (seen.add(message.id), true))).reverse();
  const more = ticket.messagesCursor !== null && (!older || pages.hasNextPage);

  // What the team has just written is seen, wherever one was reading.
  const newest = ticket.messages[0];
  const written = newest?.author.kind === 'staff' ? newest.id : null;
  const shown = useRef(written);
  useEffect(() => {
    if (written !== null && written !== shown.current) scroller.current?.scrollTo?.({ top: 0 });
    shown.current = written;
  }, [written]);

  return (
    // The column runs from its foot upwards, so its foot is where it opens and where it stays.
    <div
      ref={scroller}
      role="region"
      aria-label={t('ticket.thread')}
      tabIndex={0}
      className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain px-3 py-4 outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ring)]! sm:px-5"
    >
      <div className="grid gap-5">
        {more && (
          <div className="text-center">
            <Button variant="ghost" size="sm" disabled={pages.isFetching} onClick={() => (older ? void pages.fetchNextPage() : setOlder(true))}>
              <ChevronUp aria-hidden="true" />
              {t('ticket.loadOlder')}
            </Button>
          </div>
        )}
        {pages.isError && <LoadError error={pages.error} onRetry={() => void pages.refetch()} />}
        {byDay(all, now, t, locale).map((group) => (
          <div key={group.label} className="grid gap-3">
            <h2 className="flex items-center gap-3 text-xs font-medium text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">{group.label}</h2>
            <ol className="grid gap-2.5">
              {group.items.map((message) => (
                <Bubble key={message.id} message={message} person={ticket.user.name} team={team} />
              ))}
            </ol>
          </div>
        ))}
        {all.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">{t('common.none')}</p>}
      </div>
    </div>
  );
}

/** One of two people: their side says who it is. A team is told whose words they were, and that a note is nobody else's. */
function Bubble({ message, person, team }: { message: AdminTicketMessage; person: string | null; team: boolean }) {
  const { t } = useI18n();
  if (message.author.kind === 'user')
    return (
      <ChatBubble side="start" tone="start" label={<bdi>{person ?? t('users.noName')}</bdi>} labelHidden at={message.at} timeOnly>
        {message.body}
      </ChatBubble>
    );
  const note = message.kind === 'note';
  return (
    <ChatBubble
      side="end"
      tone={note ? 'note' : 'end'}
      label={message.author.admin ? <bdi>{message.author.admin.displayName}</bdi> : t('ticket.author.staffGone')}
      labelHidden={!team && !note}
      badges={
        note && (
          <Badge variant="warning" className="min-h-5 px-2">
            <Lock aria-hidden="true" />
            {t('ticket.note')}
          </Badge>
        )
      }
      at={message.at}
      timeOnly
    >
      {message.body}
    </ChatBubble>
  );
}
