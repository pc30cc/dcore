import { RotateCw, TriangleAlert } from 'lucide-react';
import { useRouteError } from 'react-router';
import { Button } from '@/components/ui/button';
import { IconChip } from '@/components/ui/icon-chip';
import { useI18n } from '@/i18n/useI18n';
import { isChunkLoadError, reloadOnceForNewBuild } from '@/lib/staleChunks';

/** A route that threw: a page from an older build reloads once; anything else says so, with a reload button. */
export function RouteError() {
  const error = useRouteError();
  const { t } = useI18n();
  if (isChunkLoadError(error) && reloadOnceForNewBuild()) return null;
  return (
    <div role="alert" className="flex min-h-[60dvh] flex-col items-center justify-center gap-5 px-4 text-center">
      <IconChip icon={TriangleAlert} tone="amber" size="lg" className="size-14 rounded-2xl [&>svg]:size-7" />
      <h1 className="text-page-title text-foreground">{t('routeError.title')}</h1>
      <p className="max-w-md text-muted-foreground">{t(isChunkLoadError(error) ? 'routeError.newVersion' : 'routeError.body')}</p>
      <Button variant="outline" onClick={() => window.location.reload()}>
        <RotateCw aria-hidden="true" />
        {t('routeError.reload')}
      </Button>
    </div>
  );
}
