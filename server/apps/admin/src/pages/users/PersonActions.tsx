import type { AdminUserDetail, SideEffects } from '@app/shared';
import { Gift, MoreHorizontal, Send } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Field } from '@/components/form/Field';
import { ActionDialog } from '@/components/moderation/ActionDialog';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { useChatPass } from '@/lib/chatPass';
import { mayGift } from '@/lib/grants';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient, storeUser } from '@/lib/queries';
import { can, isOwner } from '@/lib/session';
import { openTicketOf } from '@/lib/support';
import { showToast } from '@/lib/toast';
import { askUserExport } from '@/lib/userExport';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';
import { GiftDialog } from './gift/GiftDialog';
import { MoreDialog, type MoreAction } from './MoreDialog';
import { RenameDialog } from './RenameDialog';
import { VerifiedBackDialog } from './VerifiedBackDialog';
import { WriteDialog } from './WriteDialog';

/** What a write about a person answers. */
interface Changed {
  user?: AdminUserDetail;
  sideEffects: SideEffects;
}

/** Closer inside on a phone: the three of them share one row there in every language. */
const HEAD_BUTTON = 'max-sm:has-[>svg]:px-2.5';

/**
 * What is done with a person, at the end of their head: the two things of
 * every day, a gift and a message, then «more», behind which stand the rare
 * and the grave ones. What this admin's role does not cover is not there,
 * and an account that is gone has none of it.
 */
export function PersonActions({ user }: { user: AdminUserDetail }) {
  const { t } = useI18n();
  const { me } = useSession();
  const navigate = useNavigate();
  const [open, setOpenState] = useState<'gift' | 'write' | 'more' | MoreAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [looking, setLooking] = useState(false);
  // The questions before a sign-out and a deletion share one note: it starts empty each time one opens.
  const [note, setNote] = useState('');
  const more = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  const name = user.name ?? t('users.noName');
  const live = user.status !== 'deleted' && user.status !== 'purged';
  const readsChats = can(me, 'users.chats');
  const door = useChatPass(user.id, open === 'export' && readsChats);

  function setOpen(next: typeof open) {
    setNote('');
    setOpenState(next);
  }

  // What was chosen behind «more» is gone from the page once its own dialog closes: the button takes the focus back.
  useEffect(() => {
    if (open !== null) opened.current = true;
    if (open !== null || !opened.current) return;
    opened.current = false;
    const timer = window.setTimeout(() => {
      if (document.activeElement === document.body) more.current?.focus();
    });
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!live) return null;

  const may: Readonly<Record<MoreAction, boolean>> = {
    warn: can(me, 'users.warn'),
    suspend: can(me, 'users.suspend'),
    shadowban: can(me, 'users.shadowban'),
    ban: can(me, 'users.ban'),
    signOut: can(me, 'users.revoke_sessions'),
    rename: can(me, 'users.edit') && user.profile !== null,
    unverify: can(me, 'users.verify') && user.verified,
    testOn: isOwner(me) && !user.test,
    testOff: isOwner(me) && user.test,
    export: can(me, 'users.export'),
    delete: can(me, 'users.delete'),
  };
  const allowed: ReadonlySet<MoreAction> = new Set((Object.keys(may) as MoreAction[]).filter((action) => may[action]));

  function done(result: { user: AdminUserDetail; sideEffects: SideEffects }) {
    storeUser(result.user, ['moderation', 'audit']);
    savedToast(result.sideEffects);
    setOpen(null);
  }

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
      setOpen(null);
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  const change = (path: string, body: unknown, after: (result: Changed) => void) =>
    run(async () => {
      const result = await apiRequest<Changed>(`/v1/admin/users/${user.id}/${path}`, { method: 'POST', body });
      after(result);
      savedToast(result.sideEffects);
    });
  const noteBody = () => (note.trim() ? { note: note.trim() } : {});

  /** A talk that goes on is opened; without one, a new one begins. */
  async function write() {
    setLooking(true);
    try {
      const talk = await openTicketOf(user.id);
      if (talk) void navigate(`/support/${talk.id}`);
      else setOpen('write');
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    } finally {
      setLooking(false);
    }
  }

  // What an export leaves out is what this admin may not read: the messages (which are read only while their chats are open), the requests, the complaints they made.
  const messages = readsChats && Boolean(door.data?.until);
  const support = can(me, 'support.read');
  const exportBody: MessageKey = messages ? (support ? 'action.export.body' : 'action.export.bodyNoSupport') : support ? 'action.export.bodyNoMessages' : 'action.export.bodyNoMessagesNoSupport';
  const deleting = open === 'delete';
  const toTest = open === 'testOn';
  const cancel = (next: boolean) => !next && !busy && setOpen(null);

  return (
    <>
      {mayGift(me) && (
        <Button gradient size="lg" className={HEAD_BUTTON} onClick={() => setOpen('gift')}>
          <Gift aria-hidden="true" />
          {t('gift.give')}
        </Button>
      )}
      {can(me, 'support.read') && can(me, 'support.write') && (
        <Button variant="outline" size="lg" className={HEAD_BUTTON} disabled={looking} onClick={() => void write()}>
          <Send className="rtl:-scale-x-100" aria-hidden="true" />
          {t('user.write')}
        </Button>
      )}
      {allowed.size > 0 && (
        <Button ref={more} variant="outline" size="lg" className={HEAD_BUTTON} aria-haspopup="dialog" onClick={() => setOpen('more')}>
          <MoreHorizontal aria-hidden="true" />
          {t('user.more')}
        </Button>
      )}

      {open === 'gift' && <GiftDialog person={user} onClose={() => setOpen(null)} />}
      {open === 'write' && <WriteDialog user={user} onClose={() => setOpen(null)} />}
      {open === 'more' && <MoreDialog allowed={allowed} onChoose={setOpen} onClose={() => setOpen(null)} />}
      {(open === 'warn' || open === 'suspend' || open === 'ban' || open === 'shadowban') && <ActionDialog kind={open} user={user} onClose={() => setOpen(null)} onDone={done} />}
      {open === 'rename' && user.profile && <RenameDialog user={user} onClose={() => setOpen(null)} onDone={done} />}
      {open === 'unverify' && <VerifiedBackDialog user={user} onClose={() => setOpen(null)} onDone={done} />}
      <ConfirmDialog
        open={open === 'signOut' || deleting}
        onOpenChange={cancel}
        title={t(deleting ? 'action.delete.title' : 'action.signOut.title', { name })}
        description={t(deleting ? 'user.more.delete' : 'user.more.signOut')}
        confirmLabel={t(deleting ? 'action.delete.confirm' : 'action.signOut.confirm')}
        destructive
        busy={busy}
        onConfirm={() =>
          void (deleting
            ? change('delete', noteBody(), (result) => result.user && storeUser(result.user, ['moderation', 'audit', 'sessions']))
            : change('revoke-sessions', noteBody(), () => {
                for (const part of ['moderation', 'audit', 'sessions']) void queryClient.invalidateQueries({ queryKey: ['user', user.id, part] });
              }))
        }
      >
        <NoteField value={note} onChange={setNote} />
      </ConfirmDialog>
      <ConfirmDialog
        open={open === 'export'}
        onOpenChange={cancel}
        title={t('action.export.title', { name })}
        description={
          <>
            <p>{t(exportBody)}</p>
            {!messages && <p>{t(readsChats ? 'action.export.chatsClosed' : 'action.export.noMessages')}</p>}
            {!support && <p>{t('action.export.noSupport')}</p>}
            {!can(me, 'reports.read') && <p>{t('action.export.noReports')}</p>}
          </>
        }
        confirmLabel={t('action.export.confirm')}
        busy={busy}
        onConfirm={() =>
          void run(async () => {
            await askUserExport(user.id);
            showToast((t) => t('action.export.started'));
          })
        }
      />
      <ConfirmDialog
        open={toTest || open === 'testOff'}
        onOpenChange={cancel}
        title={t(toTest ? 'user.testAccount.onTitle' : 'user.testAccount.offTitle', { name })}
        description={t(toTest ? 'user.testAccount.onBody' : 'user.more.testOff')}
        confirmLabel={t(toTest ? 'user.testAccount.on' : 'user.testAccount.off')}
        busy={busy}
        onConfirm={() => void change('test-account', { test: toTest }, (result) => result.user && storeUser(result.user, ['audit']))}
      />
    </>
  );
}

function NoteField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useI18n();
  const id = useId();
  return (
    <Field id={id} label={t('action.note')} optional={t('form.optional')}>
      {(control) => <Textarea {...control} rows={2} maxLength={2_000} value={value} onChange={(event) => onChange(event.target.value)} />}
    </Field>
  );
}
