import { PUBLIC_UID_PATTERN, type AdminHold, type AdminUserRef, type LegalHoldKind } from '@app/shared';
import { X } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { PersonLine } from '@/components/moderation/PersonLine';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Avatar } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { asciiDigits } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { holdKinds, nameOf } from '@/lib/moderation';
import { problemText } from '@/lib/problemText';
import { usePeople } from '@/lib/search';
import { showToast } from '@/lib/toast';
import { ChoiceList } from './ChoiceList';

/** What is to be kept, when the page it was asked from knows it. */
export interface KeepAbout {
  user: AdminUserRef;
  conversationId: string | null;
  reportId: string;
}

type Problems = Partial<Record<'who' | 'chat' | 'kind', MessageKey>>;
/** The API's refusals, at the field they are about. */
const REFUSED: Readonly<Record<string, Problems>> = {
  unknown_user: { who: 'holds.error.user' },
  unknown_conversation: { chat: 'holds.error.conversationId' },
  no_target: { who: 'holds.error.noTarget' },
};

/**
 * Keeping an account, a chat or both from being erased, for the law: whose,
 * and why. From a complaint both are known already; else the person is
 * found by name, or a chat is named by its number.
 */
export function KeepDialog({ about, onDone, onClose }: { about?: KeepAbout | undefined; onDone: () => void; onClose: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const [who, setWho] = useState<AdminUserRef | null>(about?.user ?? null);
  const [typed, setTyped] = useState('');
  const [chat, setChat] = useState('');
  const [kind, setKind] = useState<LegalHoldKind | null>(null);
  const [reference, setReference] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const found = usePeople(typed, about === undefined && who === null);
  const uid = asciiDigits(typed.trim().toLowerCase());
  const user = who?.id ?? (PUBLIC_UID_PATTERN.test(uid) ? uid : undefined);
  const conversationId = about ? about.conversationId : asciiDigits(chat.trim()) || null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const missing: Problems = { ...(user === undefined && conversationId === null ? { who: 'holds.error.noTarget' as const } : {}), ...(kind === null ? { kind: 'form.required' as const } : {}) };
    setProblems(missing);
    if (Object.keys(missing).length > 0 || busy) return;
    setBusy(true);
    try {
      await apiRequest<AdminHold>('/v1/admin/holds', {
        method: 'POST',
        body: {
          kind,
          ...(user !== undefined ? { user } : {}),
          ...(conversationId !== null ? { conversationId } : {}),
          ...(about ? { reportId: about.reportId } : {}),
          ...(reference.trim() ? { authorityRef: reference.trim() } : {}),
        },
      });
      showToast((t) => t('report.keptNow'));
      onDone();
    } catch (error) {
      const failure = asApiError(error);
      const refused = REFUSED[failure.errors[0]?.code ?? ''] ?? (failure.errors[0]?.pointer === '/conversationId' ? { chat: 'holds.error.format' as const } : null);
      if (refused) setProblems(refused);
      else showToast((t, locale) => problemText(failure, t, locale), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('holds.new')}</DialogTitle>
          <DialogDescription>{t('holds.new.hint')}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-5" onSubmit={(event) => void submit(event)} noValidate>
          {who ? (
            <PersonLine
              user={who}
              facts={[about?.conversationId ? t('holds.withChat') : t('holds.accountOnly')]}
              className="rounded-xl border bg-muted px-3.5 py-2.5"
              end={
                !about && (
                  <Button type="button" variant="ghost" size="icon" onClick={() => setWho(null)} aria-label={t('holds.another')} title={t('holds.another')}>
                    <X aria-hidden="true" />
                  </Button>
                )
              }
            />
          ) : (
            <div className="grid gap-2">
              <Field id={`${id}-who`} label={t('holds.who')} hint={t('holds.who.hint')} error={problems.who ? t(problems.who) : undefined}>
                {(control) => (
                  <Input
                    {...control}
                    dir="auto"
                    value={typed}
                    onChange={(event) => {
                      setTyped(event.target.value);
                      setProblems({});
                    }}
                    autoComplete="off"
                  />
                )}
              </Field>
              {found.length > 0 && (
                <ul aria-label={t('holds.found')} className="grid divide-y overflow-hidden rounded-xl border">
                  {found.map((person) => (
                    <li key={person.id}>
                      <button type="button" onClick={() => setWho(person)} className="flex min-h-12 w-full items-center gap-3 px-3.5 py-2 text-start transition-colors duration-160 ease-standard hover:bg-accent">
                        <Avatar url={person.photoUrl} size={32} />
                        <span dir="auto" className="min-w-0 flex-1 truncate text-sm font-medium">
                          {nameOf(t, person)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <Field id={`${id}-chat`} label={t('holds.chat')} optional={t('form.optional')} error={problems.chat ? t(problems.chat) : undefined}>
                {(control) => (
                  <Input
                    {...control}
                    dir="ltr"
                    inputMode="numeric"
                    value={chat}
                    onChange={(event) => {
                      setChat(event.target.value);
                      setProblems({});
                    }}
                    autoComplete="off"
                  />
                )}
              </Field>
            </div>
          )}
          <ChoiceList
            label={t('holds.why')}
            value={kind}
            options={holdKinds.map((value) => ({ value, label: t(`holdKind.${value}` as MessageKey) }))}
            error={problems.kind ? t(problems.kind) : undefined}
            onChange={(value) => {
              setKind(value);
              setProblems({});
            }}
          />
          <Field id={`${id}-case`} label={t('report.caseNumber')} optional={t('form.optional')}>
            {(control) => <Input {...control} dir="auto" maxLength={200} value={reference} onChange={(event) => setReference(event.target.value)} autoComplete="off" />}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t('common.saving') : t('report.keep')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
