import type { AdminUserDetail, AdminUserDetails } from '@app/shared';
import { IdCard, PencilLine } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { basicsEditable, type BasicsPart } from '@/lib/basics';
import { factsOf, formatDate, formatNumber, languageName, listOf, regionName } from '@/lib/format';
import { campaignText, installSourceKeys } from '@/lib/installSource';
import { cityName } from '@/lib/people';
import { storeUser } from '@/lib/queries';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { savedToast } from '@/lib/users';
import { BasicsDialog } from '../BasicsDialog';
import { Fact, Facts } from '../Facts';
import { PhoneReveal } from '../PhoneReveal';
import { SectionCard } from '../SectionCard';

type Place = NonNullable<AdminUserDetails['place']['home']>;

const sourceText: Readonly<Record<NonNullable<Place['source']>, MessageKey>> = {
  gps: 'details.place.gps',
  city: 'details.place.chosen',
  network: 'details.place.network',
};

/**
 * Who somebody is on paper: when they were born and whether woman or man
 * (each put right on their own request), where they are and how that is
 * known, how they sign in, when they came and from where. `place` is null
 * until it is read, undefined when it could not be.
 */
export function AboutCard({ user, place }: { user: AdminUserDetail; place: AdminUserDetails['place'] | null | undefined }) {
  const { t, locale } = useI18n();
  const { me } = useSession();
  const [correcting, setCorrecting] = useState<BasicsPart | null>(null);
  const canCorrect = can(me, 'users.basics') && basicsEditable(user);
  const profile = user.profile;
  const where = (at: Pick<Place, 'city' | 'country'>) => factsOf([...(cityName(at.city, locale) ? [cityName(at.city, locale)!] : []), regionName(at.country, locale)], locale);
  return (
    <SectionCard icon={IdCard} title={t('user.section.details')} flush>
      <Facts>
        <Fact label={t('user.field.birthDate')}>
          <Correctable label={t('basics.correctBirthDate')} onCorrect={canCorrect ? () => setCorrecting('birthDate') : null}>
            {user.birthDate ? formatDate(`${user.birthDate}T12:00:00.000Z`, locale) : t('common.none')}
          </Correctable>
        </Fact>
        <Fact label={t('user.field.gender')}>
          <Correctable label={t('basics.correctGender')} onCorrect={canCorrect ? () => setCorrecting('gender') : null}>
            {user.gender ? t(`gender.${user.gender}` as MessageKey) : t('common.none')}
          </Correctable>
        </Fact>
        {place === null ? (
          <Fact label={t('details.place')}>
            <Skeleton className="h-4 w-28" />
          </Fact>
        ) : (
          <>
            {place?.home && (
              <Fact label={t('details.place')}>
                {where(place.home)}
                {place.home.source && <span className="block text-xs font-normal text-muted-foreground">{t(sourceText[place.home.source])}</span>}
              </Fact>
            )}
            {place?.travel && (
              <Fact label={t('details.place.travel')}>
                {where(place.travel)}
                <span className="block text-xs font-normal text-muted-foreground">{t('user.plan.until', { date: formatDate(place.travel.until, locale) })}</span>
              </Fact>
            )}
          </>
        )}
        {profile?.intention && <Fact label={t('user.field.intention')}>{t(`intention.${profile.intention}` as MessageKey)}</Fact>}
        <Fact label={t('user.field.locale')}>{languageName(user.locale, locale)}</Fact>
        <Fact label={t('user.field.signIn')}>{listOf([user.phoneOnFile ? t('user.signIn.phone') : '', user.googleOnFile ? t('user.signIn.google') : ''].filter(Boolean), locale) || t('common.none')}</Fact>
        {user.phoneOnFile && can(me, 'users.view_phone') && (
          <Fact label={t('user.field.phone')}>
            <PhoneReveal user={user} />
          </Fact>
        )}
        {profile && <Fact label={t('user.field.completeness')}>{t('user.percent', { value: formatNumber(profile.completeness, locale) })}</Fact>}
        <Fact label={t('user.field.joined')}>{formatDate(user.createdAt, locale)}</Fact>
        {/* Where the app was installed from, as the first sign-in named it (never changes). */}
        <Fact label={t('user.field.installSource')}>{t(installSourceKeys[user.installSource ?? 'unknown'])}</Fact>
        {user.installCampaign && (
          <Fact label={t('user.field.installCampaign')}>
            <span dir="ltr" className="font-mono text-xs">
              {campaignText(user.installCampaign)}
            </span>
          </Fact>
        )}
      </Facts>
      {correcting && (
        <BasicsDialog
          user={user}
          part={correcting}
          onClose={() => setCorrecting(null)}
          onDone={(result) => {
            setCorrecting(null);
            storeUser(result.user, ['audit']);
            savedToast(result.sideEffects);
          }}
        />
      )}
    </SectionCard>
  );
}

/** A value with «Correct» beside it (users.basics); the button's name says which value. */
function Correctable({ label, onCorrect, children }: { label: string; onCorrect: (() => void) | null; children: ReactNode }) {
  const { t } = useI18n();
  if (!onCorrect) return <>{children}</>;
  return (
    <span className="flex flex-wrap items-center justify-end gap-x-1.5">
      <span>{children}</span>
      <Button size="sm" variant="ghost" className="-my-1 -me-2.5 px-2.5 font-medium text-primary hover:text-primary" aria-label={label} onClick={onCorrect}>
        <PencilLine aria-hidden="true" />
        {t('basics.correct')}
      </Button>
    </span>
  );
}
