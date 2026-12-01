import type { AdminStorageMember, Locale, StorageNoticeCode, StorageState } from '@app/shared';
import { CircleSlash, Cloud, Database, Eraser, FlaskConical, HardDrive, Pencil, Power, PowerOff, RefreshCw, Server, Stamp, Trash2, type LucideIcon } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import type { MessageKey } from '@/i18n/messages';
import { hasMessage, type Translate, type Wording } from '@/i18n/translate';
import { formatDateTime } from '@/lib/format';

/** Words and small rules the storage page, its cards and its dialogs share. */

const WIDE = '(min-width: 40rem)';

function subscribeWide(change: () => void): () => void {
  const media = window.matchMedia?.(WIDE);
  media?.addEventListener('change', change);
  return () => media?.removeEventListener('change', change);
}

/** Whether the window is wider than a phone (a card's actions are buttons; on a phone, a menu). */
export function useWide(): boolean {
  return useSyncExternalStore(
    subscribeWide,
    () => window.matchMedia?.(WIDE).matches ?? true,
    () => true,
  );
}

/** A code the worker or the server wrote, in words where the panel has them (else the code itself, in mono). */
export function codeText(code: string, t: Translate): { text: string; mono: boolean } {
  for (const key of [`storage.code.${code}`, `storage.error.${code}`]) if (hasMessage(key)) return { text: t(key), mono: false };
  return { text: code, mono: true };
}

/** A store's chip: the deployment's drive, a cloud bucket, an S3 server, an FTP server. */
export function memberIcon(member: Pick<AdminStorageMember, 'type' | 'source' | 'role'>): LucideIcon {
  if (member.source === 'env' || member.role === 'retired') return HardDrive;
  if (member.type === 'ftp') return Server;
  if (member.type === 'r2' || member.type === 'arvan') return Cloud;
  return Database;
}

export const STATE_VARIANT: Readonly<Record<StorageState, 'success' | 'info' | 'warning' | 'destructive' | 'muted'>> = {
  synced: 'success',
  copying: 'info',
  behind: 'warning',
  never: 'muted',
  walkNeeded: 'warning',
  needsTest: 'warning',
  unreadable: 'destructive',
  unreachable: 'destructive',
  heldWait: 'info',
};

/** The words of a member's state (a time, a share or a count where the state names one). */
export function stateWording(member: AdminStorageMember, photoEstimate: number): Wording | null {
  const state = member.state;
  if (state === null) return null;
  switch (state) {
    case 'copying': {
      const seen = member.walk?.mode === 'sync' ? member.walk.scanned : 0;
      // The sync walk lists every size the primary holds: three per photo.
      const whole = photoEstimate * 3;
      if (whole <= 0 || seen <= 0) return (t) => t('storage.state.copyingPlain');
      const share = Math.min(0.99, seen / whole);
      return (t, locale) => t('storage.state.copying', { pct: new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(share) });
    }
    case 'behind':
      return member.behindSince ? (t, locale) => t('storage.state.behind', { time: formatDateTime(member.behindSince!, locale) }) : (t) => t('storage.state.behindPlain');
    case 'unreachable': {
      const since = member.breaker.since ?? member.failingSince;
      return since ? (t, locale) => t('storage.state.unreachable', { time: formatDateTime(since, locale) }) : (t) => t('storage.state.unreachablePlain');
    }
    case 'heldWait': {
      const held = member.pendingDeletes?.held ?? 0;
      return (t) => (held === 1 ? t('storage.state.heldWaitOne') : t('storage.state.heldWait', { n: held }));
    }
    default:
      return (t) => t(`storage.state.${state}`);
  }
}

const SECRET_LABEL: Readonly<Record<string, MessageKey>> = {
  accessKeyId: 'providers.field.accessKeyId',
  secretAccessKey: 'providers.field.secretAccessKey',
  username: 'storage.field.username',
  password: 'storage.field.password',
};

export const secretLabel = (field: string, t: Translate): string => (SECRET_LABEL[field] ? t(SECRET_LABEL[field]) : field);

/** A length of time for an estimate: minutes, hours, days or weeks in the panel's words. */
export function formatLongSpan(seconds: number, locale: Locale): string {
  const unit = (value: number, name: 'minute' | 'hour' | 'day' | 'week', digits = 0) =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: name, unitDisplay: 'long', maximumFractionDigits: digits }).format(value);
  if (!Number.isFinite(seconds)) return '—';
  if (seconds < 3_600) return unit(Math.max(1, Math.round(seconds / 60)), 'minute');
  if (seconds < 172_800) return unit(Math.round(seconds / 3_600), 'hour');
  if (seconds < 14 * 86_400) return unit(Math.round(seconds / 86_400), 'day');
  return unit(Math.round((seconds / (7 * 86_400)) * 2) / 2, 'week', 1);
}

/** What a card's buttons ask the page to open. */
export type MemberAction = 'test' | 'edit' | 'on' | 'off' | 'resync' | 'remove' | 'mark' | 'wiped' | 'sameStore';

export const ACTION: Readonly<Record<MemberAction, { label: MessageKey; icon: LucideIcon }>> = {
  test: { label: 'storage.action.test', icon: FlaskConical },
  edit: { label: 'storage.action.edit', icon: Pencil },
  on: { label: 'storage.action.on', icon: Power },
  off: { label: 'storage.action.off', icon: PowerOff },
  resync: { label: 'storage.action.resync', icon: RefreshCw },
  mark: { label: 'storage.action.mark', icon: Stamp },
  remove: { label: 'storage.action.remove', icon: Trash2 },
  wiped: { label: 'storage.action.wiped', icon: Eraser },
  sameStore: { label: 'storage.action.sameStore', icon: CircleSlash },
};

/**
 * What can be done to a member now: the primary only tests; an old
 * deployment store is confirmed wiped or the same store; an abandoned one
 * can still be emptied once it answers; one being emptied waits.
 */
export function memberActions(member: AdminStorageMember): MemberAction[] {
  if (member.role === 'primary' || member.source === 'env') return ['test'];
  if (member.role === 'retired') return ['wiped', 'sameStore'];
  if (member.status === 'abandoned') return ['remove'];
  if (member.status === 'emptying') return [];
  const out: MemberAction[] = ['test', 'edit'];
  // Turned on only after a passing Test of its current keys and settings (else its Test hands over to Turn on).
  if (member.status === 'off' && member.lastTest?.ok === true && member.lastTest.current && !member.needsTest) out.push('on');
  if (member.status === 'on') {
    out.push('off');
    if (!member.needsTest && member.walk?.running !== true) out.push('resync');
  }
  if (member.markMissing) out.push('mark');
  if (member.status === 'off') out.push('remove');
  return out;
}

export const NOTICE: Readonly<Record<StorageNoticeCode, { key: MessageKey; tone: 'red' | 'amber' }>> = {
  moved: { key: 'storage.notice.moved', tone: 'red' },
  place_changed: { key: 'storage.notice.placeChanged', tone: 'red' },
  location_conflict: { key: 'storage.notice.conflict', tone: 'red' },
  primary_versioning: { key: 'storage.notice.primaryVersioning', tone: 'red' },
  orphan_brake: { key: 'storage.notice.orphanBrake', tone: 'amber' },
  held_missing: { key: 'storage.notice.heldMissing', tone: 'red' },
};

export const noticeTone = (code: StorageNoticeCode): 'red' | 'amber' => NOTICE[code].tone;

/** A member's name as the panel shows it: the deployment's own store by its words, any other by the name the owner gave it. */
export function memberName(member: { id: number; name: string; source?: string }, t: Translate): string {
  return member.id === 0 && member.name === 'deployment' ? t('storage.name.deployment') : member.name;
}
