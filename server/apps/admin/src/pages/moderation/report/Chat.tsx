import type { AdminEvidence, AdminReportDetail, EvidenceRole } from '@app/shared';
import { ChevronUp, Eye, Image as ImageIcon, Play } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { ChatBubble } from '@/components/chat/ChatBubble';
import { Badge, StatusDot } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Avatar } from '@/components/UserRef';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiFile, apiRequest } from '@/lib/api';
import { formatDateTime, formatDuration, formatNumber } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { nameOf } from '@/lib/moderation';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';
import { Part, Small } from './Part';

type EvidenceMessage = AdminEvidence['chat'][number]['messages'][number];

/** What is asked of the server only when somebody presses for it (it is written down each time); a refusal is told in words. */
function useAsked<T>(reportId: string, ask: () => Promise<T>): { got: T | null; busy: boolean; press: () => void } {
  const [got, setGot] = useState<T | null>(null);
  const [busy, setBusy] = useState(false);
  async function press() {
    if (busy) return;
    setBusy(true);
    try {
      setGot(await ask());
      // Who looked is part of the complaint's own record.
      void queryClient.invalidateQueries({ queryKey: queryKeys.report(reportId) });
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, locale) => problemText(failure, t, locale), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }
  return { got, busy, press: () => void press() };
}

/**
 * The messages that were kept with a complaint, as they looked to whoever
 * complains: their own on their side, the other's across. Nothing of them
 * is read until somebody asks for it, and the card says so.
 */
export function Chat({ report }: { report: AdminReportDetail }) {
  const { t } = useI18n();
  const { me } = useSession();
  const { got: evidence, busy, press } = useAsked(report.id, () => apiRequest<AdminEvidence>(`/v1/admin/reports/${report.id}/evidence`, { method: 'POST', body: {} }));
  const canView = can(me, 'reports.view_chat');
  const collecting = report.evidence === 'collecting';
  const named = report.filings.reduce((n, filing) => n + filing.messages, 0);
  const chat = evidence?.chat ?? [];

  return (
    <Part
      title={t('report.chat')}
      end={
        canView &&
        evidence === null && (
          <Button variant="outline" onClick={press} disabled={busy}>
            <Eye aria-hidden="true" />
            {t('report.showChat')}
          </Button>
        )
      }
    >
      {evidence === null ? (
        collecting ? (
          <StatusDot tone="amber">{t('report.collecting')}</StatusDot>
        ) : (
          <p className="text-sm leading-7 text-muted-foreground">
            {named > 0 && <span className="font-medium text-secondary-foreground">{t('report.chat.named', { n: named })} </span>}
            {t(canView ? 'report.chatHint' : 'report.chatNoAccess')}
          </p>
        )
      ) : evidence.sample !== undefined && chat.length === 0 ? (
        // The server's own report keeps the text alone, and names no conversation.
        <figure className="grid gap-2">
          <Small>{t(report.detector === 'early_links' ? 'report.sampleEarlyLinks' : 'report.sample')}</Small>
          <blockquote dir="auto" className="rounded-2xl rounded-ss-md bg-muted px-4 py-3 text-[0.9375rem] leading-7 break-words whitespace-pre-line">
            {evidence.sample}
          </blockquote>
          <p className="text-[0.8125rem] leading-6 text-muted-foreground">{t('report.sampleHint')}</p>
        </figure>
      ) : chat.length === 0 ? (
        <p className="text-sm leading-7 text-muted-foreground">{t(collecting ? 'report.collecting' : 'report.noChat')}</p>
      ) : (
        chat.map((kept) => <Kept key={kept.filingId} report={report} kept={kept} />)
      )}
    </Part>
  );
}

/** How much of a chat stands before the messages it is about, and from how many hidden ones it is worth folding them. */
const BEFORE = 6;
const FOLDED_FROM = 6;
/** Without such messages, its end. */
const END = 14;

/** What one complaint kept of the chat: from a little before the messages it is about, the earlier ones a press away. */
function Kept({ report, kept }: { report: AdminReportDetail; kept: AdminEvidence['chat'][number] }) {
  const { t, locale } = useI18n();
  const [whole, setWhole] = useState(false);
  const { messages } = kept;
  const named = messages.findIndex((message) => message.named);
  const start = named < 0 ? messages.length - END : named - BEFORE;
  const hidden = whole || start < FOLDED_FROM ? 0 : start;
  return (
    <div className="grid gap-3">
      <p className="text-center text-xs text-muted-foreground">{t('report.takenAt', { date: formatDateTime(kept.takenAt, locale) })}</p>
      {hidden > 0 && (
        <Button variant="ghost" className="mx-auto" onClick={() => setWhole(true)}>
          <ChevronUp aria-hidden="true" />
          {t('report.chat.earlier', { n: hidden })}
        </Button>
      )}
      <ol className="grid gap-2.5">
        {messages.slice(hidden).map((message) => (
          <Bubble key={message.id} report={report} from={message.from} at={message.at} kind={message.kind} flags={flagsOf(message)} late={message.late} named={message.named}>
            <Body reportId={report.id} message={message} />
          </Bubble>
        ))}
        {kept.requests.map((request) => (
          <Bubble key={request.id} report={report} from={request.from} at={request.at} kind="request">
            {request.body}
          </Bubble>
        ))}
      </ol>
    </div>
  );
}

/** A view-once photo says so itself: its flags do not say it again. */
const flagsOf = ({ flags, photo }: EvidenceMessage) => (photo?.viewOnce ? flags.filter((flag) => flag !== 'view_once' && flag !== 'view_once_cleared') : flags);

/** One message under its sender's name and face; one that was pointed at has a ring round it. */
function Bubble({ report, from, at, kind, flags = [], late = false, named = false, children }: { report: AdminReportDetail; from: EvidenceRole; at: string; kind: string; flags?: readonly string[]; late?: boolean; named?: boolean; children: ReactNode }) {
  const { t } = useI18n();
  const user = from === 'reported' ? report.reported : from === 'reporter' ? report.reporter : null;
  return (
    <ChatBubble
      side={from === 'reporter' ? 'end' : 'start'}
      tone={from === 'reporter' ? 'end' : from === 'reported' ? 'start' : 'dashed'}
      label={<bdi>{user ? nameOf(t, user) : t('evidence.from.other')}</bdi>}
      avatar={<Avatar url={user?.photoUrl} size={32} />}
      badges={named && <Badge variant="warning">{t('evidence.named')}</Badge>}
      kind={kind}
      flags={flags}
      ring={named}
      at={at}
      note={late ? t('evidence.late') : undefined}
    >
      {children}
    </ChatBubble>
  );
}

function Body({ reportId, message }: { reportId: string; message: EvidenceMessage }) {
  const { t, locale } = useI18n();
  const { call, voice, photo, gif, body } = message;
  if (call) {
    return (
      <span className="text-muted-foreground">
        {t('chats.call.detail', {
          call: t(call.kind === 'video' ? 'evidence.call.video' : 'evidence.call.audio'),
          detail: call.outcome === 'completed' ? formatDuration(call.durationSeconds, locale) : t(`chats.call.${call.outcome}` as MessageKey),
        })}
      </span>
    );
  }
  if (voice) return <Voice reportId={reportId} messageId={message.id} durationMs={voice.durationMs} />;
  if (photo) return <Photo reportId={reportId} messageId={message.id} photo={photo} />;
  if (gif) return <Gif gif={gif} />;
  return body;
}

/** A file the complaint kept, fetched into memory when it is asked for, and forgotten with the card. */
function useKept(reportId: string, messageId: string, what: 'recording' | 'photo', accept: string) {
  const asked = useAsked(reportId, async () => URL.createObjectURL(await apiFile(`/v1/admin/reports/${reportId}/evidence/${messageId}/${what}`, { method: 'POST', body: {}, accept })));
  const { got } = asked;
  useEffect(() => () => {
    if (got) URL.revokeObjectURL(got);
  }, [got]);
  return asked;
}

function Voice({ reportId, messageId, durationMs }: { reportId: string; messageId: string; durationMs: number }) {
  const { t, locale } = useI18n();
  const { got: src, busy, press } = useKept(reportId, messageId, 'recording', 'audio/*');
  return (
    <span className="grid gap-2">
      <span className="flex flex-wrap items-center gap-3 text-muted-foreground">
        <span>{t('evidence.voice.length', { length: formatDuration(Math.round(durationMs / 1_000), locale) })}</span>
        {src === null && (
          <Button size="sm" variant="outline" onClick={press} disabled={busy}>
            <Play aria-hidden="true" />
            {t('evidence.voice.listen')}
          </Button>
        )}
      </span>
      {src !== null && <audio controls autoPlay src={src} aria-label={t('evidence.voice.player')} className="h-11 w-full max-w-xs" />}
    </span>
  );
}

/** A photo message: shown when it is asked for. One that was gone before the complaint could keep it says that instead. */
function Photo({ reportId, messageId, photo }: { reportId: string; messageId: string; photo: NonNullable<EvidenceMessage['photo']> }) {
  const { t, locale } = useI18n();
  const { got: src, busy, press } = useKept(reportId, messageId, 'photo', 'image/*');
  return (
    <span className="grid gap-2">
      <span className="flex flex-wrap items-center gap-3 text-muted-foreground">
        {photo.viewOnce && (
          <Badge variant="secondary">
            <Eye aria-hidden="true" />
            {t('evidence.photo.viewOnce')}
          </Badge>
        )}
        <span>{t('evidence.photo.size', { width: formatNumber(photo.width, locale), height: formatNumber(photo.height, locale) })}</span>
        {photo.cleared ? (
          <span>{t('evidence.photo.cleared')}</span>
        ) : (
          src === null && (
            <Button size="sm" variant="outline" onClick={press} disabled={busy}>
              <ImageIcon aria-hidden="true" />
              {t('evidence.photo.show')}
            </Button>
          )
        )}
      </span>
      {src !== null && <img src={src} alt={t('evidence.photo.alt')} width={photo.width} height={photo.height} className="h-auto max-h-96 w-auto max-w-full rounded-lg object-contain" />}
    </span>
  );
}

/** A GIF as anyone in the chat saw it, from the media host; its id is what the complaint kept. */
function Gif({ gif }: { gif: NonNullable<EvidenceMessage['gif']> }) {
  const { t } = useI18n();
  return (
    <span className="grid gap-2">
      {gif.url && <img src={gif.url} alt={t('evidence.gif.alt')} width={gif.width} height={gif.height} loading="lazy" referrerPolicy="no-referrer" className="h-auto max-h-64 w-auto max-w-full rounded-lg object-contain" />}
      <code dir="ltr" className="text-xs break-all text-muted-foreground">
        {gif.id}
      </code>
    </span>
  );
}
