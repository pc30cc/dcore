import { SUPPORT_BODY_MAX, type AdminSupportReply, type AdminTicketDetail, type Locale } from '@app/shared';
import { MessageSquareText, RotateCcw, Search, Send, TriangleAlert } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/i18n/useI18n';
import { languageName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { useFromList } from '@/lib/listState';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { can } from '@/lib/session';
import { fillName, newClientId, replyMatches, repliesFor, replyText, sendTicketMessage, sentAlready, storeTicket, supportKeys, useSupportReplies } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';

type Kind = 'message' | 'note';

/** The counter shows in the last 400 characters of what a message may hold. */
const COUNTER_FROM = SUPPORT_BODY_MAX - 400;

/**
 * A reply to the person or an internal note. Each kind keeps its own draft
 * and its own client id, so a send retried after a failure is answered with
 * the first send's result, never written twice; when that result is an
 * earlier text than the one sent (the draft was edited before the retry),
 * the edited draft stays to be sent as a new message. Ctrl or ⌘ with Enter
 * sends.
 */
export function TicketComposer({ ticket, onReopen, reopening }: { ticket: AdminTicketDetail; onReopen: () => void; reopening: boolean }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const id = useId();
  const navigate = useNavigate();
  const from = useFromList();
  const area = useRef<HTMLTextAreaElement>(null);
  const [kind, setKind] = useState<Kind>(ticket.canReply ? 'message' : 'note');
  const [drafts, setDrafts] = useState<Record<Kind, string>>({ message: '', note: '' });
  const [clientIds, setClientIds] = useState<Record<Kind, string>>(() => ({ message: newClientId(), note: newClientId() }));
  // The messages the thread held when a draft was first sent, by its client id: a reply found later that is not among them is that draft's.
  const heldAtFirstSend = useRef(new Map<string, ReadonlySet<string>>());
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  // A saved reply inserted in another language than the request's: which one, while the text stands.
  const [fallback, setFallback] = useState<Locale | null>(null);
  const closed = ticket.status === 'closed';
  const reply = kind === 'message';
  const text = drafts[kind];
  const language = ticket.locale ? languageName(ticket.locale, locale) : null;
  // A reply to a closed request waits for Reopen; an erased account takes notes only.
  const blocked = reply && (closed || !ticket.canReply);

  function setText(value: string) {
    setDrafts((current) => ({ ...current, [kind]: value }));
  }

  async function send(close: boolean) {
    const body = text.trim();
    if (busy || blocked || !body) return;
    setBusy(true);
    const clientId = clientIds[kind];
    if (!heldAtFirstSend.current.has(clientId)) heldAtFirstSend.current.set(clientId, new Set(ticket.messages.map((message) => message.id)));
    try {
      const result = await sendTicketMessage(ticket.id, {
        body,
        kind,
        clientId,
        ...(close ? { close: true, rev: ticket.rev } : {}),
      });
      storeTicket(result.ticket, result.message);
      heldAtFirstSend.current.delete(clientId);
      setClientIds((current) => ({ ...current, [kind]: newClientId() }));
      // A retry answered with what its first attempt wrote, an earlier text: the edit stays here, to send as a new message.
      if (result.message.body !== body) {
        showToast((t) => t('ticket.sentEarlier'), 'info', 8_000);
        return;
      }
      setDrafts((current) => ({ ...current, [kind]: '' }));
      setFallback(null);
      const closedNow = result.ticket.status === 'closed';
      if (kind === 'note') savedToast(result.sideEffects, 'ticket.noteAdded');
      else savedToast(result.sideEffects, close && closedNow ? 'ticket.sentClosed' : 'ticket.sent');
      // Closed: back to the inbox view it was opened from, for the next one.
      if (close && closedNow) void navigate(`/support${from}`);
    } catch (error) {
      const failure = asApiError(error);
      if (failure.code !== 'conflict') {
        showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
        return;
      }
      // It moved, closed or the account went meanwhile: the page shows it as it is now, read before the next send (which then carries its rev).
      await queryClient.invalidateQueries({ queryKey: supportKeys.ticket(ticket.id) });
      const now = queryClient.getQueryData<AdminTicketDetail>(supportKeys.ticket(ticket.id));
      if (close && me && sentAlready(now, kind, body, me.id, heldAtFirstSend.current.get(clientId) ?? new Set())) {
        // An earlier send of this draft wrote it (its answer was lost): the draft goes, and the next send is a new message.
        heldAtFirstSend.current.delete(clientId);
        setDrafts((current) => ({ ...current, [kind]: '' }));
        setClientIds((current) => ({ ...current, [kind]: newClientId() }));
        setFallback(null);
        // Still open: the agent closes it with Close. Closed meanwhile by someone else: that is what the problem says.
        if (now?.status !== 'closed') showToast((t) => t('ticket.sentOpen'), 'info', 8_000);
        else showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
      } else showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void send(false);
    }
  }

  /** A saved reply's text at the cursor (or in place of the selection), the person's name filled in. */
  function insert(saved: AdminSupportReply) {
    const chosen = replyText(saved, ticket.locale);
    setPicking(false);
    if (!chosen) return;
    const filled = fillName(chosen.text, ticket.user.name);
    const element = area.current;
    const start = element?.selectionStart ?? text.length;
    const end = element?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + filled + text.slice(end);
    setText(next.slice(0, SUPPORT_BODY_MAX));
    setFallback(chosen.fallback ? chosen.language : null);
    requestAnimationFrame(() => {
      element?.focus();
      const at = Math.min(start + filled.length, SUPPORT_BODY_MAX);
      element?.setSelectionRange(at, at);
    });
  }

  return (
    // The reply/note switch heads the card (a title beside it would repeat its word).
    <section aria-label={reply ? t('ticket.composer.reply') : t('ticket.composer.note')} className="grid gap-4 rounded-xl border bg-card p-4 text-card-foreground shadow-xs sm:p-5">
      {ticket.user.status === 'deleted' && ticket.canReply && (
        <Alert>
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>{t('ticket.deletedNotice')}</AlertDescription>
        </Alert>
      )}
      {ticket.canReply ? (
        <Segmented label={t('ticket.composer.kind')} value={kind} options={['message', 'note'] as const} text={(option) => (option === 'message' ? t('ticket.composer.reply') : t('ticket.composer.note'))} onChange={setKind} className="sm:max-w-80" />
      ) : (
        <Alert>
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>{t('ticket.purgedNotice')}</AlertDescription>
        </Alert>
      )}
      {/* The one Reopen of a closed request: shown whichever kind is chosen (a note may still be added below it). */}
      {closed && ticket.canReply && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-muted/60 px-3 py-2.5 text-sm">
          <span>{t('ticket.closedNotice')}</span>
          <Button size="sm" variant="outline" onClick={onReopen} disabled={reopening}>
            <RotateCcw aria-hidden="true" />
            {t('ticket.reopen')}
          </Button>
        </div>
      )}
      {!blocked && (
        <form
          className="grid gap-3"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void send(false);
          }}
        >
          <div className="grid gap-1.5">
            <label htmlFor={`${id}-text`} className="sr-only">
              {t('ticket.composer.label')}
            </label>
            <Textarea
              ref={area}
              id={`${id}-text`}
              dir="auto"
              lang={reply ? (fallback ?? ticket.locale ?? undefined) : undefined}
              rows={4}
              maxLength={SUPPORT_BODY_MAX}
              value={text}
              disabled={busy}
              placeholder={reply ? (language ? t('ticket.composer.placeholder', { language }) : undefined) : t('ticket.composer.notePlaceholder')}
              onChange={(event) => {
                setText(event.target.value);
                setFallback(null);
              }}
              onKeyDown={onKeyDown}
              className={reply ? 'max-h-96' : 'max-h-96 border-dashed'}
            />
            {text.length > COUNTER_FROM && <span className="text-end text-xs text-muted-foreground tabular-nums">{t('form.counter', { count: text.length, max: SUPPORT_BODY_MAX })}</span>}
          </div>
          {reply && fallback && language && (
            <Alert variant="warning">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>{t('ticket.savedReplies.fallback', { language, inserted: languageName(fallback, locale) })}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {reply && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setPicking(true)} disabled={busy}>
                <MessageSquareText aria-hidden="true" />
                {t('ticket.savedReplies')}
              </Button>
            )}
            <div className="ms-auto flex flex-wrap gap-2">
              {reply && (
                <Button type="button" variant="outline" onClick={() => void send(true)} disabled={busy || !text.trim()}>
                  {t('ticket.sendClose')}
                </Button>
              )}
              <Button type="submit" disabled={busy || !text.trim()}>
                <Send aria-hidden="true" className="rtl:-scale-x-100" />
                {reply ? t('ticket.send') : t('ticket.addNote')}
              </Button>
            </div>
          </div>
        </form>
      )}
      {picking && <SavedRepliesPicker ticket={ticket} onPick={insert} onClose={() => setPicking(false)} />}
    </section>
  );
}

/** The saved replies offered on this request (its category and the general ones), searched in place; a phone shows them full screen. */
function SavedRepliesPicker({ ticket, onPick, onClose }: { ticket: AdminTicketDetail; onPick: (reply: AdminSupportReply) => void; onClose: () => void }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const replies = useSupportReplies();
  const [query, setQuery] = useState('');
  const offered = repliesFor(replies.data?.items ?? [], ticket.category);
  const shown = offered.filter((reply) => replyMatches(reply, query));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:content-start max-sm:rounded-none">
        <DialogHeader>
          <DialogTitle>{t('ticket.savedReplies')}</DialogTitle>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input type="text" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={t('ticket.savedReplies.search')} placeholder={t('ticket.savedReplies.search')} autoComplete="off" className="ps-9" />
        </div>
        {replies.isPending ? (
          <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : replies.isError ? (
          <p className="text-sm text-destructive">{t('common.error.load')}</p>
        ) : offered.length === 0 ? (
          <div className="grid justify-items-start gap-2 text-sm text-muted-foreground">
            <p>{t('ticket.savedReplies.empty')}</p>
            {can(me, 'support.manage') && (
              <Link to="/support/settings" className="text-primary hover:underline">
                {t('supportSettings.title')}
              </Link>
            )}
          </div>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('ticket.savedReplies.none')}</p>
        ) : (
          <ul className="-mx-2 grid max-h-[60dvh] gap-1 overflow-y-auto max-sm:max-h-none">
            {shown.map((reply) => {
              const chosen = replyText(reply, ticket.locale);
              return (
                <li key={reply.id}>
                  <button
                    type="button"
                    onClick={() => onPick(reply)}
                    className="grid w-full gap-0.5 rounded-lg px-2 py-2 text-start outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      <bdi>{reply.title}</bdi>
                      {reply.category && (
                        <Badge variant="muted" className="font-normal">
                          {t(`supportCategory.${reply.category}`)}
                        </Badge>
                      )}
                      {/* Not written in the request's language: the language it would insert. */}
                      {chosen?.fallback && (
                        <Badge variant="warning" className="font-normal">
                          {languageName(chosen.language, locale)}
                        </Badge>
                      )}
                    </span>
                    {chosen && (
                      <span dir="auto" className="line-clamp-1 text-xs text-muted-foreground">
                        {chosen.text}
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
