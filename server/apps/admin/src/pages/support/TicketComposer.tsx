import { SUPPORT_BODY_MAX, type AdminSupportReply, type AdminTicketDetail, type Locale } from '@app/shared';
import { CheckCircle2, CornerDownLeft, MessageSquareText, RotateCcw, Search, SearchX, Send, StickyNote, TriangleAlert } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Kbd } from '@/components/ui/kbd';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/i18n/useI18n';
import { languageName } from '@/lib/format';
import { isApple } from '@/lib/palette';
import { asApiError } from '@/lib/http';
import { useFromList } from '@/lib/listState';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { useSearchHint } from '@/lib/searchHints';
import { can } from '@/lib/session';
import { fillName, newClientId, replyMatches, repliesFor, replyText, sendTicketMessage, sentAlready, storeTicket, supportKeys, useSupportReplies } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';
import { cn } from '@/lib/utils';

type Kind = 'message' | 'note';

/** The counter shows in the last 400 characters of what a message may hold. */
const COUNTER_FROM = SUPPORT_BODY_MAX - 400;

/** The key that sends with Enter on this computer: ⌘ on a Mac, Ctrl elsewhere. */
const MOD = isApple() ? '⌘' : 'Ctrl';

/** The shortcut that sends, as `aria-keyshortcuts` names keys. */
const SEND_KEYS = 'Control+Enter Meta+Enter';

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
  const [drafts, setDrafts] = useState<Record<Kind, string>>({
    message: '',
    note: '',
  });
  const [clientIds, setClientIds] = useState<Record<Kind, string>>(() => ({
    message: newClientId(),
    note: newClientId(),
  }));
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
      await queryClient.invalidateQueries({
        queryKey: supportKeys.ticket(ticket.id),
      });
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
    <section aria-label={reply ? t('ticket.composer.reply') : t('ticket.composer.note')} className="grid gap-4 rounded-xl border bg-card p-4 text-card-foreground shadow-card sm:p-5">
      {ticket.user.status === 'deleted' && ticket.canReply && (
        <Alert variant="warning">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>{t('ticket.deletedNotice')}</AlertDescription>
        </Alert>
      )}
      {ticket.canReply ? (
        <Segmented
          label={t('ticket.composer.kind')}
          value={kind}
          options={['message', 'note'] as const}
          text={(option) => (option === 'message' ? t('ticket.composer.reply') : t('ticket.composer.note'))}
          onChange={setKind}
          className="w-full sm:w-fit sm:min-w-72"
        />
      ) : (
        <Alert variant="warning">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>{t('ticket.purgedNotice')}</AlertDescription>
        </Alert>
      )}
      {/* The one Reopen of a closed request: shown whichever kind is chosen (a note may still be added below it). */}
      {closed && ticket.canReply && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted px-3.5 py-3 text-sm">
          <span className="inline-flex items-center gap-2 font-medium">
            <CheckCircle2 className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            {t('ticket.closedNotice')}
          </span>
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
              aria-keyshortcuts={SEND_KEYS}
              placeholder={reply ? (language ? t('ticket.composer.placeholder', { language }) : undefined) : t('ticket.composer.notePlaceholder')}
              onChange={(event) => {
                setText(event.target.value);
                setFallback(null);
              }}
              onKeyDown={onKeyDown}
              // A note is written on the amber of the notes in the thread, behind a dashed edge.
              className={cn('max-h-96 min-h-28 leading-relaxed', !reply && 'border-dashed border-warning-dot bg-warning-soft')}
            />
            {text.length > COUNTER_FROM && (
              <span className="text-end text-xs text-muted-foreground tabular-nums">
                {t('form.counter', {
                  count: text.length,
                  max: SUPPORT_BODY_MAX,
                })}
              </span>
            )}
          </div>
          {reply && fallback && language && (
            <Alert variant="warning">
              <TriangleAlert aria-hidden="true" />
              <AlertDescription>
                {t('ticket.savedReplies.fallback', {
                  language,
                  inserted: languageName(fallback, locale),
                })}
              </AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {reply && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setPicking(true)} disabled={busy}>
                <MessageSquareText aria-hidden="true" />
                {t('ticket.savedReplies')}
              </Button>
            )}
            {/* The shortcut as key caps (the field names it to a screen reader). */}
            <span aria-hidden="true" className="hidden items-center gap-1 text-xs text-muted-foreground md:inline-flex">
              {/* The pair reads left to right in every language, as the top bar's does. */}
              <span dir="ltr" className="inline-flex items-center gap-1">
                <Kbd>{MOD}</Kbd>
                <Kbd>
                  <CornerDownLeft className="size-3" />
                </Kbd>
              </span>
              <span className="ms-0.5">{reply ? t('ticket.send') : t('ticket.addNote')}</span>
            </span>
            <div className="ms-auto flex flex-wrap gap-2">
              {reply && (
                <Button type="button" variant="outline" onClick={() => void send(true)} disabled={busy || !text.trim()}>
                  {t('ticket.sendClose')}
                </Button>
              )}
              <Button type="submit" gradient disabled={busy || !text.trim()}>
                {reply ? <Send aria-hidden="true" className="rtl:-scale-x-100" /> : <StickyNote aria-hidden="true" />}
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
  const hint = useSearchHint('savedReplies');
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
          <Input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={hint.full}
            placeholder={hint.placeholder}
            autoComplete="off"
            className="h-10 ps-9"
          />
        </div>
        {replies.isPending ? (
          <div className="grid gap-3 py-1" aria-busy="true">
            <span className="sr-only">{t('common.loading')}</span>
            {[0, 1, 2].map((row) => (
              <div key={row} aria-hidden="true" className="grid gap-2 px-1">
                <Skeleton className="h-3.5 w-2/5" />
                <Skeleton className="h-3 w-3/4" />
              </div>
            ))}
          </div>
        ) : replies.isError ? (
          <p className="text-sm text-destructive">{t('common.error.load')}</p>
        ) : offered.length === 0 ? (
          <EmptyState
            compact
            icon={MessageSquareText}
            title={t('ticket.savedReplies.empty')}
            action={
              can(me, 'support.manage') && (
                <Button variant="outline" size="sm" asChild>
                  <Link to="/support/settings">{t('supportSettings.title')}</Link>
                </Button>
              )
            }
          />
        ) : shown.length === 0 ? (
          <EmptyState compact icon={SearchX} title={t('ticket.savedReplies.none')} />
        ) : (
          <ul className="-mx-2 grid max-h-[60dvh] gap-0.5 overflow-y-auto p-0.5 max-sm:max-h-none">
            {shown.map((reply) => {
              const chosen = replyText(reply, ticket.locale);
              return (
                <li key={reply.id}>
                  <button type="button" onClick={() => onPick(reply)} className="grid w-full gap-1 rounded-lg px-3 py-2.5 text-start transition-colors hover:bg-muted">
                    <span className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
                      <bdi className="me-0.5">{reply.title}</bdi>
                      {reply.category && (
                        <Badge variant="secondary" className="font-normal">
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
                      <span dir="auto" className="line-clamp-2 text-[0.8125rem] leading-relaxed text-muted-foreground">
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
