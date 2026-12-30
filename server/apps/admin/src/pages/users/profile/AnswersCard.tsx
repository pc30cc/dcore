import type { AdminUserDetails } from '@app/shared';
import { EyeOff, ListChecks } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/i18n/useI18n';
import { localized } from '@/lib/format';
import { FactCell, FactGrid } from '../Facts';
import { SectionCard } from '../SectionCard';
import { answerText, type Answer } from './answers';

/**
 * What a person chose or wrote in the fields of their profile: first what
 * everybody reads on their card, then, apart, what they keep from others.
 * Answers this role may not read are counted, never named.
 */
export function AnswersCard({ fields }: { fields: AdminUserDetails['fields'] }) {
  const { t } = useI18n();
  const seen = fields.items.filter((answer) => answer.public);
  const kept = fields.items.filter((answer) => !answer.public);
  if (fields.items.length === 0 && fields.hidden === 0) return null;
  return (
    <SectionCard icon={ListChecks} title={t('details.fields')}>
      {seen.length > 0 && <Answers answers={seen} />}
      {kept.length > 0 && (
        <div className={seen.length > 0 ? 'grid gap-3.5 border-t pt-4' : 'grid gap-3.5'}>
          <h3 className="flex items-center gap-2 text-[0.8125rem] font-semibold text-secondary-foreground">
            <EyeOff className="size-4 text-muted-foreground" aria-hidden="true" />
            {t('details.fields.private')}
          </h3>
          <Answers answers={kept} />
        </div>
      )}
      {fields.hidden > 0 && <p className="text-[0.8125rem] text-muted-foreground">{t('details.fields.hidden', { count: fields.hidden })}</p>}
    </SectionCard>
  );
}

function Answers({ answers }: { answers: readonly Answer[] }) {
  const { t, locale } = useI18n();
  return (
    <FactGrid>
      {answers.map((answer) => (
        <FactCell
          key={answer.id}
          dir="auto"
          label={
            <>
              <span dir="auto">{localized(answer.label, locale, answer.key)}</span>
              {answer.sensitive && <Badge variant="warning">{t('details.fields.sensitive')}</Badge>}
            </>
          }
        >
          {answerText(answer, locale) || t('common.none')}
        </FactCell>
      ))}
    </FactGrid>
  );
}
