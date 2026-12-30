import { SUPPORT_BODY_MAX, type AdminTicketDetail, type AdminTicketSummary, type SideEffects } from '@app/shared';
import { Reply, RotateCcw, Send, StickyNote, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { chooseDraft, changeDraft, emptyDraft, useDraft, type DraftKind } from '@/lib/drafts';
import { languageName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { keepsField } from '@/lib/keyboard';
import { listState } from '@/lib/listState';
import { isApple } from '@/lib/palette';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { sendTicketMessage, sentAlready, storeTicket, supportKeys } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';
import { cn } from '@/lib/utils';
import { NextTicket } from './NextTicket';
import { ReadyAnswers, type ReadyText } from './ReadyAnswers';

/** The counter shows in the last 400 characters of what a message may hold. */
const COUNTER_FROM = SUPPORT_BODY_MAX - 400;
/** The shortcut that sends, as this computer's keys are marked, and as `aria-keyshortcuts` names them. */
const SEND_WITH = isApple() ? '⌘↵' : 'Ctrl+Enter';
const SEND_KEYS = 'Control+Enter Meta+Enter';
/** A browser that does not let a field grow with what is in it shows this many lines at most, by a guess at how long a line is. */
const LINES_MAX = 6;
const LINE_LETTERS = 42;

const linesOf = (text: string) => Math.min(LINES_MAX, text.split('\n').reduce((sum, line) => sum + 1 + Math.floor(line.length / LINE_LETTERS), 0));

/**
 * The foot of a talk: the ready answers, the field and «send». Once this
 * person waits no longer, the next one stands above it. «Send and close»
 * goes straight to them; an empty field offers «close» alone in its place.
 *
 * A reply and a note keep a draft each (`lib/drafts.ts`), and each draft
 * the id of its next send: one tried again after a failure is answered with
 * what the first try wrote, never written twice. When that is an earlier
 * form of the text (it was changed before the second try), the changed text
 * stays, to be sent as another message. Ctrl or ⌘ with Enter sends.
 */
export function TicketComposer({ ticket, next, from, busy: changing, onStatus }: { ticket: AdminTicketDetail; next: { next: AdminTicketSummary | null; known: boolean }; from: string; busy: boolean; onStatus: (status: 'open' | 'closed') => Promise<boolean> }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const id = useId();
  const navigate = useNavigate();
  const foot = useRef<HTMLElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const pressed = useRef<'open' | 'closed' | null>(null);
  const draft = useDraft(ticket.id);
  // An erased account takes notes only.
  const kind: DraftKind = ticket.canReply ? draft.kind : 'note';
  const { text, clientId, held, fallback } = draft[kind];
  const [sending, setSending] = useState(false);
  // The talk shows what was sent and how it stands; a screen reader is told.
  const [said, setSaid] = useState<MessageKey | null>(null);
  const busy = sending || changing;
  const reply = kind === 'message';
  const closed = ticket.status === 'closed';
  // A closed talk is answered once it is open again; a note may be written all the same.
  const shut = reply && closed;
  const name = ticket.user.name;
  const written = text.trim() !== '';

  function done(sideEffects: SideEffects, what: MessageKey) {
    if (sideEffects === 'failed') savedToast(sideEffects);
    else setSaid(what);
  }

  async function stand(status: 'open' | 'closed') {
    pressed.current = status;
    if (await onStatus(status)) setSaid('common.saved');
    else pressed.current = null;
  }
  // Closed or open again by a press here: what was pressed is gone, so what stands in its place is ready to be pressed (the next one, or the field).
  useEffect(() => {
    if (busy || pressed.current !== ticket.status) return;
    pressed.current = null;
    (ticket.status === 'closed' ? foot.current?.querySelector<HTMLElement>('a, button') : area.current)?.focus({ preventScroll: true });
  }, [busy, ticket.status]);

  async function send(close: boolean) {
    const body = text.trim();
    if (busy || shut || !body) return;
    setSending(true);
    const before = held ?? new Set(ticket.messages.map((message) => message.id));
    changeDraft(ticket.id, kind, { held: before });
    try {
      const result = await sendTicketMessage(ticket.id, { body, kind, clientId, ...(close ? { close: true, rev: ticket.rev } : {}) });
      storeTicket(result.ticket, result.message);
      // Answered with what an earlier try had written: the changed text stays, to be sent as a new message.
      if (result.message.body !== body) {
        emptyDraft(ticket.id, kind);
        changeDraft(ticket.id, kind, { text, fallback });
        showToast((t) => t('ticket.sentEarlier'), 'info', 8_000);
        return;
      }
      emptyDraft(ticket.id, kind);
      if (!reply) {
        chooseDraft(ticket.id, 'message');
        done(result.sideEffects, 'ticket.noteAdded');
      } else if (close && result.ticket.status === 'closed') {
        if (result.sideEffects === 'failed') savedToast(result.sideEffects);
        else showToast((t) => t('ticket.sentClosed', { name: name ?? t('users.noName') }));
        // On to the next one; when nobody is left, to the list.
        if (next.next) void navigate(`/support/${next.next.id}`, { state: listState(from) });
        else void navigate(`/support${from}`);
      } else done(result.sideEffects, 'ticket.sent');
    } catch (error) {
      const failure = asApiError(error);
      const refuse = () => showToast((t, lang) => problemText(failure, t, lang), 'error', 6_000);
      if (failure.code !== 'conflict') return refuse();
      // It moved, was closed or the account went meanwhile: read again before the next send, which then names the state it was made from.
      await queryClient.invalidateQueries({ queryKey: supportKeys.ticket(ticket.id) });
      const now = queryClient.getQueryData<AdminTicketDetail>(supportKeys.ticket(ticket.id));
      if (!close || !me || !sentAlready(now, kind, body, me.id, before)) return refuse();
      // An earlier try had written it (its answer was lost): the draft goes, and what is written next is a new message.
      emptyDraft(ticket.id, kind);
      // Still open: «close» closes it. Closed meanwhile by somebody else: that is what the refusal says.
      if (now?.status === 'closed') refuse();
      else showToast((t) => t('ticket.sentOpen'), 'info', 8_000);
    } finally {
      setSending(false);
    }
  }

  /** A ready answer goes in at the cursor, or in place of what is selected. */
  function insert(ready: ReadyText) {
    const field = area.current;
    const start = field?.selectionStart ?? text.length;
    const end = field?.selectionEnd ?? text.length;
    changeDraft(ticket.id, kind, { text: (text.slice(0, start) + ready.text + text.slice(end)).slice(0, SUPPORT_BODY_MAX), fallback: ready.fallback });
    requestAnimationFrame(() => {
      field?.focus();
      const at = Math.min(start + ready.text.length, SUPPORT_BODY_MAX);
      field?.setSelectionRange(at, at);
    });
  }

  function write(to: DraftKind) {
    chooseDraft(ticket.id, to);
    requestAnimationFrame(() => area.current?.focus());
  }

  const language = ticket.locale && ticket.locale !== locale ? languageName(ticket.locale, locale) : null;
  const placeholder = !reply ? t('ticket.composer.notePlaceholder') : name === null ? t('ticket.composer.placeholder') : language ? t('ticket.composer.toIn', { name, language }) : t('ticket.composer.to', { name });
  return (
    <section ref={foot} aria-label={t(reply ? 'ticket.composer.reply' : 'ticket.composer.note')} onMouseDown={keepsField} className="relative grid grid-cols-1 gap-2.5 border-t px-3 py-3 sm:px-5 sm:py-4">
      <span role="status" className="sr-only">
        {said && t(said)}
      </span>
      {ticket.status !== 'open' && next.known && <NextTicket next={next.next} from={from} />}
      {!ticket.canReply ? <Notice>{t('ticket.purgedNotice')}</Notice> : ticket.user.status === 'deleted' && <Notice>{t('ticket.deletedNotice')}</Notice>}
      {closed && ticket.canReply && (
        <div className="flex min-h-10 flex-wrap items-center gap-2 text-sm">
          {/* A phone has it in the talk's head, a hand's width above. */}
          <span className="flex-1 font-medium max-sm:sr-only">{t('ticket.closedNotice')}</span>
          {shut && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => write('note')} className="max-sm:-ms-1.5">
              <StickyNote aria-hidden="true" />
              {t('ticket.composer.toNote')}
            </Button>
          )}
          <Button type="button" variant="outline" disabled={busy} onClick={() => void stand('open')} className="max-sm:ms-auto">
            <RotateCcw aria-hidden="true" />
            {t('ticket.reopen')}
          </Button>
        </div>
      )}
      {!shut && (
        <form
          className="grid grid-cols-1 gap-2.5"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void send(false);
          }}
        >
          {/* Little is seen over a phone's keyboard: once something is written, the talk takes this row's place. */}
          {reply && <ReadyAnswers category={ticket.category} locale={ticket.locale} name={name} disabled={busy} onPick={insert} className={cn('[--edge:0.75rem] sm:[--edge:1.25rem]', written && 'max-lg:[@media(height<34rem)]:hidden')} />}
          <div className="grid gap-1">
            <label htmlFor={`${id}-text`} className="sr-only">
              {t('ticket.composer.label')}
            </label>
            <Textarea
              ref={area}
              id={`${id}-text`}
              dir="auto"
              lang={reply ? (fallback ?? ticket.locale ?? undefined) : undefined}
              rows={linesOf(text)}
              maxLength={SUPPORT_BODY_MAX}
              value={text}
              disabled={sending}
              aria-keyshortcuts={SEND_KEYS}
              placeholder={placeholder}
              onChange={(event) => {
                setSaid(null);
                changeDraft(ticket.id, kind, { text: event.target.value, fallback: null });
              }}
              onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
                if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
                event.preventDefault();
                void send(false);
              }}
              // A note is written on the amber the notes of the talk stand on.
              className={cn('max-h-40 min-h-12 resize-none rounded-2xl px-4 py-2.5 leading-[1.7] lg:max-h-64 lg:min-h-20', !reply && 'border-dashed border-warning-dot bg-warning-soft')}
            />
            {text.length > COUNTER_FROM && <span className="text-end text-xs text-muted-foreground tabular-nums">{t('form.counter', { count: text.length, max: SUPPORT_BODY_MAX })}</span>}
          </div>
          {reply && fallback && ticket.locale && <Notice>{t('ticket.savedReplies.fallback', { language: languageName(ticket.locale, locale), inserted: languageName(fallback, locale) })}</Notice>}
          <div className="flex items-center gap-2">
            {ticket.canReply && (
              <Button type="button" variant="ghost" className="-ms-1.5" disabled={busy} onClick={() => write(reply ? 'note' : 'message')}>
                {reply ? <StickyNote aria-hidden="true" /> : <Reply aria-hidden="true" className="rtl:-scale-x-100" />}
                {t(reply ? 'ticket.composer.toNote' : 'ticket.composer.toReply')}
              </Button>
            )}
            <span className="ms-auto flex gap-2">
              {!closed && (!written || reply) && (
                <Button type="button" variant="outline" disabled={busy} onClick={() => void (written ? send(true) : stand('closed'))}>
                  {t(written ? 'ticket.sendClose' : 'ticket.close')}
                </Button>
              )}
              <Button type="submit" gradient disabled={busy || !written} title={t('ticket.sendWith', { keys: SEND_WITH })}>
                {reply && <Send aria-hidden="true" className="rtl:-scale-x-100" />}
                {t(reply ? 'ticket.send' : 'ticket.addNote')}
              </Button>
            </span>
          </div>
        </form>
      )}
    </section>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-start gap-2.5 rounded-xl bg-warning-soft px-3.5 py-2.5 text-[0.8125rem] leading-[1.7] text-warning">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}
