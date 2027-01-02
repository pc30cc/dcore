import { bunnyRegions, mediaHomeSecretFields, storageArvanRegions, type MediaHomeAction, type MediaHomeProblem, type MediaHomeVendor, type MediaHomeView, type MediaHomesView, type MediaRemoteVendor } from '@app/shared';
import { Archive, CircleCheck, Cloud, CloudSun, Database, Rabbit, Server, type LucideIcon } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Field } from '@/components/form/Field';
import { LoadError, TableSkeleton } from '@/components/QueryState';
import { ConfirmDialog } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHead } from '@/components/ui/card';
import { IconChip } from '@/components/ui/icon-chip';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { useWording } from '@/i18n/useWording';
import { Worded } from '@/i18n/Worded';
import { appKeys, checkMediaHome, saveMediaHome, setMediaHome, useMediaHomes } from '@/lib/appSettings';
import { asApiError } from '@/lib/http';
import { fieldText, problemText } from '@/lib/problemText';
import { queryClient } from '@/lib/queries';
import { showToast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { MediaBackupPart, OwnPlace } from './MediaBackupPart';

/**
 * Where the app's pictures, voices and videos are kept: the services on one
 * side, the chosen one's place, keys and standing on the other. One is the
 * main store; any other may hold a copy of everything, and becomes the main
 * one with a button once it does. Keys are written, never read back.
 */

const ICONS: Readonly<Record<MediaHomeVendor, LucideIcon>> = { server: Server, bunny: Rabbit, r2: Cloud, arvan: CloudSun, minio: Database, s3: Archive };

type Part = 'region' | 'accountId' | 'endpoint' | 'mediaBucket' | 'privateBucket' | 'pullUrl';
const PARTS: Readonly<Record<MediaRemoteVendor, readonly Part[]>> = {
  bunny: ['region', 'mediaBucket', 'privateBucket', 'pullUrl'],
  r2: ['accountId', 'mediaBucket', 'privateBucket'],
  arvan: ['region', 'mediaBucket', 'privateBucket'],
  minio: ['endpoint', 'region', 'mediaBucket', 'privateBucket'],
  s3: ['endpoint', 'region', 'mediaBucket', 'privateBucket'],
};
const REGIONS: Partial<Record<MediaRemoteVendor, readonly string[]>> = { bunny: bunnyRegions, arvan: storageArvanRegions };
const OPTIONAL: readonly string[] = ['pullUrl', 'tokenKey', 'apiKey'];
const EXAMPLES: Partial<Record<Part, string>> = { endpoint: 'https://s3.example.com', pullUrl: 'https://name.b-cdn.net' };

const nameKey = (vendor: MediaHomeVendor): MessageKey => `providers.media.name.${vendor}`;

export function MediaHomesCard() {
  const { t } = useI18n();
  const homes = useMediaHomes();
  const [chosen, setChosen] = useState<MediaHomeVendor | null>(null);
  if (homes.isPending) return <TableSkeleton rows={5} />;
  if (homes.isError) return <LoadError error={homes.error} onRetry={() => void homes.refetch()} />;
  const view = homes.data;
  const at = chosen ?? view.main;
  const home = view.homes.find((one) => one.vendor === at)!;

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHead icon={Database} tone="violet" title={t('providers.media.title')} hint={<Badge variant="success">{t('providers.media.mainIs', { name: t(nameKey(view.main)) })}</Badge>} />
      <div data-slot="card-content" className="grid gap-5 px-5 pt-5 pb-6">
        <p className="text-sm leading-relaxed text-muted-foreground">{t('providers.media.intro')}</p>
        {!view.available && <p className="text-sm text-warning">{t('problem.mediaUnavailable')}</p>}
        <div className="grid gap-5 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <ul aria-label={t('providers.media.title')} className="grid grid-cols-2 content-start gap-1.5 lg:grid-cols-1">
            {view.homes.map((one) => (
              <li key={one.vendor}>
                <button
                  type="button"
                  aria-pressed={one.vendor === at}
                  onClick={() => setChosen(one.vendor)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-start transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    one.vendor === at ? 'border-primary-line bg-primary-soft' : 'border-transparent hover:bg-muted',
                  )}
                >
                  <IconChip icon={ICONS[one.vendor]} tone={one.state === 'main' ? 'green' : one.state === 'copy' ? 'blue' : 'neutral'} />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="truncate text-sm font-semibold">{t(nameKey(one.vendor))}</span>
                    <span className="truncate text-xs text-muted-foreground">{t(`providers.media.state.${one.state}`)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="grid min-w-0 content-start gap-5">
            <Standing key={`${home.vendor}-standing`} view={view} home={home} />
            {home.vendor === 'server' && view.own && <OwnPlace own={view.own} held={view.main === 'server' ? view.backup?.last : null} />}
            {home.vendor !== 'server' && <HomeForm key={`${home.vendor}-${view.version}`} view={view} home={home} vendor={home.vendor} />}
          </div>
        </div>
        {view.backup && <MediaBackupPart backup={view.backup} elsewhere={view.homes.some((one) => one.vendor !== 'server' && (one.state === 'main' || one.ready))} />}
      </div>
    </Card>
  );
}

/** Words for a refused call; a save made on old settings loads them again. */
function useRefusal() {
  const [notice, setNotice] = useWording();
  const problem = (found: string) => setNotice((t) => t(`providers.media.problem.${found as MediaHomeProblem}`));
  const refused = (error: unknown) => {
    const failure = asApiError(error);
    if (failure.reason === 'settings_changed') {
      showToast((t) => t('settings.conflict'), 'error', 6_000);
      void queryClient.invalidateQueries({ queryKey: appKeys.media });
    } else if (failure.reason === 'media_failed' && failure.problem) problem(failure.problem);
    else setNotice((t, lang) => problemText(failure, t, lang));
    return failure;
  };
  return { notice, clear: () => setNotice(null), problem, refused };
}

/** How a store stands, and what can be done with it. */
function Standing({ view, home }: { view: MediaHomesView; home: MediaHomeView }) {
  const { t } = useI18n();
  const { notice, clear, refused } = useRefusal();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<'main' | 'stop' | 'forget' | null>(null);
  const name = t(nameKey(home.vendor));
  const { state, job } = home;
  if (state === 'none') return <p className="rounded-xl bg-muted/50 px-4 py-3 text-sm leading-relaxed">{t(`providers.media.guide.${home.vendor}`)}</p>;

  async function act(action: MediaHomeAction) {
    clear();
    setBusy(true);
    try {
      queryClient.setQueryData(appKeys.media, await setMediaHome(home.vendor, { baseVersion: view.version, action }));
      showToast((t) => t('common.saved'));
    } catch (error) {
      refused(error);
    } finally {
      setBusy(false);
      setAsking(null);
    }
  }

  const filling = state === 'copy' && !home.ready;
  return (
    <section className="grid gap-3 rounded-xl bg-muted/50 px-4 py-3.5" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold">{name}</h4>
        <Badge variant={state === 'main' ? 'success' : state === 'copy' ? 'default' : 'muted'}>{t(`providers.media.state.${state}`)}</Badge>
      </div>
      <p className="text-sm leading-relaxed text-muted-foreground">
        {state === 'main'
          ? t('providers.media.about.main')
          : state === 'saved'
            ? t('providers.media.about.saved')
            : state === 'leaving'
              ? t('providers.media.about.leaving', { seen: job?.moved ?? 0 })
              : filling
                ? job?.done
                  ? t('providers.media.about.owed', { count: home.owed })
                  : t('providers.media.about.filling', { seen: job?.seen ?? 0 })
                : t('providers.media.about.ready')}
      </p>
      {job?.error && !job.done && <p className="text-sm text-warning">{t('providers.media.about.stuck')}</p>}
      {state !== 'main' && (
        <div className="flex flex-wrap gap-2">
          {state === 'copy' && (
            <Button type="button" size="sm" disabled={busy || !home.ready} onClick={() => setAsking('main')}>
              {t('providers.media.do.main')}
            </Button>
          )}
          {(state === 'saved' || state === 'leaving') && (
            <Button type="button" size="sm" disabled={busy} onClick={() => void act('copy')}>
              {t('providers.media.do.copy')}
            </Button>
          )}
          {state === 'copy' && (
            <>
              <Button type="button" size="sm" variant="outline" disabled={busy || job?.done === false} onClick={() => void act('fill')}>
                {t('providers.media.do.fill')}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setAsking('stop')}>
                {t('providers.media.do.stop')}
              </Button>
            </>
          )}
          {state === 'saved' && home.vendor !== 'server' && (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setAsking('forget')}>
              {t('providers.media.do.forget')}
            </Button>
          )}
        </div>
      )}
      {notice && (
        <p role="alert" className="text-sm text-destructive">
          <Worded text={notice} />
        </p>
      )}
      {asking && (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setAsking(null)}
          title={t(`providers.media.ask.${asking}.title`, { name })}
          description={t(`providers.media.ask.${asking}.text`, { name })}
          confirmLabel={t(`providers.media.do.${asking}`)}
          destructive={asking !== 'main'}
          busy={busy}
          onConfirm={() => void act(asking)}
        />
      )}
    </section>
  );
}

function HomeForm({ view, home, vendor }: { view: MediaHomesView; home: MediaHomeView; vendor: MediaRemoteVendor }) {
  const { t } = useI18n();
  const id = useId();
  const start = (): Record<Part, string> => {
    const held = (home.location ?? {}) as Partial<Record<Part, string | null>>;
    const region = held.region ?? REGIONS[vendor]?.[0] ?? 'us-east-1';
    return { region, accountId: held.accountId ?? '', endpoint: held.endpoint ?? '', mediaBucket: held.mediaBucket ?? '', privateBucket: held.privateBucket ?? '', pullUrl: held.pullUrl ?? '' };
  };
  const [place, setPlace] = useState(start);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'save' | 'check' | null>(null);
  const [passed, setPassed] = useState<number | null>(null);
  const { notice, clear, problem, refused } = useRefusal();
  const parts = PARTS[vendor];
  const first = start();
  const dirty = parts.some((part) => place[part].trim() !== first[part]) || Object.values(secrets).some((value) => value.trim() !== '');
  const zones = vendor === 'bunny';

  function reset() {
    clear();
    setIssues({});
    setPassed(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!dirty || busy) return;
    reset();
    setBusy('save');
    try {
      // Without its CDN address the store takes none.
      const location = Object.fromEntries(parts.map((part) => [part, place[part].trim() === '' && part === 'pullUrl' ? null : place[part].trim()]));
      const typed = Object.fromEntries(Object.entries(secrets).filter(([, value]) => value.trim() !== ''));
      queryClient.setQueryData(appKeys.media, await saveMediaHome(vendor, { baseVersion: view.version, location: { ...home.location, ...location }, secrets: typed }));
      showToast((t) => t('common.saved'));
    } catch (error) {
      const failure = refused(error);
      const found = Object.fromEntries(failure.errors.map((e) => [(e.pointer ?? '').split('/').pop() ?? '', e.code]));
      if (Object.keys(found).length > 0) {
        setIssues(found);
        clear();
      }
    } finally {
      setBusy(null);
    }
  }

  async function check() {
    reset();
    setBusy('check');
    try {
      const result = await checkMediaHome(vendor);
      if (result.problem) problem(result.problem);
      else setPassed(result.ms ?? 0);
    } catch (error) {
      refused(error);
    } finally {
      setBusy(null);
    }
  }

  const issueOf = (name: string) => (issues[name] === undefined ? undefined : (fieldText(issues[name], t) ?? t('appConfig.error.invalid')));
  const partLabel = (part: Part): MessageKey => (zones && (part === 'mediaBucket' || part === 'privateBucket') ? `providers.media.field.${part}.zone` : `providers.media.field.${part}`);
  const optional = (name: string) => (OPTIONAL.includes(name) ? { optional: t('form.optional') } : {});

  return (
    <form onSubmit={(event) => void save(event)} noValidate className="grid gap-5">
      {home.state !== 'none' && <p className="text-xs leading-relaxed text-muted-foreground">{t(`providers.media.guide.${vendor}`)}</p>}
      <fieldset disabled={!view.available || busy !== null} className="grid min-w-0 gap-x-4 gap-y-5 sm:grid-cols-2">
        {parts.map((part) => (
          <Field
            key={part}
            id={`${id}-${part}`}
            label={t(partLabel(part))}
            error={issueOf(part)}
            {...(part === 'mediaBucket' || part === 'privateBucket' || part === 'pullUrl' ? { hint: t(`providers.media.hint.${part}`) } : {})}
            {...optional(part)}
          >
            {(control) =>
              part === 'region' && REGIONS[vendor] ? (
                <NativeSelect {...control} dir="ltr" value={place.region} onChange={(event) => setPlace({ ...place, region: event.target.value })}>
                  {REGIONS[vendor].map((region) => (
                    <option key={region} value={region}>
                      {region}
                    </option>
                  ))}
                </NativeSelect>
              ) : (
                <Input
                  {...control}
                  dir="ltr"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={EXAMPLES[part]}
                  value={place[part]}
                  onChange={(event) => {
                    setPlace({ ...place, [part]: event.target.value });
                    reset();
                  }}
                />
              )
            }
          </Field>
        ))}
        {(mediaHomeSecretFields[vendor] as readonly string[]).map((name) => (
          <Field
            key={name}
            id={`${id}-${name}`}
            label={t(`providers.media.field.${name}` as MessageKey)}
            error={issueOf(name)}
            {...(name === 'tokenKey' || name === 'apiKey' ? { hint: t(`providers.media.hint.${name}`) } : {})}
            {...optional(name)}
          >
            {(control) => (
              <Input
                {...control}
                type="password"
                dir="ltr"
                autoComplete="new-password"
                spellCheck={false}
                placeholder={home.set.includes(name) ? t('providers.media.kept') : undefined}
                value={secrets[name] ?? ''}
                onChange={(event) => {
                  setSecrets({ ...secrets, [name]: event.target.value });
                  reset();
                }}
              />
            )}
          </Field>
        ))}
      </fieldset>
      {notice && (
        <p role="alert" className="text-sm text-destructive">
          <Worded text={notice} />
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3" aria-live="polite">
        <Button type="submit" disabled={!view.available || !dirty || busy !== null} variant={dirty ? 'default' : 'outline'}>
          {busy === 'save' ? t('providers.cdn.checking') : t('providers.media.save')}
        </Button>
        {home.state !== 'none' && (
          <Button type="button" variant="outline" disabled={dirty || busy !== null} onClick={() => void check()}>
            {busy === 'check' ? t('providers.cdn.checking') : t('providers.cdn.check')}
          </Button>
        )}
        {passed !== null && (
          <span className="inline-flex items-center gap-1.5 text-sm">
            <CircleCheck className="size-4 shrink-0 text-success" aria-hidden="true" />
            {t('providers.media.passed', { ms: passed })}
          </span>
        )}
      </div>
    </form>
  );
}
