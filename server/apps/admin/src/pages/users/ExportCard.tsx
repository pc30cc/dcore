import type { AdminUserDetail, AdminUserExportState } from '@app/shared';
import { Download, FileArchive, RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { LoadError } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useChatPass } from '@/lib/chatPass';
import { openSignedLink } from '@/lib/download';
import { formatDateTime } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { askUserExport, userExportLink, useUserExport } from '@/lib/userExport';
import { useSession } from '@/lib/useSession';
import { Fact, Facts } from './Facts';
import { SectionCard } from './SectionCard';

const STATE: Record<Exclude<AdminUserExportState, 'none'>, { word: MessageKey; tone: 'secondary' | 'success' | 'destructive' }> = {
  pending: { word: 'user.export.state.pending', tone: 'secondary' },
  ready: { word: 'user.export.state.ready', tone: 'success' },
  failed: { word: 'user.export.state.failed', tone: 'destructive' },
};

/**
 * The latest data export of a person on their page (for a holder of
 * `users.export`), once one was asked for: being prepared, ready with
 * "Download" (a fresh link each time, which the API audits), or failed with
 * "Try again". An archive that holds the person's messages downloads only
 * for a role that reads chats, while it has them open (else the way to their
 * door stands there), one that holds their support requests only
 * for a role that reads support requests, one that holds the reports they
 * filed only for a role that reads reports.
 */
export function ExportCard({ user }: { user: AdminUserDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const state = useUserExport(user.id, true);
  // A copy with their messages is behind the door of their chats.
  const behindDoor = state.data?.status === 'ready' && state.data.messages === true && can(me, 'users.chats');
  const door = useChatPass(user.id, behindDoor);
  const [busy, setBusy] = useState(false);

  async function run(step: () => Promise<void>) {
    setBusy(true);
    try {
      await step();
    } catch (error) {
      showToast((t, lang) => problemText(asApiError(error), t, lang), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  if (state.isPending) return null;
  // One look of the many at a copy being made that fails says nothing of the copy.
  if (state.isError && !state.data) {
    return (
      <SectionCard icon={FileArchive} title={t('user.export.title')}>
        <LoadError error={state.error} onRetry={() => void state.refetch()} />
      </SectionCard>
    );
  }
  const e = state.data;
  if (e.status === 'none') return null;
  const { word, tone } = STATE[e.status];
  const chatsOnly = e.messages === true && !can(me, 'users.chats');
  const supportOnly = e.support === true && !can(me, 'support.read');
  const reportsOnly = e.reports === true && !can(me, 'reports.read');
  const shut = behindDoor && door.data?.until === null;
  const download = e.status === 'ready' && !chatsOnly && !supportOnly && !reportsOnly && !shut && !(behindDoor && door.isPending);

  let action: ReactNode = null;
  if (download) {
    action = (
      <Button
        size="sm"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            const url = await userExportLink(user.id);
            if (url) openSignedLink(url);
          })
        }
      >
        <Download aria-hidden="true" />
        {t('user.export.download')}
      </Button>
    );
  } else if (shut && !supportOnly && !reportsOnly) {
    action = (
      <Button asChild size="sm" variant="outline">
        <Link to={`/users/${user.id}?tab=chats`}>{t('chats.pass.go')}</Link>
      </Button>
    );
  } else if (e.status === 'failed' && user.status !== 'deleted') {
    action = (
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await askUserExport(user.id);
          })
        }
      >
        <RefreshCw aria-hidden="true" />
        {t('common.retry')}
      </Button>
    );
  }

  return (
    <SectionCard icon={FileArchive} title={t('user.export.title')} flush>
      <Facts>
        <Fact label={t('user.export.status')}>
          <Badge variant={tone} dot>
            {t(word)}
          </Badge>
        </Fact>
        {e.requestedAt && <Fact label={t('user.export.askedAt')}>{formatDateTime(e.requestedAt, locale)}</Fact>}
        {e.requestedBy && (
          <Fact label={t('user.export.askedBy')}>
            <bdi>{e.requestedBy.displayName || t('common.none')}</bdi>
          </Fact>
        )}
        {e.messages !== undefined && <Fact label={t('user.export.messages')}>{t(e.messages ? 'user.export.messages.in' : 'user.export.messages.out')}</Fact>}
        {e.support !== undefined && <Fact label={t('user.export.support')}>{t(e.support ? 'user.export.support.in' : 'user.export.support.out')}</Fact>}
        {e.reports !== undefined && <Fact label={t('user.export.reports')}>{t(e.reports ? 'user.export.reports.in' : 'user.export.reports.out')}</Fact>}
        {e.expiresAt && <Fact label={t('user.export.until')}>{formatDateTime(e.expiresAt, locale)}</Fact>}
      </Facts>
      <div className="grid gap-3 border-t px-4 py-4 text-sm empty:hidden sm:px-5">
        {e.status === 'pending' && <p className="text-muted-foreground">{t('user.export.preparing')}</p>}
        {e.status === 'failed' && <p className="text-muted-foreground">{t('user.export.failed')}</p>}
        {e.status === 'ready' && chatsOnly && <p className="text-muted-foreground">{t('user.export.chatsOnly')}</p>}
        {shut && <p className="text-muted-foreground">{t('user.export.chatsClosed')}</p>}
        {e.status === 'ready' && supportOnly && <p className="text-muted-foreground">{t('user.export.supportOnly')}</p>}
        {e.status === 'ready' && reportsOnly && <p className="text-muted-foreground">{t('user.export.reportsOnly')}</p>}
        {action && <div className="flex justify-end">{action}</div>}
      </div>
    </SectionCard>
  );
}
