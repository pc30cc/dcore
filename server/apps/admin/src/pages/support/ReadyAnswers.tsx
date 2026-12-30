import type { AdminSupportReply, Locale, SupportCategory } from '@app/shared';
import { MessageSquarePlus, Search } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { Link } from 'react-router';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n } from '@/i18n/useI18n';
import { can } from '@/lib/session';
import { fillName, repliesFor, replyText, useSupportReplies } from '@/lib/support';
import { useSession } from '@/lib/useSession';
import { cn } from '@/lib/utils';
import { ReadyAnswersDialog } from './ReadyAnswersDialog';

/** This many stand in the row; the rest are behind the search. */
const IN_ROW = 12;

/** What a ready answer puts in the message: its text with the person's name in it, and the language it is in when it is not theirs. */
export interface ReadyText {
  text: string;
  fallback: Locale | null;
}

export interface ReadyAnswersProps {
  /** The kind of the request that is answered; `null` for a message that is of no kind yet. */
  category: SupportCategory | null;
  locale: Locale | null;
  name: string | null;
  disabled?: boolean;
  onPick: (ready: ReadyText) => void;
  /** With `--edge`, how far the side of the screen or of the dialog is: what is moved along goes out of sight there. */
  className?: string;
}

/**
 * The ready answers over a message, each a press away: a row of their
 * titles that goes on sideways, those of the request's own kind first, then
 * the ones for every request; beside it, always in sight, the search over
 * all there are. The person's name is already in what a press writes.
 */
export function ReadyAnswers({ category, locale, name, disabled = false, onPick, className }: ReadyAnswersProps) {
  const { t } = useI18n();
  const { me } = useSession();
  const replies = useSupportReplies();
  const [searching, setSearching] = useState(false);
  // Their row while they are read, so that nothing over it moves when they come; when that fails the message is written without them.
  if (replies.isPending)
    return (
      <div aria-hidden="true" className={cn('flex gap-2 overflow-hidden', className)}>
        {[20, 28, 24].map((width) => (
          <Skeleton key={width} style={{ width: `${width * 4}px` }} className="h-8.5 shrink-0 rounded-full max-sm:h-10" />
        ))}
      </div>
    );
  if (!replies.data) return null;
  const { items } = replies.data;
  const near = category === null ? items : repliesFor(items, category).sort((a, b) => Number(b.category !== null) - Number(a.category !== null));
  const all = [...near, ...items.filter((reply) => !near.includes(reply))];

  function pick(reply: AdminSupportReply) {
    const chosen = replyText(reply, locale);
    setSearching(false);
    if (chosen) onPick({ text: fillName(chosen.text, name), fallback: chosen.fallback ? chosen.language : null });
  }

  if (all.length === 0)
    return can(me, 'support.manage') ? (
      <div className={cn('flex', className)}>
        <Link to="/support/settings" className={cn(CHIP, 'border-dashed')}>
          <MessageSquarePlus className="size-4 text-muted-foreground" aria-hidden="true" />
          {t('ticket.savedReplies.make')}
        </Link>
      </div>
    ) : null;
  return (
    <>
      <div role="group" aria-label={t('ticket.savedReplies')} className={cn('flex gap-2', className)}>
        {near.length > 0 && (
          // Room above and below for the ring of the one that has the focus.
          <div className="-my-1 -ms-(--edge) flex min-w-0 gap-2 overflow-x-auto py-1 ps-(--edge) [scrollbar-width:none]">
            {near.slice(0, IN_ROW).map((reply) => (
              <Chip key={reply.id} disabled={disabled} onClick={() => pick(reply)}>
                <bdi className="max-w-52 truncate">{reply.title}</bdi>
              </Chip>
            ))}
          </div>
        )}
        {(all.length > 1 || near.length === 0) && (
          <Chip disabled={disabled} onClick={() => setSearching(true)} className={cn(CHIP, near.length > 0 && 'max-sm:w-10 max-sm:justify-center max-sm:px-0')}>
            <Search className="size-4 text-muted-foreground" aria-hidden="true" />
            <span className={cn(near.length > 0 && 'max-sm:sr-only')}>{t('ticket.savedReplies.all')}</span>
          </Chip>
        )}
      </div>
      {searching && <ReadyAnswersDialog replies={all} locale={locale} name={name} onPick={pick} onClose={() => setSearching(false)} />}
    </>
  );
}

const CHIP = 'inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-full border bg-card px-3 text-[0.8125rem] font-medium whitespace-nowrap transition-colors duration-160 ease-standard hover:border-border-strong hover:bg-accent disabled:opacity-50 max-sm:h-10 max-sm:px-3.5';

function Chip(props: ComponentProps<'button'>) {
  return <button type="button" className={CHIP} {...props} />;
}
