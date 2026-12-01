import { ArrowLeft, ArrowRight, Compass } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { IconChip } from '@/components/ui/icon-chip';
import { useI18n } from '@/i18n/useI18n';

/** An address the panel has no page for: says so, with the way back to the dashboard. */
export function NotFoundPage() {
  const { t, dir } = useI18n();
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  return (
    <div className="flex min-h-[60dvh] flex-col items-center justify-center gap-5 px-4 text-center">
      <IconChip icon={Compass} tone="violet" size="lg" className="size-14 rounded-2xl [&>svg]:size-7" />
      <h1 className="text-page-title text-foreground">{t('notFound.title')}</h1>
      <Button asChild variant="outline">
        <Link to="/">
          <Back aria-hidden="true" />
          {t('notFound.back')}
        </Link>
      </Button>
    </div>
  );
}
