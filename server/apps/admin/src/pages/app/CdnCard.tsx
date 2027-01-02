import type { MediaCdnProblem, MediaCdnProvider, MediaCdnView } from '@app/shared';
import { CircleCheck, Globe, TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { Field } from '@/components/form/Field';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { CDN_EXAMPLE, appKeys, checkMediaCdn, saveMediaCdn, useMediaCdn } from '@/lib/appSettings';
import { asApiError } from '@/lib/http';
import { fieldText, problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { SettingsCard } from './SettingsCard';

/**
 * The CDN the app's pictures, voices and videos come through: off, or one of
 * the providers with the address it serves at. The server tries it with a
 * file of its own before it is taken into use, and says what went wrong.
 */

const PROVIDERS: readonly MediaCdnProvider[] = ['off', 'bunny', 'cloudflare', 'arvan'];

export function CdnCard() {
  const cdn = useMediaCdn();
  if (cdn.isPending) return <TableSkeleton rows={3} />;
  if (cdn.isError) return <LoadError error={cdn.error} onRetry={() => void cdn.refetch()} />;
  return <CdnEditor key={cdn.data.version} view={cdn.data} />;
}

function CdnEditor({ view }: { view: MediaCdnView }) {
  const { t } = useI18n();
  const id = useId();
  const [provider, setProvider] = useState(view.provider);
  const [origin, setOrigin] = useState(view.origin ?? '');
  const [purgeKey, setPurgeKey] = useState('');
  const [zoneId, setZoneId] = useState(view.zoneId ?? '');
  const [issue, setIssue] = useState<string | null>(null);
  const [zoneIssue, setZoneIssue] = useState<string | null>(null);
  const [notice, setNotice] = useWording();
  const [busy, setBusy] = useState<'save' | 'check' | null>(null);
  const [passed, setPassed] = useState<{ ms: number; as: MediaCdnProvider | null } | null>(null);
  const on = provider !== 'off';
  const dirty = provider !== view.provider || (on && (origin.trim() !== (view.origin ?? '') || purgeKey.trim() !== '' || (provider === 'cloudflare' && zoneId.trim() !== (view.zoneId ?? ''))));
  const kept = view.purges && provider === view.provider;
  const name = (option: MediaCdnProvider) => t(`providers.cdn.name.${option}`);

  function clear() {
    setIssue(null);
    setZoneIssue(null);
    setNotice(null);
    setPassed(null);
  }

  const failed = (problem: string) => setNotice((t) => t(`providers.cdn.problem.${problem as MediaCdnProblem}`));

  function refused(error: unknown) {
    const failure = asApiError(error);
    if (failure.reason === 'settings_changed') {
      showToast((t) => t('settings.conflict'), 'error', 6_000);
      void queryClient.invalidateQueries({ queryKey: appKeys.cdn });
      return;
    }
    if (failure.reason === 'cdn_failed' && failure.problem) {
      failed(failure.problem);
      return;
    }
    const code = failure.errors.find((e) => e.pointer === '/origin')?.code;
    if (code) {
      setIssue(code);
      return;
    }
    const zone = failure.errors.find((e) => e.pointer === '/zoneId')?.code;
    if (zone) {
      setZoneIssue(zone);
      return;
    }
    setNotice((t, lang) => problemText(failure, t, lang));
  }

  async function save() {
    clear();
    setBusy('save');
    try {
      const saved = await saveMediaCdn({
        baseVersion: view.version,
        provider,
        origin: origin.trim() || null,
        ...(on && purgeKey.trim() !== '' ? { purgeKey: purgeKey.trim() } : {}),
        ...(provider === 'cloudflare' && zoneId.trim() !== '' ? { zoneId: zoneId.trim() } : {}),
      });
      queryClient.setQueryData(appKeys.cdn, saved);
      showToast((t) => t('common.saved'));
    } catch (error) {
      refused(error);
    } finally {
      setBusy(null);
    }
  }

  async function check() {
    if (provider === 'off') return;
    clear();
    setBusy('check');
    try {
      const result = await checkMediaCdn(provider, origin.trim());
      if (result.problem) failed(result.problem);
      else setPassed({ ms: result.ms ?? 0, as: result.seen });
    } catch (error) {
      refused(error);
    } finally {
      setBusy(null);
    }
  }

  return (
    <SettingsCard
      icon={Globe}
      title={t('providers.cdn.title')}
      badges={
        <Badge variant={view.provider === 'off' ? 'muted' : 'success'}>{view.provider === 'off' ? t('providers.cdn.direct') : t('providers.cdn.through', { name: name(view.provider) })}</Badge>
      }
      writable={view.source !== null}
      dirty={dirty}
      saving={busy !== null}
      notice={notice}
      changed={null}
      onSubmit={() => void save()}
      onDiscard={() => {
        setProvider(view.provider);
        setOrigin(view.origin ?? '');
        setPurgeKey('');
        setZoneId(view.zoneId ?? '');
        clear();
      }}
    >
      <p className="text-sm leading-relaxed text-muted-foreground">{t('providers.cdn.intro')}</p>
      {view.source === null && <p className="text-sm text-warning">{t('problem.cdnUnavailable')}</p>}
      <Segmented
        label={t('providers.cdn.choose')}
        value={provider}
        options={PROVIDERS}
        text={name}
        onChange={(next) => {
          setProvider(next);
          clear();
        }}
        className="w-full sm:w-fit"
      />
      {provider !== 'off' && view.source !== null && (
        <>
          <div className="grid gap-1.5 rounded-lg bg-muted/50 px-4 py-3 text-sm leading-relaxed">
            <p>{t(`providers.cdn.guide.${provider}`)}</p>
            <p dir="ltr" className="w-fit font-mono text-xs select-all">
              {view.source}
            </p>
          </div>
          <Field id={`${id}-origin`} label={t('providers.cdn.origin')} hint={t('providers.cdn.origin.hint')} error={issue === null ? undefined : (fieldText(issue, t) ?? t('appConfig.error.invalid'))}>
            {(control) => (
              <Input
                {...control}
                dir="ltr"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder={CDN_EXAMPLE}
                value={origin}
                onChange={(event) => {
                  setOrigin(event.target.value);
                  clear();
                }}
              />
            )}
          </Field>
          <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
            <Field id={`${id}-purge`} label={t('providers.cdn.purge')} optional={t('form.optional')} hint={t('providers.cdn.purge.hint')}>
              {(control) => (
                <Input
                  {...control}
                  type="password"
                  dir="ltr"
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder={kept ? t('providers.media.kept') : undefined}
                  value={purgeKey}
                  onChange={(event) => {
                    setPurgeKey(event.target.value);
                    clear();
                  }}
                />
              )}
            </Field>
            {provider === 'cloudflare' && (
              <Field id={`${id}-zone`} label={t('providers.cdn.zone')} error={zoneIssue === null ? undefined : (fieldText(zoneIssue, t) ?? t('appConfig.error.invalid'))}>
                {(control) => (
                  <Input
                    {...control}
                    dir="ltr"
                    autoComplete="off"
                    spellCheck={false}
                    value={zoneId}
                    onChange={(event) => {
                      setZoneId(event.target.value);
                      clear();
                    }}
                  />
                )}
              </Field>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2" aria-live="polite">
            <Button type="button" variant="outline" size="sm" disabled={busy !== null || origin.trim() === ''} onClick={() => void check()}>
              {busy === 'check' ? t('providers.cdn.checking') : t('providers.cdn.check')}
            </Button>
            {passed && (
              <span className="inline-flex items-center gap-1.5 text-sm">
                <CircleCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
                {t('providers.cdn.passed', { ms: passed.ms })}
              </span>
            )}
            {passed && passed.as !== provider && (
              <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
                <TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
                {passed.as === null ? t('providers.cdn.unseen', { name: name(provider) }) : t('providers.cdn.other', { name: name(passed.as) })}
              </span>
            )}
          </div>
        </>
      )}
    </SettingsCard>
  );
}
