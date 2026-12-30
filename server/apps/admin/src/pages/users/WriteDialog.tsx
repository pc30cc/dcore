import { SUPPORT_BODY_MAX, type AdminUserDetail, type Locale } from '@app/shared';
import { Send, TriangleAlert } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { Field } from '@/components/form/Field';
import { Avatar } from '@/components/UserRef';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { focusFirstTypingInput } from '@/lib/dialogFocus';
import { languageName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { newClientId, startTicket } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { personLocale, savedToast } from '@/lib/users';
import { ReadyAnswers } from '@/pages/support/ReadyAnswers';

const SEND_KEYS = 'Control+Enter Meta+Enter';

/**
 * The team writes to a person first. It becomes a request of the support
 * inbox that begins with this message, where the talk then goes on; they
 * read it in the app's own support pages. A send tried again after a lost
 * answer goes to the request the first one opened.
 */
export function WriteDialog({ user, onClose }: { user: AdminUserDetail; onClose: () => void }) {
  const { t, locale } = useI18n();
  const id = useId();
  const navigate = useNavigate();
  const area = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [fallback, setFallback] = useState<Locale | null>(null);
  const [clientId] = useState(newClientId);
  const [busy, setBusy] = useState(false);
  const name = user.name ?? t('users.noName');
  const language = personLocale(user.locale);

  async function send(event?: FormEvent) {
    event?.preventDefault();
    const body = text.trim();
    if (busy || body === '') return;
    setBusy(true);
    try {
      const { ticket, sideEffects } = await startTicket(user.id, { body, clientId });
      savedToast(sideEffects, 'ticket.sent');
      void navigate(`/support/${ticket.id}`);
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent aria-describedby={undefined} onOpenAutoFocus={focusFirstTypingInput}>
        <DialogHeader className="flex-row items-center gap-3">
          <Avatar url={user.photoUrl} size={40} />
          <DialogTitle className="min-w-0">
            <Worded text={(t) => t('user.write.title', { name })} />
          </DialogTitle>
        </DialogHeader>
        <form className="grid grid-cols-1 gap-5" onSubmit={(event) => void send(event)} noValidate>
          <div className="grid grid-cols-1 gap-3">
            <ReadyAnswers
              category={null}
              locale={language}
              name={user.name}
              disabled={busy}
              className="[--edge:1.5rem]"
              onPick={(ready) => {
                setText((current) => (current.trim() === '' ? ready.text : `${current.trimEnd()}\n${ready.text}`).slice(0, SUPPORT_BODY_MAX));
                setFallback(ready.fallback);
                area.current?.focus();
              }}
            />
            <Field id={`${id}-text`} label={t('ticket.composer.label')} hint={t('user.write.hint')}>
              {(control) => (
                <Textarea
                  {...control}
                  ref={area}
                  dir="auto"
                  lang={fallback ?? language}
                  className="max-h-[45dvh] min-h-32"
                  maxLength={SUPPORT_BODY_MAX}
                  value={text}
                  disabled={busy}
                  aria-keyshortcuts={SEND_KEYS}
                  onChange={(event) => {
                    setText(event.target.value);
                    setFallback(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
                    event.preventDefault();
                    void send();
                  }}
                />
              )}
            </Field>
            {fallback && (
              <Alert variant="warning">
                <TriangleAlert aria-hidden="true" />
                <AlertDescription>{t('ticket.savedReplies.fallback', { language: languageName(language, locale), inserted: languageName(fallback, locale) })}</AlertDescription>
              </Alert>
            )}
          </div>
          <DialogFooter>
            <Button type="submit" gradient size="lg" disabled={busy || text.trim() === ''} className="max-sm:h-12 sm:min-w-32">
              <Send className="rtl:-scale-x-100" aria-hidden="true" />
              {t('ticket.send')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
