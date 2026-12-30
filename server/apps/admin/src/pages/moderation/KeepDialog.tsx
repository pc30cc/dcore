import type { AdminHold, AdminUserRef, LegalHoldKind } from '@app/shared';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { Fold } from '@/components/moderation/Fold';
import { PersonPick } from '@/components/moderation/PersonPick';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { asciiDigits } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { holdKinds } from '@/lib/moderation';
import { usePersonPick } from '@/lib/personPick';
import { problemText } from '@/lib/problemText';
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
  const person = usePersonPick(about?.user);
  const [chat, setChat] = useState('');
  const [kind, setKind] = useState<LegalHoldKind | null>(null);
  const [reference, setReference] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [busy, setBusy] = useState(false);
  const user = person.id;
  const conversationId = about ? about.conversationId : asciiDigits(chat.trim()) || null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const missing: Problems = { ...(user === undefined && conversationId === null ? { who: 'holds.error.noTarget' as const } : {}), ...(kind === null ? { kind: 'form.required' as const } : {}) };
    setProblems(missing);
    if (Object.keys(missing).length > 0 || person.looking || person.nobody || busy) return;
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
      // Somebody already chosen has no box to write it under.
      if (refused && !(refused.who && person.who)) setProblems(refused);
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
          <PersonPick
            person={person}
            label={t('holds.who')}
            fact={t(conversationId ? 'holds.withChat' : 'holds.accountOnly')}
            error={problems.who ? t(problems.who) : undefined}
            fixed={about !== undefined}
            onType={() => setProblems({})}
          />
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
          {!about && (
            <Fold label={t('holds.haveChat')}>
              <Field id={`${id}-chat`} label={t('holds.chat')} error={problems.chat ? t(problems.chat) : undefined}>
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
            </Fold>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t('common.saving') : t(about ? 'report.keep' : 'holds.keep')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
