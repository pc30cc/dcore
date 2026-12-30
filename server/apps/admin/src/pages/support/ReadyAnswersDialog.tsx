import type { AdminSupportReply, Locale } from '@app/shared';
import { Search, SearchX } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/i18n/useI18n';
import { focusContent } from '@/lib/dialogFocus';
import { languageName } from '@/lib/format';
import { useSearchHint } from '@/lib/searchHints';
import { fillName, replyMatches, replyText } from '@/lib/support';

/** Every ready answer there is, each with the words it would write, found by a word of its title or of its text. */
export function ReadyAnswersDialog({ replies, locale, name, onPick, onClose }: { replies: readonly AdminSupportReply[]; locale: Locale | null; name: string | null; onPick: (reply: AdminSupportReply) => void; onClose: () => void }) {
  const { t, locale: panel } = useI18n();
  const hint = useSearchHint('savedReplies');
  const [query, setQuery] = useState('');
  const shown = replies.filter((reply) => replyMatches(reply, query));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* The list has the focus, not the field: on a phone the keyboard would hide the answers one can simply press. */}
      <DialogContent aria-describedby={undefined} onOpenAutoFocus={focusContent} className="grid-rows-[auto_auto_minmax(0,1fr)] gap-4 overflow-hidden outline-none max-sm:h-[80dvh] sm:h-[36rem]">
        <DialogHeader>
          <DialogTitle>{t('ticket.savedReplies')}</DialogTitle>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input type="text" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={hint.full} placeholder={hint.placeholder} autoComplete="off" className="ps-10" />
        </div>
        {shown.length === 0 ? (
          <EmptyState compact icon={SearchX} title={t('ticket.savedReplies.none')} />
        ) : (
          <ul className="-mx-3 grid content-start gap-0.5 overflow-y-auto">
            {shown.map((reply) => {
              const chosen = replyText(reply, locale);
              return (
                <li key={reply.id} className="grid">
                  <button type="button" onClick={() => onPick(reply)} className="grid gap-1 rounded-xl px-3 py-2.5 text-start transition-colors duration-160 ease-standard hover:bg-accent">
                    <span className="flex flex-wrap items-center gap-2 text-[0.9375rem] leading-6 font-semibold">
                      <bdi>{reply.title}</bdi>
                      {reply.category && <span className="text-xs font-normal text-muted-foreground">{t(`supportCategory.${reply.category}`)}</span>}
                      {/* Not written in the person's language: the one it would write in. */}
                      {chosen?.fallback && <Badge variant="warning">{languageName(chosen.language, panel)}</Badge>}
                    </span>
                    {chosen && (
                      <span dir="auto" className="line-clamp-3 text-[0.8125rem] leading-[1.7] text-muted-foreground">
                        {fillName(chosen.text, name)}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
