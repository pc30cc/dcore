import type { AdminHold, AdminReportDetail, EmergencyKind, Locale } from '@app/shared';
import { Lock, Phone, ShieldCheck, Siren } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { apiRequest } from '@/lib/api';
import { inDigitsOf } from '@/lib/appConfigForm';
import { formatDate, regionName } from '@/lib/format';
import { asApiError } from '@/lib/http';
import { onlyCountry } from '@/lib/market';
import { problemText } from '@/lib/problemText';
import { queryClient, queryKeys } from '@/lib/queries';
import { can } from '@/lib/session';
import { showToast } from '@/lib/toast';
import { useSession } from '@/lib/useSession';

const CALLS: Readonly<Record<EmergencyKind, MessageKey>> = {
  emergency: 'report.emergency.emergency',
  police: 'report.emergency.police',
  ambulance: 'report.emergency.ambulance',
  fire: 'report.emergency.fire',
  helpline: 'report.emergency.helpline',
};

/** The country a reader of this language takes for granted: another one is named with its numbers. */
const homeOf = (locale: Locale) => new Intl.Locale(locale).maximize().region;

/**
 * Where somebody may be in danger, before anything else: whom to call where
 * the one who complains lives, and one press that keeps the account and the
 * chat from being erased, whoever deletes them. It decides nothing about
 * the complaint.
 */
export function Danger({ report }: { report: AdminReportDetail }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [busy, setBusy] = useState(false);
  const { emergency, childSafetyContact: contact, holds } = report;
  const mayKeep = can(me, 'reports.hold');
  const kept = holds[0];

  async function keep() {
    if (busy) return;
    setBusy(true);
    try {
      const { user, id } = { user: report.reported.id, id: report.id };
      const kind = report.reason === 'child_safety' ? 'child_safety' : 'threat';
      const hold = await apiRequest<AdminHold>('/v1/admin/holds', { method: 'POST', body: { kind, user, reportId: id, ...(report.conversationId ? { conversationId: report.conversationId } : {}) } });
      queryClient.setQueryData<AdminReportDetail>(queryKeys.report(id), (was) => was && { ...was, holds: [...was.holds, hold] });
      void queryClient.invalidateQueries({ queryKey: ['holds'] });
      showToast((t) => t('report.keptNow'));
    } catch (error) {
      const failure = asApiError(error);
      showToast((t, locale) => problemText(failure, t, locale), 'error', 6_000);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={t('report.danger')} className="grid min-w-0 gap-4 rounded-2xl border border-destructive/30 bg-destructive-soft px-4 py-4 sm:px-5 sm:py-5">
      <div className="flex gap-3">
        <Siren className="mt-0.5 size-6 shrink-0 text-destructive" strokeWidth={1.75} aria-hidden="true" />
        <div className="grid gap-0.5">
          <h2 className="text-base leading-7 font-bold text-destructive">{t('report.danger')}</h2>
          <p className="text-sm leading-7 text-secondary-foreground">
            {t('report.danger.call')}
            {onlyCountry === null && emergency?.country && emergency.country !== homeOf(locale) && <span className="text-muted-foreground"> {t('report.danger.country', { country: regionName(emergency.country, locale) })}</span>}
          </p>
        </div>
      </div>
      {emergency && (
        <ul className="grid grid-cols-[repeat(auto-fit,minmax(5.5rem,1fr))] gap-2 sm:flex sm:flex-wrap sm:gap-2.5">
          {emergency.numbers.map(({ kind, number }) => (
            <li key={`${kind}-${number}`} className="grid">
              <a
                href={`tel:${number}`}
                className="flex min-h-12 items-center justify-center gap-x-2.5 rounded-xl border border-destructive/25 bg-card px-4 text-[0.9375rem] font-semibold whitespace-nowrap text-foreground transition-colors duration-160 ease-standard hover:bg-accent max-sm:flex-wrap max-sm:gap-x-1.5 max-sm:px-1.5 max-sm:py-2"
              >
                <Phone className="size-4 shrink-0 text-destructive" strokeWidth={2} aria-hidden="true" />
                {/* On a phone the number is what a thumb looks for: large, its name under it. */}
                <span className="max-sm:order-last max-sm:basis-full max-sm:text-center max-sm:text-[0.8125rem] max-sm:leading-5 max-sm:font-medium max-sm:text-muted-foreground">{t(CALLS[kind])}</span>
                <bdi dir="ltr" className="font-bold max-sm:text-xl max-sm:leading-7">
                  {inDigitsOf(number, locale)}
                </bdi>
              </a>
            </li>
          ))}
        </ul>
      )}
      {contact && (contact.name ?? contact.email) !== null && (
        <p className="text-sm leading-7">
          {t('report.contact')}: <bdi className="font-medium">{contact.name ?? contact.email}</bdi>
          {contact.name !== null && contact.email !== null && (
            <a href={`mailto:${contact.email}`} dir="ltr" className="ms-2 font-medium text-primary hover:underline">
              {contact.email}
            </a>
          )}
        </p>
      )}
      {kept ? (
        <p className="flex items-center gap-2 text-sm leading-6 font-medium">
          <ShieldCheck className="size-[18px] shrink-0 text-success" strokeWidth={2} aria-hidden="true" />
          {t('report.kept', { date: formatDate(kept.createdAt, locale) })}
        </p>
      ) : (
        mayKeep && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button variant="outline" onClick={() => void keep()} disabled={busy} className="max-sm:h-11 max-sm:w-full">
              <Lock aria-hidden="true" />
              {t('report.keep')}
            </Button>
            <span className="text-[0.8125rem] leading-6 text-pretty text-secondary-foreground">{t('report.keep.hint')}</span>
          </div>
        )
      )}
    </section>
  );
}
