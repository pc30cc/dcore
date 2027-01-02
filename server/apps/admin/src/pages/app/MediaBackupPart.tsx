import type { MediaBackupAction, MediaBackupView, MediaHomesView } from '@app/shared';
import { ArchiveRestore, Copy, DatabaseBackup, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { IconChip } from '@/components/ui/icon-chip';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { appKeys, runMediaBackup } from '@/lib/appSettings';
import { formatDateTime } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { formatBytes } from '@/lib/system';
import { showToast } from '@/lib/toast';

/** A machine's path or address under its name; a click copies it. */
function Place({ name, value }: { name: string; value: string }) {
  const { t } = useI18n();
  return (
    <div className="grid min-w-0 gap-1">
      <dt className="text-xs text-muted-foreground">{name}</dt>
      <dd className="min-w-0">
        <button
          type="button"
          dir="ltr"
          aria-label={t('common.copyId', { id: value })}
          onClick={() => void navigator.clipboard?.writeText(value).then(() => showToast((t) => t('common.copied')))}
          className="flex w-full items-start justify-between gap-3 rounded-lg border bg-background px-3 py-2 text-left font-mono text-xs leading-relaxed transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0 break-all">{value}</span>
          <Copy className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      </dd>
    </div>
  );
}

/** Where exactly our own server keeps the files, and how many they are. `held`: as the last backup counted them. */
export function OwnPlace({ own, held }: { own: NonNullable<MediaHomesView['own']>; held: MediaBackupView['last'] | undefined }) {
  const { t, locale } = useI18n();
  return (
    <div className="grid gap-4">
      <dl className="grid gap-4 sm:grid-cols-2">
        {own.path && (
          <div className="sm:col-span-2">
            <Place name={t('providers.media.place.path')} value={own.path} />
          </div>
        )}
        {own.endpoint && <Place name={t('providers.media.place.endpoint')} value={own.endpoint} />}
        {own.servedFrom && <Place name={t('providers.media.place.servedFrom')} value={own.servedFrom} />}
        <Place name={t('providers.media.field.mediaBucket')} value={own.mediaBucket} />
        <Place name={t('providers.media.field.privateBucket')} value={own.privateBucket} />
      </dl>
      {held && <p className="text-sm text-muted-foreground">{t('providers.media.place.holds', { files: t('providers.media.files', { count: held.stored }), size: formatBytes(held.storedBytes, locale) })}</p>}
    </div>
  );
}

/** The daily backup of the files on our own server: how it stands, one now, and the lost files back. `elsewhere`: another service holds them all too. */
export function MediaBackupPart({ backup, elsewhere }: { backup: MediaBackupView; elsewhere: boolean }) {
  const { t, locale } = useI18n();
  const [notice, setNotice] = useWording();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const { running, last, restored, error } = backup;
  const going = running !== null || backup.asked !== null;
  const files = (count: number) => t('providers.media.files', { count });
  const at = (ms: number) => formatDateTime(new Date(ms).toISOString(), locale);

  async function run(action: MediaBackupAction) {
    setNotice(null);
    setBusy(true);
    try {
      queryClient.setQueryData(appKeys.media, await runMediaBackup(action));
    } catch (failure) {
      setNotice((t, lang) => problemText(asApiError(failure), t, lang));
    } finally {
      setBusy(false);
      setAsking(false);
    }
  }

  return (
    <section aria-label={t('providers.media.backup.title')} className="grid gap-4 border-t pt-5">
      <div className="flex items-start gap-3">
        <IconChip icon={DatabaseBackup} tone={error || last?.missing ? 'amber' : last ? 'green' : 'neutral'} />
        <div className="grid min-w-0 gap-1">
          <h4 className="text-sm font-semibold">{t('providers.media.backup.title')}</h4>
          <p className="text-sm leading-relaxed text-muted-foreground">{t('providers.media.backup.about', { days: backup.keepDays })}</p>
        </div>
      </div>
      <div className="grid gap-1.5 text-sm" aria-live="polite">
        <p>{last ? t('providers.media.backup.last', { when: at(last.at), files: files(last.files), size: formatBytes(last.bytes, locale) }) : t('providers.media.backup.never')}</p>
        {restored && <p>{t('providers.media.backup.restored', { when: at(restored.at), files: files(restored.files) })}</p>}
        {going && (
          <p className="font-medium text-primary">
            {running ? t(running.kind === 'backup' ? 'providers.media.backup.running' : 'providers.media.backup.restoring', { files: files(running.seen) }) : t('providers.media.backup.waiting')}
          </p>
        )}
        {last && last.missing > 0 && (
          <p className="flex items-start gap-1.5 text-warning">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {t('providers.media.backup.missing', { files: files(last.missing) })}
          </p>
        )}
        {error && !going && <p className="text-warning">{t(`providers.media.backup.problem.${error}`)}</p>}
      </div>
      {backup.path && (
        <dl>
          <Place name={t('providers.media.backup.path')} value={backup.path} />
        </dl>
      )}
      {!elsewhere && <p className="text-xs leading-relaxed text-muted-foreground">{t('providers.media.backup.sameDisk')}</p>}
      {notice && (
        <p role="alert" className="text-sm text-destructive">
          <Worded text={notice} />
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={busy || going} onClick={() => void run('backup')}>
          <DatabaseBackup className="size-4" aria-hidden="true" />
          {t('providers.media.backup.do.backup')}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={busy || going || !last} onClick={() => setAsking(true)}>
          <ArchiveRestore className="size-4" aria-hidden="true" />
          {t('providers.media.backup.do.restore')}
        </Button>
      </div>
      {asking && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setAsking(false)}
          title={t('providers.media.backup.ask.title')}
          description={t('providers.media.backup.ask.text')}
          confirmLabel={t('providers.media.backup.do.restore')}
          busy={busy}
          onConfirm={() => void run('restore')}
        />
      )}
    </section>
  );
}
