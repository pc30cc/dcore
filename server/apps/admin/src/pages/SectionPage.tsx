import { Construction } from 'lucide-react';
import { PageHeader } from '@/components/layout/PageHeader';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { useI18n } from '@/i18n/useI18n';
import type { Section } from '@/lib/sections';

/** A section whose admin API is not built yet: says so. */
export function SectionPage({ section }: { section: Section }) {
  const { t } = useI18n();
  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader title={t(section.label)} />
      <Card className="py-0">
        <EmptyState icon={Construction} tone="amber" title={t('section.pending.title')} body={t('section.pending.body', { section: section.spec ?? 0 })} />
      </Card>
    </div>
  );
}
