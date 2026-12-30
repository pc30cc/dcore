import type { AdminUserDetails } from '@app/shared';
import { SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import type { MessageKey } from '@/i18n/messages';
import { useI18n } from '@/i18n/useI18n';
import { templateName } from '@/lib/appearance';
import { listOf } from '@/lib/format';
import { Fact, Facts, OnOff } from '../Facts';
import { Fold, Folds } from '../Fold';

type Settings = AdminUserDetails['settings'];
type Notifications = Settings['notifications'];

const NOTICES: Readonly<Record<keyof Notifications, MessageKey>> = {
  messages: 'details.notify.messages',
  matches: 'details.notify.matches',
  likes: 'details.notify.likes',
  calls: 'details.notify.calls',
  offers: 'details.notify.offers',
  previews: 'details.notify.previews',
};

/**
 * How a person set the app up, folded: its line already says what hides
 * them from others (the answer to «why does nobody see me»). From how many
 * numbers they hide is a count, never whose.
 */
export function SettingsFold({ settings: s }: { settings: Settings }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const hiding = [
    ...(s.snoozed ? [t('status.account.snoozed')] : []),
    ...(s.modeRomance ? [] : [t('details.settings.notShown')]),
    ...(s.incognito ? [t('plan.flag.incognito')] : []),
    ...(s.hideAge ? [t('details.settings.hideAge')] : []),
    ...(s.hideDistance ? [t('details.settings.hideDistance')] : []),
    ...(s.hiddenContacts > 0 ? [t('details.settings.hiddenFrom', { count: s.hiddenContacts })] : []),
  ];
  const template = s.template === 'default' ? t('details.settings.templateDefault') : s.template === 'system' ? t('details.settings.templateSystem') : t(templateName[s.template]);
  return (
    <Folds>
      <Fold icon={SlidersHorizontal} title={t('details.settings')} hint={hiding.length > 0 ? listOf(hiding, locale) : t('details.settings.nothingHidden')} open={open} onToggle={() => setOpen(!open)}>
        <Facts>
          <Fact label={t('details.settings.modeRomance')}>
            <OnOff on={s.modeRomance} />
          </Fact>
          <Fact label={t('status.account.snoozed')}>
            <OnOff on={s.snoozed} />
          </Fact>
          <Fact label={t('plan.flag.incognito')}>
            <OnOff on={s.incognito} />
          </Fact>
          <Fact label={t('details.settings.hideAge')}>
            <OnOff on={s.hideAge} />
          </Fact>
          <Fact label={t('details.settings.hideDistance')}>
            <OnOff on={s.hideDistance} />
          </Fact>
          <Fact label={t('details.settings.hiddenContacts')}>
            <span className={s.hiddenContacts > 0 ? undefined : 'font-normal text-muted-foreground'}>{s.hiddenContacts > 0 ? t('details.settings.hiddenNumbers', { count: s.hiddenContacts }) : t('details.settings.hiddenNobody')}</span>
          </Fact>
          <Fact label={t('details.settings.showOnline')}>
            <OnOff on={s.showOnline} />
          </Fact>
          <Fact label={t('details.settings.showBirthday')}>
            <OnOff on={s.showBirthday} />
          </Fact>
          <Fact label={t('details.settings.acceptCalls')}>
            <OnOff on={s.acceptCalls} />
          </Fact>
          <Fact label={t('details.settings.template')}>{template}</Fact>
          <Fact label={t('details.settings.distanceUnit')}>{t(s.distanceUnit === 'mi' ? 'appConfig.countries.unit.mi' : 'appConfig.countries.unit.km')}</Fact>
        </Facts>
        <h3 className="border-t px-4 pt-3.5 text-[0.8125rem] font-semibold text-secondary-foreground sm:px-5">{t('details.notifications')}</h3>
        <Facts className="pt-0.5">
          {(Object.keys(NOTICES) as (keyof Notifications)[]).map((key) => (
            <Fact key={key} label={t(NOTICES[key])}>
              <OnOff on={s.notifications[key]} />
            </Fact>
          ))}
        </Facts>
      </Fold>
    </Folds>
  );
}
