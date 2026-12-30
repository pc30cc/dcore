import type { AdminAction, AdminUserDetail } from '@app/shared';
import { BadgeX, EyeOff, Gavel, ImageOff, LogOut, ShieldAlert, ShieldOff, Smartphone, StickyNote, TriangleAlert, Type, Undo2, type LucideIcon } from 'lucide-react';
import { CopyId } from '@/components/CopyId';
import { Badge } from '@/components/ui/badge';
import { IconChip, type Tone } from '@/components/ui/icon-chip';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { formatDate, formatDateTime } from '@/lib/format';
import { useUserPages } from '@/lib/queries';
import { LIFT_DEFAULT_TEXT, actionTone, photoNoteId, reasonLabel, reasonlessKinds, teamTextKinds, textPartsOf } from '@/lib/users';
import { RecordList } from '../record/parts';

/** Every moderation record of the person, newest first: the shadowban and internal notes included. */
export function ModerationTab({ user }: { user: AdminUserDetail }) {
  const { t } = useI18n();
  const pages = useUserPages<AdminAction>(user.id, 'moderation', `/v1/admin/users/${user.id}/moderation`);
  const items = pages.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <RecordList read={pages} icon={Gavel} empty={t('user.record.moderation.empty')} count={items.length}>
      {items.map((action) => (
        <ActionRow key={action.id} action={action} />
      ))}
    </RecordList>
  );
}

/**
 * One record. What the person read (a warning's, suspension's or ban's
 * text) is in a box; a text rejection names its parts in words (its note is
 * written by the server); the text of a lift or of a verified mark taken
 * back is internal (empty for a caller without moderation.read); a sign-out
 * or a device ban has no reason of its own.
 */
export function ActionRow({ action }: { action: AdminAction }) {
  const { t, locale } = useI18n();
  const by = action.admin ? t('moderation.by', { name: action.admin.displayName }) : t('common.automatic');
  const parts = action.kind === 'text_rejected' && action.note ? textPartsOf(action.note, t) : null;
  // The team's own text comes empty to a caller without moderation.read (it is internal).
  // A photo rejection's note is the server's own ("photo <id>"): the photo, not a note.
  const photoId = action.kind === 'photo_rejected' ? photoNoteId(action.note) : null;
  const note = parts || photoId ? null : teamTextKinds.has(action.kind) ? (action.reasonText && action.reasonText !== LIFT_DEFAULT_TEXT ? action.reasonText : null) : action.note;
  const [Icon, tone, mirror = false] = KIND_LOOK[action.kind] ?? [StickyNote, 'neutral'];
  return (
    <li className="flex gap-3.5 px-4 py-4 text-sm sm:px-5">
      <IconChip icon={Icon} tone={tone} mirror={mirror} className="mt-0.5" />
      <div className="grid min-w-0 flex-1 gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={actionTone[action.kind] ?? 'secondary'}>{t(`kind.action.${action.kind}` as MessageKey)}</Badge>
          {!reasonlessKinds.has(action.kind) && <span className="font-semibold">{t(reasonLabel(action))}</span>}
          {action.standing && (
            <Badge variant="outline" dot>
              {t('moderation.standing')}
            </Badge>
          )}
          <span className="ms-auto text-xs whitespace-nowrap text-muted-foreground tabular-nums">{formatDateTime(action.startsAt, locale)}</span>
        </div>
        {(action.kind === 'warning' || action.kind === 'suspension' || action.kind === 'ban') && (
          <p dir="auto" className="rounded-lg border bg-muted/60 px-3.5 py-2.5 leading-relaxed whitespace-pre-wrap">
            {action.reasonText}
          </p>
        )}
        {parts && (
          <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
            <span className="font-medium">{t('texts.parts')}:</span>
            {parts.map((part) => (
              <Badge key={part} variant="outline">
                {part}
              </Badge>
            ))}
          </div>
        )}
        {photoId && (
          <p className="flex flex-wrap items-center gap-1.5 text-muted-foreground max-sm:[&>button]:min-h-10">
            <span>{t('moderation.photo')}</span>
            <CopyId value={photoId} />
          </p>
        )}
        {note && (
          <p className="whitespace-pre-wrap text-muted-foreground">
            <span className="font-medium text-secondary-foreground">{t('moderation.note')}: </span>
            <bdi>{note}</bdi>
          </p>
        )}
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>{by}</span>
          {(action.kind === 'suspension' || action.kind === 'ban' || action.kind === 'shadowban') && (
            <span>
              {action.endsAt
                ? t('moderation.until', {
                    date: formatDate(action.endsAt, locale),
                  })
                : t('common.permanent')}
            </span>
          )}
          {action.revokedAt && (
            <span>
              {action.revokedBy
                ? t('moderation.liftedBy', {
                    date: formatDate(action.revokedAt, locale),
                    name: action.revokedBy.displayName,
                  })
                : t('moderation.lifted', {
                    date: formatDate(action.revokedAt, locale),
                  })}
            </span>
          )}
        </div>
        {action.appeal && (
          <div className="grid gap-1.5 rounded-lg border border-primary-line bg-primary-soft px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
              {t('moderation.appeal')}
              <Badge variant={action.appeal.status === 'open' ? 'warning' : action.appeal.status === 'overturned' ? 'success' : 'muted'} dot>
                {t(`appealStatus.${action.appeal.status}` as MessageKey)}
              </Badge>
            </div>
            <p dir="auto" className="leading-relaxed whitespace-pre-wrap">
              {action.appeal.body}
            </p>
            {action.appeal.decisionText && (
              <p className="whitespace-pre-wrap text-muted-foreground">
                <span className="font-medium text-secondary-foreground">{t('moderation.decision')}: </span>
                <bdi>{action.appeal.decisionText}</bdi>
              </p>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

/** A record's icon and its chip's tone: penalties in their state's colour, a lift in green, the rest quiet; `true` mirrors a direction-bearing icon in Persian. */
const KIND_LOOK: Partial<Record<AdminAction['kind'], readonly [LucideIcon, Tone, boolean?]>> = {
  warning: [TriangleAlert, 'amber'],
  suspension: [ShieldAlert, 'amber'],
  ban: [ShieldOff, 'red'],
  shadowban: [EyeOff, 'amber'],
  lift: [Undo2, 'green', true],
  photo_rejected: [ImageOff, 'neutral'],
  text_rejected: [Type, 'neutral'],
  verification_revoked: [BadgeX, 'neutral'],
  device_ban: [Smartphone, 'red'],
  sessions_revoked: [LogOut, 'neutral', true],
};
