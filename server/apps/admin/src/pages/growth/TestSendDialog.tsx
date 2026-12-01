import { PUBLIC_UID_PATTERN } from '@app/shared';
import { FlaskConical, TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { UserRef } from '@/components/UserRef';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { useWording } from '@/i18n/useWording';
import { sendCampaignTest } from '@/lib/campaigns';
import { personId } from '@/lib/grants';
import { ApiError, asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { useUser } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';

/**
 * One push of the campaign to a test account, by its public id (the
 * campaign's text in each of its phones' language; consent, the daily cap
 * and quiet hours do not apply). The person is read back first for an
 * admin who may see people, so they see who it goes to.
 */
export function TestSendDialog({ campaignId, onClose }: { campaignId: string; onClose: () => void }) {
  const { t } = useI18n();
  const { me } = useSession();
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const [notice, setNotice] = useWording();
  const [busy, setBusy] = useState(false);
  const typed = personId(value);
  const valid = PUBLIC_UID_PATTERN.test(typed);
  const lookup = useUser(typed, valid && can(me, 'users.read'));
  const unknown = lookup.error instanceof ApiError && lookup.error.status === 404;

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!valid) {
      setProblem('campaign.error.user');
      return;
    }
    setProblem(null);
    setNotice(null);
    setBusy(true);
    try {
      await sendCampaignTest(campaignId, typed);
      showToast((t) => t('campaign.test.queued'));
      onClose();
    } catch (error) {
      const failure = asApiError(error);
      if (failure.errors.some((issue) => issue.code === 'not_test_account')) setProblem('campaign.error.notTestAccount');
      else if (failure.code === 'not_found') setProblem('campaign.error.userUnknown');
      else setNotice((t, lang) => problemText(failure, t, lang));
    } finally {
      setBusy(false);
    }
  }

  const shown: MessageKey | null = problem ?? (unknown ? 'campaign.error.userUnknown' : null);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('campaign.test')}</DialogTitle>
          <DialogDescription className="sr-only">{t('campaign.test.hint')}</DialogDescription>
        </DialogHeader>
        <form id="campaign-test" onSubmit={(event) => void send(event)} noValidate className="grid gap-4">
          <Field id="campaign-test-user" label={t('campaign.test.user')} error={shown ? t(shown) : undefined}>
            {(control) => (
              <div className="grid gap-2">
                <Input
                  {...control}
                  dir="ltr"
                  className="font-mono"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={40}
                  value={value}
                  onChange={(event) => {
                    setValue(event.target.value);
                    setProblem(null);
                  }}
                />
                {lookup.data && !unknown && (
                  <span className="rounded-xl border bg-muted/50 px-3 py-2.5">
                    <UserRef user={lookup.data} link={false} size={36} />
                  </span>
                )}
              </div>
            )}
          </Field>
          {notice && (
            <p className="flex items-start gap-2 text-sm text-destructive" role="alert">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <Worded text={notice} />
            </p>
          )}
        </form>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="campaign-test" disabled={busy || value.trim() === ''}>
            <FlaskConical aria-hidden="true" />
            {t('campaign.test.send')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
