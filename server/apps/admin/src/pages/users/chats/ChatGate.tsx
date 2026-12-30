import { CHAT_PASS_MINUTES, CHAT_PASS_NOTE_MIN, type AdminChatPass, type AdminChatPassRequest, type AdminUserDetail } from '@app/shared';
import { Flag, LifeBuoy, LockKeyhole, MessagesSquare, PencilLine, type LucideIcon } from 'lucide-react';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { Field } from '@/components/form/Field';
import { Avatar } from '@/components/UserRef';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { openChats } from '@/lib/chatPass';
import { joinFacts } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { useNow } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { since } from '@/lib/when';

interface Why {
  key: string;
  icon: LucideIcon;
  title: string;
  hint: string;
  body: AdminChatPassRequest | null;
}

/** The complaint or request an admin came from (the navigation's state), so that it is already chosen here. */
function cameFrom(state: unknown): string | null {
  const from = state !== null && typeof state === 'object' && 'opens' in state ? state.opens : null;
  return typeof from === 'string' && /^(report|ticket)-\d{1,19}$/.test(from) ? from : null;
}

/**
 * The door of somebody's private chats: one sentence says that opening it
 * is written down, then the reason is chosen: a complaint about them or a
 * request of theirs, or, for a role that may, words of the admin's own.
 * With none of these it stays shut, and says what would open it.
 */
export function ChatGate({ user, pass }: { user: AdminUserDetail; pass: AdminChatPass }) {
  const { t, locale } = useI18n();
  const id = useId();
  const now = useNow();
  const state: unknown = useLocation().state;
  const [chosen, setChosen] = useState<string | null>(() => cameFrom(state));
  const [note, setNote] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const when = (at: string, open: boolean) => joinFacts([since(at, now, t), t(open ? 'chats.pass.stillOpen' : 'chats.pass.closed')], locale);
  const reasons: Why[] = [
    ...pass.reports.map((report) => ({
      key: `report-${report.id}`,
      icon: Flag,
      title: t('chats.pass.report', { reason: t(`reportReason.${report.reason}` as MessageKey) }),
      hint: when(report.at, report.open),
      body: { why: 'report' as const, ref: report.id },
    })),
    ...pass.tickets.map((ticket) => ({
      key: `ticket-${ticket.id}`,
      icon: LifeBuoy,
      title: t('chats.pass.ticket', { about: t(`supportCategory.${ticket.category}`) }),
      hint: when(ticket.at, ticket.open),
      body: { why: 'ticket' as const, ref: ticket.id },
    })),
    ...(pass.mayWrite ? [{ key: 'reason', icon: PencilLine, title: t('chats.pass.own'), hint: t('chats.pass.own.hint'), body: null }] : []),
  ];
  // One reason alone needs no choosing.
  const reason = reasons.find((it) => it.key === chosen) ?? (reasons.length === 1 ? reasons[0] : undefined);
  const own = reason?.key === 'reason';

  async function open(event: FormEvent) {
    event.preventDefault();
    if (busy || !reason) return;
    const words = note.trim();
    if (own && [...words].length < CHAT_PASS_NOTE_MIN) {
      setError(t('chats.pass.own.short', { count: CHAT_PASS_NOTE_MIN }));
      return;
    }
    setBusy(true);
    try {
      await openChats(user.id, reason.body ?? { why: 'reason', note: words });
    } catch (failure) {
      showToast((t, lang) => problemText(asApiError(failure), t, lang), 'error', 6_000);
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto grid w-full max-w-xl overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-card">
      <div className="grid justify-items-center gap-3 px-5 pt-7 pb-5 text-center sm:px-8">
        <span className="relative">
          <Avatar url={user.photoUrl} size={64} />
          <span className="absolute -end-1.5 -bottom-1.5 grid size-8 place-items-center rounded-full border-2 border-card bg-foreground text-background">
            <LockKeyhole className="size-4" aria-hidden="true" />
          </span>
        </span>
        <h2 className="text-card-title font-bold">{t('chats.pass.sentence')}</h2>
        <p className="max-w-md text-sm leading-6 text-pretty text-muted-foreground">{t('chats.pass.body', { minutes: CHAT_PASS_MINUTES })}</p>
      </div>
      {reasons.length === 0 ? (
        <div className="border-t">
          <EmptyState compact icon={MessagesSquare} title={t('chats.pass.nothing')} body={t('chats.pass.nothing.body')} />
        </div>
      ) : (
        <form className="grid gap-5 border-t px-4 py-5 sm:px-6" onSubmit={(event) => void open(event)} noValidate>
          <fieldset className="grid gap-2">
            <legend className="mb-2.5 text-sm font-semibold">{t('chats.pass.why')}</legend>
            {reasons.map((it) => (
              <Reason key={it.key} name={`${id}-why`} why={it} chosen={it === reason} onChoose={() => setChosen(it.key)}>
                {it.key === 'reason' && own && (
                  <Field id={`${id}-note`} label={<span className="sr-only">{t('chats.pass.own')}</span>} error={error} className="px-3.5 pb-3.5">
                    {(control) => (
                      <Textarea
                        {...control}
                        dir="auto"
                        rows={2}
                        maxLength={500}
                        value={note}
                        placeholder={t('chats.pass.own.placeholder')}
                        onChange={(event) => {
                          setNote(event.target.value);
                          setError(undefined);
                        }}
                      />
                    )}
                  </Field>
                )}
              </Reason>
            ))}
          </fieldset>
          <Button type="submit" gradient size="lg" disabled={busy || !reason} className="max-sm:h-12">
            {t('chats.pass.go')}
          </Button>
        </form>
      )}
    </section>
  );
}

function Reason({ name, why, chosen, onChoose, children }: { name: string; why: Why; chosen: boolean; onChoose: () => void; children?: ReactNode }) {
  const { icon: Icon } = why;
  return (
    <div className="rounded-xl border bg-card transition-colors duration-160 ease-standard has-checked:border-primary has-checked:bg-primary-soft has-[input:focus-visible]:shadow-[0_0_0_2px_var(--focus-gap),0_0_0_4px_var(--ring)]">
      <label className="flex min-h-15 cursor-pointer items-center gap-3 px-3.5 py-2.5">
        <input type="radio" name={name} value={why.key} checked={chosen} onChange={onChoose} className="sr-only" />
        <Icon className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
        <span className="grid min-w-0 flex-1">
          <span className="text-[0.9375rem] leading-6 font-semibold">{why.title}</span>
          <span className="text-[0.8125rem] leading-[1.6] text-muted-foreground">{why.hint}</span>
        </span>
        <span aria-hidden="true" className={chosen ? 'grid size-5 shrink-0 place-items-center rounded-full border-2 border-primary' : 'size-5 shrink-0 rounded-full border-2 border-input'}>
          {chosen && <span className="size-2.5 rounded-full bg-primary" />}
        </span>
      </label>
      {children}
    </div>
  );
}
