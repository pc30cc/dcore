import type { Locale } from '@app/shared';
import { Eye } from 'lucide-react';
import { BrandMark } from '@/components/layout/BrandMark';
import { Card, CardBody, CardHead } from '@/components/ui/card';
import { useI18n } from '@/i18n/useI18n';
import { brand } from '@/lib/brand';
import { cn } from '@/lib/utils';

/**
 * How a campaign push looks on a phone's notification shade, in one
 * language: the app's mark and name, the title and the text, laid out in
 * that language's direction. An empty part shows its label, greyed.
 */
export function PushCard({ language, title, body }: { language: Locale; title: string; body: string }) {
  const { t } = useI18n();
  const dir = language === 'fa' ? 'rtl' : 'ltr';
  return (
    <div className="rounded-2xl bg-muted p-3 ring-1 ring-border ring-inset">
      <div lang={language} dir={dir} className="grid gap-1.5 rounded-xl bg-card p-3.5 text-start shadow-card">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <BrandMark className="size-4" />
          <bdi className="min-w-0 truncate">{brand.appName}</bdi>
        </div>
        <p data-slot="push-title" className={cn('text-sm leading-snug font-semibold break-words', title.trim() === '' && 'font-normal text-muted-foreground')}>
          {title.trim() === '' ? t('campaign.pushTitle') : title}
        </p>
        <p data-slot="push-body" className={cn('line-clamp-4 text-[0.8125rem] leading-relaxed break-words whitespace-pre-line', body.trim() === '' ? 'font-normal text-muted-foreground' : 'text-secondary-foreground')}>
          {body.trim() === '' ? t('campaign.pushBody') : body}
        </p>
      </div>
    </div>
  );
}

/** The draft's push in the language being written, beside the form. */
export function PushPreview({ language, title, body }: { language: Locale; title: string; body: string }) {
  const { t } = useI18n();
  return (
    <Card className="gap-0 py-0">
      <CardHead icon={Eye} title={t('campaign.preview')} />
      <CardBody>
        <PushCard language={language} title={title} body={body} />
      </CardBody>
    </Card>
  );
}
