import type { AdminConfigItem, AdminConfigKey } from '@app/shared';
import { Info, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { Alert, AlertDescription } from '@/components/ui/alert';
import type { Wording } from '@/i18n/translate';
import { useI18n } from '@/i18n/useI18n';
import { useAppConfig } from '@/lib/appSettings';
import { onlyCountry } from '@/lib/market';
import { can } from '@/lib/session';
import { useSession } from '@/lib/useSession';
import { PendingPage } from './PendingPage';
import { ReviewAccountsCard } from './ReviewAccountsCard';
import {
  CallsCard,
  CountriesCard,
  EmergencyCard,
  FaceCheckCard,
  GifCard,
  HideCard,
  LegalCard,
  LimitsCard,
  MaintenanceCard,
  NudgeCard,
  ProfileLinksCard,
  QuickPassCard,
  RetentionCard,
  SignupCard,
  SpamCard,
  VersionsCard,
  ViewOnceCard,
  type CardNotice,
} from './ConfigCards';
import { CrashReportsCard, NewsSettingsCard } from './SystemCards';

type CardId =
  | 'versions'
  | 'maintenance'
  | 'signup'
  | 'calls'
  | 'gif'
  | 'viewOnce'
  | 'nudge'
  | 'quickPass'
  | 'faceCheck'
  | 'profileLinks'
  | 'countries'
  | 'limits'
  | 'hide'
  | 'legal'
  | 'emergency'
  | 'spam'
  | 'retention'
  // system
  | 'news'
  | 'crashReports';

/**
 * `/app/config`: the app's settings, one card each (versions, maintenance,
 * sign-up, the review numbers (their own permission), calls, GIFs, view-once photos, quiet-chat reminders, quick passes, the face check, profile links, countries, limits, hiding from phone numbers, legal, emergency numbers, automatic spam
 * reports, retention, news without Google, crash reports). A key the API does
 * not answer is not drawn. Each card is keyed by its settings' versions, so
 * it starts again from what is stored after a save or a newer read; its
 * last refusal lives here, so it outlives that.
 */
export function AppConfigPage() {
  const { t } = useI18n();
  const { me } = useSession();
  const config = useAppConfig();
  const [notices, setNotices] = useState<Partial<Record<CardId, Wording | null>>>({});

  if (config.isPending || config.isError) return <PendingPage title={t('appConfig.title')} description={t('appConfig.intro')} width="max-w-6xl" query={config} rows={8} />;

  const items = Object.fromEntries(config.data.items.map((item) => [item.key, item])) as Partial<Record<AdminConfigKey, AdminConfigItem>>;
  const notice = (card: CardId): CardNotice => ({
    notice: notices[card] ?? null,
    setNotice: (text) => setNotices((held) => ({ ...held, [card]: text })),
  });
  // A version is made from the value alone: two cards that both say "off" have the same one, so the name stands before it.
  const versionOf = (...keys: AdminConfigKey[]) => keys.map((key) => `${key}=${items[key]?.version ?? ''}`).join(':');
  const writesAny = config.data.items.some((item) => item.write !== null && can(me, item.write));
  const retention = config.data.items.filter((item) => item.key.startsWith('retention.'));

  return (
    <div className="mx-auto grid max-w-6xl grid-cols-1 gap-6">
      <PageHeader icon={SlidersHorizontal} title={t('appConfig.title')} description={t('appConfig.intro')} />
      {!writesAny && (
        <Alert>
          <Info aria-hidden="true" />
          <AlertDescription>{t('appConfig.readOnly')}</AlertDescription>
        </Alert>
      )}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        {items['app.min_version'] && <VersionsCard key={versionOf('app.min_version')} item={items['app.min_version']} {...notice('versions')} />}
        {items['app.maintenance'] && <MaintenanceCard key={versionOf('app.maintenance')} item={items['app.maintenance']} {...notice('maintenance')} />}
        {items['onboarding.waitlist'] && <SignupCard key={versionOf('onboarding.waitlist')} item={items['onboarding.waitlist']} {...notice('signup')} />}
        {can(me, 'auth.review_accounts') && <ReviewAccountsCard />}
        {items['calls.enabled'] && <CallsCard key={versionOf('calls.enabled')} item={items['calls.enabled']} {...notice('calls')} />}
        {items['chat.gif'] && <GifCard key={versionOf('chat.gif')} item={items['chat.gif']} {...notice('gif')} />}
        {items['chat.view_once_days'] && <ViewOnceCard key={versionOf('chat.view_once_days')} item={items['chat.view_once_days']} {...notice('viewOnce')} />}
        {items['chat.nudge'] && <NudgeCard key={versionOf('chat.nudge')} item={items['chat.nudge']} {...notice('nudge')} />}
        {items['deck.quick_pass_ms'] && <QuickPassCard key={versionOf('deck.quick_pass_ms')} item={items['deck.quick_pass_ms']} {...notice('quickPass')} />}
        {items['profile.face_check'] && <FaceCheckCard key={versionOf('profile.face_check')} item={items['profile.face_check']} {...notice('faceCheck')} />}
        {items['profile.links'] && <ProfileLinksCard key={versionOf('profile.links')} item={items['profile.links']} {...notice('profileLinks')} />}
        {onlyCountry === null && items['signup.countries'] && <CountriesCard key={versionOf('signup.countries')} item={items['signup.countries']} {...notice('countries')} />}
        {items['limits.rates'] && <LimitsCard key={versionOf('limits.rates')} item={items['limits.rates']} {...notice('limits')} />}
        {items['safety.hide'] && <HideCard key={versionOf('safety.hide')} item={items['safety.hide']} {...notice('hide')} />}
        {items['legal.versions'] && items['safety.child_safety_contact'] && (
          <LegalCard key={versionOf('legal.versions', 'safety.child_safety_contact')} versions={items['legal.versions']} contact={items['safety.child_safety_contact']} {...notice('legal')} />
        )}
        {items['safety.emergency'] && <EmergencyCard key={versionOf('safety.emergency')} item={items['safety.emergency']} {...notice('emergency')} />}
        {items.spam && <SpamCard key={versionOf('spam')} item={items.spam} {...notice('spam')} />}
        {retention.length > 0 && <RetentionCard key={retention.map((item) => item.version).join(':')} items={items} {...notice('retention')} />}
        {/* system */}
        {items['news.settings'] && <NewsSettingsCard key={versionOf('news.settings')} item={items['news.settings']} {...notice('news')} />}
        {items['crash.reports'] && <CrashReportsCard key={versionOf('crash.reports')} item={items['crash.reports']} {...notice('crashReports')} />}
      </div>
    </div>
  );
}
