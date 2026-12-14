import type { AdminStorageMember, StorageBackupState, StorageBackupView } from '@app/shared';
import { TriangleAlert, type LucideIcon } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import type { MessageKey } from '@/i18n/messages';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { Worded } from '@/i18n/Worded';
import { formatDateTime, unbreakable } from '@/lib/format';
import { formatBytes } from '@/lib/system';
import { cn } from '@/lib/utils';
import { codeText, secretLabel, shownState, STATE_VARIANT, stateWording } from './words';

/** Pieces the storage page, its cards and its dialogs share. */

export function CodeWord({ code }: { code: string }) {
  const { t } = useI18n();
  const word = codeText(code, t);
  return word.mono ? (
    <span dir="ltr" className="font-mono text-xs">
      {word.text}
    </span>
  ) : (
    <>{word.text}</>
  );
}

export function StateBadge({ member, photoEstimate }: { member: AdminStorageMember; photoEstimate: number }) {
  const wording = stateWording(member, photoEstimate);
  const state = shownState(member);
  if (!wording || state === null) return null;
  // A copying walk held back until its next try (a back-off after a failed run) is not copying: it waits.
  if (state === 'copying' && member.walk?.waitingUntil) {
    return (
      <Badge variant="warning" dot data-state="waiting" className="whitespace-normal">
        <Worded text={(t) => t('storage.state.waiting')} />
      </Badge>
    );
  }
  return (
    <Badge variant={STATE_VARIANT[state]} dot data-state={state} className="whitespace-normal">
      <Worded text={wording} />
    </Badge>
  );
}

const BACKUP_STATE: Readonly<Record<StorageBackupState, { word: MessageKey; variant: 'success' | 'warning' | 'destructive' | 'muted' }>> = {
  ok: { word: 'storage.backups.state.ok', variant: 'success' },
  late: { word: 'storage.backups.state.late', variant: 'warning' },
  failing: { word: 'storage.backups.state.failing', variant: 'destructive' },
  none: { word: 'storage.backups.state.none', variant: 'muted' },
};

/** The state of a store's database backup copies (or the worst of several) as a pill. */
export function BackupStateBadge({ state }: { state: StorageBackupState }) {
  const { t } = useI18n();
  return (
    <Badge variant={BACKUP_STATE[state].variant} dot className="whitespace-normal" data-backup-state={state}>
      {t(BACKUP_STATE[state].word)}
    </Badge>
  );
}

/**
 * A store's database backup copies: their state while it is marked (none once it is not), the newest copy's run time
 * and size while it holds any, and a failure's code and time.
 */
export function BackupCopies({ backups }: { backups: StorageBackupView }) {
  const { t, locale } = useI18n();
  const time = (iso: string) => unbreakable(formatDateTime(iso, locale));
  return (
    <span className="grid justify-items-start gap-1" data-backups={backups.state ?? 'unmarked'}>
      {backups.state !== null && <BackupStateBadge state={backups.state} />}
      {backups.newestAt !== null && backups.sizeBytes !== null && (
        <span className="text-xs text-muted-foreground">{t('storage.backups.newest', { time: time(backups.newestAt), size: formatBytes(backups.sizeBytes, locale) })}</span>
      )}
      {backups.state === 'failing' && backups.code !== null && (
        <span className="text-xs text-destructive">
          <CodeWord code={backups.code} />
          {backups.triedAt !== null && <span className="text-muted-foreground">{` · ${time(backups.triedAt)}`}</span>}
        </span>
      )}
    </span>
  );
}

/** A label and its value on a card; a value written in Latin (an address, a bucket) keeps its own direction. */
export function Fact({ label, children, ltr = false, className }: { label: ReactNode; children: ReactNode; ltr?: boolean; className?: string }) {
  return (
    <div className={cn('grid min-w-0 content-start gap-0.5', className)}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn('min-w-0 text-sm break-words text-foreground', ltr && 'font-mono text-[0.8125rem]')}>{ltr ? <bdi dir="ltr">{children}</bdi> : children}</dd>
    </div>
  );
}

/** A secret or a location by its fingerprint only ("••• 1a2b3c4d5e6f"); one this server cannot open in red. */
export function FingerprintPill({ label, fingerprint, unreadable = false }: { label: string; fingerprint: string | null; unreadable?: boolean }) {
  const { t } = useI18n();
  return (
    <Badge variant={unreadable ? 'destructive' : 'outline'} className="max-w-full font-mono" title={label}>
      <span className={cn('truncate font-sans font-normal', !unreadable && 'text-muted-foreground')}>{label}</span>
      <span aria-hidden="true" dir="ltr">
        ••• {fingerprint ?? ''}
      </span>
      <span className="sr-only">{fingerprint ? t('providers.fingerprint', { fp: fingerprint }) : t('providers.source.unreadable')}</span>
    </Badge>
  );
}

/** A member's key fingerprints (and its location's, the one audit rows show). */
export function Fingerprints({ member }: { member: AdminStorageMember }) {
  const { t } = useI18n();
  const secrets = Object.entries(member.secrets).filter(([, view]) => view.set);
  if (secrets.length === 0 && !member.locationFingerprint) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {secrets.map(([field, view]) => (
        <li key={field} className="max-w-full">
          <FingerprintPill label={secretLabel(field, t)} fingerprint={view.fingerprint} unreadable={view.unreadable} />
        </li>
      ))}
      {member.locationFingerprint && (
        <li className="max-w-full">
          <FingerprintPill label={t('storage.field.location')} fingerprint={member.locationFingerprint} />
        </li>
      )}
    </ul>
  );
}

/** A line under a heading that warns or tells: red, amber or blue with its icon; quiet without a tone. */
export function Line({ tone, icon, children, className }: { tone?: 'red' | 'amber' | 'blue' | undefined; icon?: LucideIcon | undefined; children: ReactNode; className?: string | undefined }) {
  const Icon = icon ?? TriangleAlert;
  const colour = tone === 'red' ? 'bg-destructive-soft text-destructive' : tone === 'amber' ? 'bg-warning-soft text-warning' : tone === 'blue' ? 'bg-info-soft text-info' : 'bg-muted/70 text-muted-foreground';
  return (
    <p data-tone={tone ?? 'quiet'} className={cn('flex items-start gap-2 rounded-lg px-3 py-2 text-sm leading-relaxed', colour, className)}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** A refusal or failure inside a dialog, in the panel's words. */
export function Problem({ text }: { text: Wording | null }) {
  if (!text) return null;
  return (
    <p className="flex items-start gap-2 rounded-lg bg-destructive-soft px-3.5 py-2.5 text-sm text-destructive" aria-live="polite">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <Worded text={text} />
    </p>
  );
}

/** The typed name an irreversible step asks for: the store's name shown, typed again. */
export function TypedName({ name, value, onChange, invalid }: { name: string; value: string; onChange: (value: string) => void; invalid?: boolean }) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="grid gap-2">
      <label htmlFor={id} className="text-sm font-medium">
        <Worded text={(t) => t('storage.confirm.typeName', { name })} />
      </label>
      <Input id={id} dir="auto" autoComplete="off" spellCheck={false} value={value} aria-invalid={invalid ?? false} onChange={(event) => onChange(event.target.value)} />
      {invalid && <p className="text-sm text-destructive">{t('storage.error.confirm_mismatch')}</p>}
    </div>
  );
}

